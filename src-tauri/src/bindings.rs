use tauri_specta::{collect_commands, Builder};

pub fn generate_bindings() -> Builder<tauri::Wry> {
    use crate::commands::{
        ai_tracking, annotation, burn_in, code_window, export, ffmpeg_runtime, field_calibration,
        frame_index, gaps, live, notifications, pitch_export, preferences, project,
        provider_import, proxy, quick_pane, recovery, tracking, vfx, video, web_player,
    };

    Builder::<tauri::Wry>::new().commands(collect_commands![
        // Preferences
        preferences::load_preferences,
        preferences::save_preferences,
        // Notifications
        notifications::send_native_notification,
        // Recovery
        recovery::save_emergency_data,
        recovery::load_emergency_data,
        recovery::cleanup_old_recovery_files,
        // Quick pane
        quick_pane::show_quick_pane,
        quick_pane::dismiss_quick_pane,
        quick_pane::toggle_quick_pane,
        quick_pane::get_default_quick_pane_shortcut,
        quick_pane::update_quick_pane_shortcut,
        // Project management
        project::create_project,
        project::open_project,
        project::check_video_exists,
        project::update_project_video_path,
        project::update_project_sync_offset,
        project::update_project_state,
        project::update_project_metadata,
        // Code Window
        code_window::save_code_window_layout,
        code_window::load_code_window_layout,
        // Annotations
        annotation::create_annotation,
        annotation::get_project_annotations,
        annotation::update_annotation,
        annotation::delete_annotation,
        // Tracking
        tracking::get_frame_at_timestamp,
        tracking::load_tracking_extent,
        tracking::has_unreadable_pre_pipeline_tracking,
        tracking::load_tracking_window,
        tracking::load_tracked_players,
        tracking::load_player_track,
        tracking::load_tracked_goalkeepers,
        tracking::log_tracking_diagnostics,
        tracking::load_active_provider_analysis_data,
        tracking::compute_physical_metrics,
        tracking::compute_team_distance_timeline,
        tracking::compute_tracking_qc,
        provider_import::preflight_provider_bundle,
        provider_import::cancel_provider_import,
        provider_import::import_provider_bundle,
        // Video
        video::trim_video,
        video::replace_file,
        video::auto_clip_annotation,
        video::update_annotation_clip_path,
        video::copy_clip,
        video::merge_video_segments,
        video::get_media_url,
        ffmpeg_runtime::get_ffmpeg_runtime_info,
        // Pitch animation
        pitch_export::export_pitch_animation,
        pitch_export::cleanup_pitch_animation_frames,
        // Gaps
        gaps::detect_data_gaps,
        // Export
        export::export_fused_data,
        export::export_provider_data,
        export::export_annotations_only,
        // Live capture
        live::devices::discover_local_cameras,
        live::start_live_capture,
        live::stop_live_capture,
        live::start_network_preview,
        live::stop_network_preview,
        // VFX persistence (E2-γ.4)
        vfx::list_vfx_effects,
        vfx::save_vfx_effect,
        vfx::delete_vfx_effect,
        vfx::clear_vfx_effects,
        vfx::load_vfx_holds,
        vfx::save_vfx_holds,
        // VFX burn-in export (E5-α)
        burn_in::begin_burn_in_export,
        burn_in::push_burn_in_overlay_batch,
        burn_in::finish_burn_in_export,
        burn_in::cancel_burn_in_export,
        // Playback proxies (4K smoothness)
        proxy::get_proxy_status,
        proxy::generate_proxy,
        // Frame-accurate seek / step
        frame_index::build_frame_index,
        // AI tracking sidecar foundation (Epic 4 Sprint 1)
        ai_tracking::start_ai_tracking,
        ai_tracking::cancel_ai_tracking,
        ai_tracking::list_ai_tracking_queue,
        ai_tracking::has_ai_tracking_for_video,
        ai_tracking::load_ai_detection_frames_for_video,
        ai_tracking::load_ai_detection_frame_window,
        ai_tracking::load_ai_track_ids_for_video,
        ai_tracking::detect_scene_cuts,
        ai_tracking::get_ai_tracking_resume_info,
        // Field calibration (Epic 4 Sprint 2)
        field_calibration::validate_calibration_geometry,
        field_calibration::save_calibration,
        field_calibration::save_calibration_from_correspondences,
        field_calibration::load_calibration,
        field_calibration::calibration_at_time,
        field_calibration::calibration_track_series,
        field_calibration::calibration_overall_confidence,
        field_calibration::has_field_track_for_video,
        field_calibration::list_calibration_keyframes,
        field_calibration::delete_calibration_keyframe,
        field_calibration::set_keyframe_confidence,
        field_calibration::verify_calibration_with_frame,
        field_calibration::auto_calibrate_field,
        field_calibration::start_field_tracking,
        field_calibration::cancel_field_tracking,
        // Web Player capture flow (live capture, Phase 2)
        web_player::open_web_player,
        web_player::close_web_player,
        web_player::report_detected_stream,
    ])
}

/// Export TypeScript bindings to the frontend.
/// Run with: cargo test export_bindings -- --ignored
#[cfg(any(debug_assertions, test))]
pub fn export_ts_bindings() {
    // Allow exporting i64/u64 as `number` — the AI tracking checkpoint
    // carries frame indices and ms timestamps that comfortably fit JS
    // Number precision (2^53) for any realistic match length.
    let config = specta_typescript::Typescript::default()
        .bigint(specta_typescript::BigIntExportBehavior::Number)
        .header("// @ts-nocheck\n// Auto-generated by tauri-specta. DO NOT EDIT.\n\n");
    if let Err(e) = generate_bindings().export(config, "../src/lib/bindings.ts") {
        // Non-fatal: only works when run from src-tauri/ (i.e. via `npm run tauri:dev`)
        eprintln!("Warning: could not export TypeScript bindings: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Generate TypeScript bindings file.
    /// This test is ignored by default so it doesn't run in CI.
    /// Run manually with: cargo test export_bindings -- --ignored
    #[test]
    #[ignore]
    fn export_bindings() {
        export_ts_bindings();
        println!("✓ TypeScript bindings exported to ../src/lib/bindings.ts");
    }
}
