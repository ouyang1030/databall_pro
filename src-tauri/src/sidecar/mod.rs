//! In-process AI job bus.
//!
//! Historically this managed a Python "sidecar" child process over a
//! MessagePack stdio protocol. Since the Rust-`ort` migration (openspec
//! `migrate-inference-to-rust-ort`) all inference runs in-process, so what
//! remains is the plumbing the native engine still needs:
//!
//! * one bounded, reliable channel per native job, consumed by
//!   `commands::ai_tracking` / `commands::field_calibration`;
//! * the single-active-job [`queue`];
//! * a per-job cancellation registry (native jobs run on `spawn_blocking`
//!   threads and poll an `AtomicBool` between frames).
//!
//! The `Sidecar*` names are kept to avoid churn across the command layer; the
//! only "process" left is the FFmpeg decoder each job spawns internally.

pub mod protocol;
pub mod queue;

use protocol::SidecarMessage;
use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

/// Enough room for progress messages around one persistence batch without
/// allowing an unbounded whole-match backlog. Native runners use
/// `blocking_send`, so a slower database consumer applies backpressure instead
/// of losing frame batches or the terminal acknowledgement.
const JOB_CHANNEL_CAPACITY: usize = 64;

pub struct SidecarManager {
    pub queue: queue::SidecarJobQueue,
    /// Cancellation flags for in-flight native jobs, keyed by job id. A job's
    /// runner polls its flag between frames; `cancel_native_job` / `force_stop`
    /// flip it.
    native_cancel_flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
    field_jobs: Arc<Mutex<HashMap<(String, String), String>>>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum FieldJobReservationError {
    Active(String),
    Unavailable,
}

/// Keeps a clip reserved until its persistence consumer has finished.
pub struct FieldJobReservation {
    jobs: Arc<Mutex<HashMap<(String, String), String>>>,
    key: (String, String),
    job_id: String,
}

impl Drop for FieldJobReservation {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.jobs.lock() {
            if jobs.get(&self.key) == Some(&self.job_id) {
                jobs.remove(&self.key);
            }
        }
    }
}

