//! Data models
//!
//! Shared data structures used across the application.
//! All models derive Serialize/Deserialize for IPC and specta::Type for TypeScript bindings.

mod annotation;
mod project;
pub mod scheme;
mod tracking;

pub use annotation::*;
pub use project::*;
pub use tracking::*;
