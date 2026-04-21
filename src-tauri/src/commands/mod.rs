//! Tauri commands
//!
//! All Tauri IPC commands are defined here and registered with tauri-specta.

pub mod annotation;
pub mod code_window;
pub mod live;
pub mod notifications;
pub mod preferences;
pub mod project;
pub mod quick_pane;
pub mod recovery;
pub mod video;

// Command modules to be added in future stories:
pub mod export;
pub mod gaps;
pub mod tracking;
