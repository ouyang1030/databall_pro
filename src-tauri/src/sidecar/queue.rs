//! FIFO queue for AI tracking jobs.

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::VecDeque;
use std::sync::{Mutex, MutexGuard, PoisonError};

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum JobStatus {
    Queued,
    Running,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QueuedJob {
    pub job_id: String,
    pub project_id: String,
    pub video_id: String,
    pub video_path: String,
    pub database_path: String,
    pub calibration_id: String,
    pub frame_skip: u32,
    pub window_label: String,
    pub queued_at: String,
    pub status: JobStatus,
}

#[derive(Default)]
pub struct SidecarJobQueue {
    pending: Mutex<VecDeque<QueuedJob>>,
    active: Mutex<Option<QueuedJob>>,
}

fn lock<'a, T>(m: &'a Mutex<T>, label: &str) -> AppResult<MutexGuard<'a, T>> {
    m.lock().map_err(|e: PoisonError<MutexGuard<'a, T>>| {
        AppError::Internal(format!("Lock poisoned ({label}): {e}"))
    })
}

impl SidecarJobQueue {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn enqueue(&self, job: QueuedJob) -> AppResult<()> {
        lock(&self.pending, "ai sidecar pending queue")?.push_back(job);
        Ok(())
    }

    pub fn start_next_if_idle(&self) -> AppResult<Option<QueuedJob>> {
        let mut active = lock(&self.active, "ai sidecar active job")?;
        // Queue is busy: refuse to start anything. Returning `Some(active)` here
        // (the previous behavior) caused `start_ai_tracking` to send a second
        // StartJob and spawn an extra consumer for the SAME job_id on every
        // re-entry — observed as "5x cleared first batch" + duplicate-key
        // INSERT failures when the start action was double-triggered.
        if active.is_some() {
            return Ok(None);
        }

        let next = lock(&self.pending, "ai sidecar pending queue")?.pop_front();
        if let Some(mut job) = next {
            job.status = JobStatus::Running;
            *active = Some(job.clone());
            Ok(Some(job))
        } else {
            Ok(None)
        }
    }

    pub fn complete_active(&self, job_id: &str) -> AppResult<()> {
        let mut active = lock(&self.active, "ai sidecar active job")?;
        if active.as_ref().is_some_and(|job| job.job_id == job_id) {
            *active = None;
        }
        Ok(())
    }

    pub fn cancel(&self, job_id: &str) -> AppResult<Option<JobStatus>> {
        let mut pending = lock(&self.pending, "ai sidecar pending queue")?;
        if let Some(index) = pending.iter().position(|job| job.job_id == job_id) {
            pending.remove(index);
            return Ok(Some(JobStatus::Cancelled));
        }
        drop(pending);

        let mut active = lock(&self.active, "ai sidecar active job")?;
        if let Some(job) = active.as_mut().filter(|job| job.job_id == job_id) {
            // Keep the slot occupied until the runner flushes its last batch
            // and the consumer receives JobCancelled. Releasing it here lets a
            // replacement job write concurrently with the cancelled one.
            job.status = JobStatus::Cancelled;
            return Ok(Some(JobStatus::Cancelled));
        }
        Ok(None)
    }

    pub fn list(&self) -> AppResult<Vec<QueuedJob>> {
        let mut jobs = Vec::new();
        if let Some(active) = lock(&self.active, "ai sidecar active job")?.clone() {
            jobs.push(active);
        }
        jobs.extend(
            lock(&self.pending, "ai sidecar pending queue")?
                .iter()
                .cloned(),
        );
        Ok(jobs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(id: &str) -> QueuedJob {
        QueuedJob {
            job_id: id.into(),
            project_id: "project".into(),
            video_id: "video".into(),
            video_path: "/tmp/video.mp4".into(),
            database_path: "/tmp/project-tracking.duckdb".into(),
            calibration_id: "calibration".into(),
            frame_skip: 5,
            window_label: "main".into(),
            queued_at: chrono::Utc::now().to_rfc3339(),
            status: JobStatus::Queued,
        }
    }

    #[test]
    fn fifo_order_is_preserved() {
        let queue = SidecarJobQueue::new();
        queue.enqueue(job("a")).unwrap();
        queue.enqueue(job("b")).unwrap();

        let first = queue.start_next_if_idle().unwrap().unwrap();
        assert_eq!(first.job_id, "a");
        queue.complete_active("a").unwrap();
        let second = queue.start_next_if_idle().unwrap().unwrap();
        assert_eq!(second.job_id, "b");
    }

    #[test]
    fn start_next_returns_none_when_busy() {
        // Regression: previously returned Some(active.clone()) when busy,
        // which caused start_ai_tracking to spawn duplicate consumers and
        // re-send StartJob to the sidecar for the already-running job.
        let queue = SidecarJobQueue::new();
        queue.enqueue(job("a")).unwrap();
        queue.enqueue(job("b")).unwrap();
        let first = queue.start_next_if_idle().unwrap().unwrap();
        assert_eq!(first.job_id, "a");
        // Queue is busy with "a" — must NOT hand out "a" again, and must
        // NOT auto-promote "b" while "a" is still active.
        assert!(queue.start_next_if_idle().unwrap().is_none());
        queue.complete_active("a").unwrap();
        let next = queue.start_next_if_idle().unwrap().unwrap();
        assert_eq!(next.job_id, "b");
    }

    #[test]
    fn cancel_pending_removes_job() {
        let queue = SidecarJobQueue::new();
        queue.enqueue(job("a")).unwrap();
        queue.enqueue(job("b")).unwrap();
        assert_eq!(queue.cancel("b").unwrap(), Some(JobStatus::Cancelled));
        assert_eq!(queue.list().unwrap().len(), 1);
    }

    #[test]
    fn cancel_active_keeps_slot_until_terminal_acknowledgement() {
        let queue = SidecarJobQueue::new();
        queue.enqueue(job("a")).unwrap();
        queue.enqueue(job("b")).unwrap();
        queue.start_next_if_idle().unwrap().unwrap();

        assert_eq!(queue.cancel("a").unwrap(), Some(JobStatus::Cancelled));
        assert_eq!(queue.list().unwrap()[0].status, JobStatus::Cancelled);
        assert!(queue.start_next_if_idle().unwrap().is_none());

        queue.complete_active("a").unwrap();
        assert_eq!(queue.start_next_if_idle().unwrap().unwrap().job_id, "b");
    }
}
