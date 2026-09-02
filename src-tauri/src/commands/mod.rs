//! Tauri commands
//!
//! All Tauri IPC commands are defined here and registered with tauri-specta.

pub mod ai_tracking;
pub mod annotation;
pub mod blocking;
pub mod code_window;
pub mod ffmpeg_encoder;
pub mod ffmpeg_runtime;
pub mod field_calibration;
pub mod frame_index;
pub mod live;
pub mod model_paths;
pub mod notifications;
pub mod pitch_export;
pub mod preferences;
pub mod project;
pub mod provider_import;
pub mod proxy;
pub mod quick_pane;
pub mod recovery;
pub mod scope;
pub mod video;
pub mod web_player;

// Command modules to be added in future stories:
pub mod burn_in;
pub mod export;
pub mod gaps;
pub mod tracking;
pub mod vfx;
