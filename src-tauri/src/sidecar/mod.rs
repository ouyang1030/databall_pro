//! In-process AI job bus.
//!
//! Historically this managed a Python "sidecar" child process over a
//! MessagePack stdio protocol. Since the Rust-`ort` migration (openspec
//! `migrate-inference-to-rust-ort`) all inference runs in-process, so what
//! remains is the plumbing the native engine still needs:
//!
//! * a broadcast channel every native job publishes [`SidecarMessage`]s into,
//!   consumed by `commands::ai_tracking` / `commands::field_calibration`;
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
use tokio::sync::broadcast;

pub struct SidecarManager {
    /// Every native job publishes protocol messages here; the per-job
    /// consumers subscribe before the job starts.
    event_tx: broadcast::Sender<SidecarMessage>,
    pub queue: queue::SidecarJobQueue,
    /// Cancellation flags for in-flight native jobs, keyed by job id. A job's
    /// runner polls its flag between frames; `cancel_native_job` / `force_stop`
    /// flip it.
    native_cancel_flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl SidecarManager {
    pub fn new() -> Self {
        let (event_tx, _) = broadcast::channel(256);
        Self {
            event_tx,
            queue: queue::SidecarJobQueue::new(),
            native_cancel_flags: Mutex::new(HashMap::new()),
        }
    }

    /// Subscribe to the job event stream. Callers subscribe *before* starting a
    /// job so a fast first batch isn't missed.
    pub fn subscribe(&self) -> broadcast::Receiver<SidecarMessage> {
        self.event_tx.subscribe()
    }

    /// A clone of the sender for a native job's emit callback.
    pub fn event_sender(&self) -> broadcast::Sender<SidecarMessage> {
        self.event_tx.clone()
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
    fn cancel_unknown_job_is_a_noop() {
        let manager = SidecarManager::new();
        manager.cancel_native_job("nope"); // must not panic
    }
}