impl SidecarManager {
    pub fn new() -> Self {
        Self {
            queue: queue::SidecarJobQueue::new(),
            native_cancel_flags: Mutex::new(HashMap::new()),
            field_jobs: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Create the private ordered transport for one native job. The channel is
    /// allocated before the runner starts, so even a tiny job cannot outrun its
    /// consumer registration. Separate jobs cannot displace each other's data
    /// or terminal messages.
    pub fn job_channel(&self) -> (mpsc::Sender<SidecarMessage>, mpsc::Receiver<SidecarMessage>) {
        mpsc::channel(JOB_CHANNEL_CAPACITY)
    }

    pub fn reserve_field_job(
        &self,
        project_id: &str,
        video_id: &str,
        job_id: &str,
    ) -> Result<FieldJobReservation, FieldJobReservationError> {
        let key = (project_id.to_string(), video_id.to_string());
        let mut jobs = self
            .field_jobs
            .lock()
            .map_err(|_| FieldJobReservationError::Unavailable)?;
        if let Some(existing) = jobs.get(&key) {
            return Err(FieldJobReservationError::Active(existing.clone()));
        }
        jobs.insert(key.clone(), job_id.to_string());
        Ok(FieldJobReservation {
            jobs: Arc::clone(&self.field_jobs),
            key,
            job_id: job_id.to_string(),
        })
    }

    /// Register a cancellation flag for a native job and return it; the runner
    /// thread polls it between frames.
    pub fn register_native_job(&self, job_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.native_cancel_flags.lock() {
            map.insert(job_id.to_string(), Arc::clone(&flag));
        }
        flag
    }

    /// Drop a finished native job's flag.
    pub fn unregister_native_job(&self, job_id: &str) {
        if let Ok(mut map) = self.native_cancel_flags.lock() {
            map.remove(job_id);
        }
    }

    /// Signal one native job to stop (no-op if the id isn't running).
    pub fn cancel_native_job(&self, job_id: &str) {
        if let Ok(map) = self.native_cancel_flags.lock() {
            if let Some(flag) = map.get(job_id) {
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }

    /// Signal every native job to stop — called on app shutdown. Each runner
    /// breaks out of its decode loop, and the FFmpeg child it owns is reaped by
    /// `FrameStream`'s `Drop`.
    pub fn force_stop(&self) {
        if let Ok(map) = self.native_cancel_flags.lock() {
            for flag in map.values() {
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }
}

impl Default for SidecarManager {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn force_stop_is_idempotent_and_sets_registered_flags() {
        let manager = SidecarManager::new();
        let flag = manager.register_native_job("job-1");
        assert!(!flag.load(std::sync::atomic::Ordering::SeqCst));
        manager.force_stop();
        assert!(flag.load(std::sync::atomic::Ordering::SeqCst));
        // Idempotent.
        manager.force_stop();
        manager.unregister_native_job("job-1");
    }

    #[test]
    fn field_job_reservation_lasts_until_consumer_releases_it() {
        let manager = SidecarManager::new();
        let first = manager
            .reserve_field_job("project", "video", "job-1")
            .unwrap();
        assert!(matches!(
            manager.reserve_field_job("project", "video", "job-2"),
            Err(FieldJobReservationError::Active(existing)) if existing == "job-1"
        ));
        assert!(manager
            .reserve_field_job("project", "other", "job-3")
            .is_ok());
        drop(first);
        assert!(manager
            .reserve_field_job("project", "video", "job-4")
            .is_ok());
    }

    #[test]
    fn cancel_unknown_job_is_a_noop() {
        let manager = SidecarManager::new();
        manager.cancel_native_job("nope"); // must not panic
    }

    #[test]
    fn job_channels_are_ordered_bounded_and_isolated() {
        let manager = SidecarManager::new();
        let (first_tx, mut first_rx) = manager.job_channel();
        let (second_tx, mut second_rx) = manager.job_channel();

        for frame in 0..JOB_CHANNEL_CAPACITY {
            first_tx
                .try_send(SidecarMessage::Progress {
                    job_id: "first".into(),
                    current_frame: frame as u64,
                    total_frames: JOB_CHANNEL_CAPACITY as u64,
                })
                .expect("channel has its documented capacity");
        }
        assert!(matches!(
            first_tx.try_send(SidecarMessage::JobComplete {
                job_id: "first".into(),
                total_frames: JOB_CHANNEL_CAPACITY as u64,
            }),
            Err(mpsc::error::TrySendError::Full(_))
        ));

        let (sent_tx, sent_rx) = std::sync::mpsc::channel();
        let producer = std::thread::spawn(move || {
            first_tx
                .blocking_send(SidecarMessage::JobComplete {
                    job_id: "first".into(),
                    total_frames: JOB_CHANNEL_CAPACITY as u64,
                })
                .unwrap();
            sent_tx.send(()).unwrap();
        });
        assert!(matches!(
            sent_rx.recv_timeout(std::time::Duration::from_millis(20)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ));

        second_tx
            .try_send(SidecarMessage::JobCancelled {
                job_id: "second".into(),
            })
            .unwrap();
        assert!(matches!(
            second_rx.blocking_recv(),
            Some(SidecarMessage::JobCancelled { job_id }) if job_id == "second"
        ));
        assert!(matches!(
            first_rx.blocking_recv(),
            Some(SidecarMessage::Progress {
                current_frame: 0,
                ..
            })
        ));
        sent_rx
            .recv_timeout(std::time::Duration::from_secs(1))
            .expect("blocking send resumes after the consumer makes room");
        producer.join().unwrap();
        for expected_frame in 1..JOB_CHANNEL_CAPACITY {
            assert!(matches!(
                first_rx.blocking_recv(),
                Some(SidecarMessage::Progress { current_frame, .. })
                    if current_frame == expected_frame as u64
            ));
        }
        assert!(matches!(
            first_rx.blocking_recv(),
            Some(SidecarMessage::JobComplete { job_id, .. }) if job_id == "first"
        ));
    }
}
