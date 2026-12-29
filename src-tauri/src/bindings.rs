use tauri_specta::{collect_commands, Builder};

pub fn generate_bindings() -> Builder<tauri::Wry> {
    use crate::commands::{
        ai_tracking, annotation, burn_in, code_window, export, field_calibration, fifa_timeline,
        frame_index, gaps, live, notifications, pitch_export, preferences, project,
        provider_import, proxy, tracking, vfx, video, video_export, web_player,
    };

    Builder::<tauri::Wry>::new().commands(collect_commands![
        // Preferences
        preferences::load_preferences,
        preferences::save_preferences,
        // Notifications
        notifications::send_native_notification,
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
        code_window::save_code_window_backup,
        code_window::load_code_window_backup,
        // Annotations
        annotation::create_annotation,
        annotation::get_project_annotations,
        annotation::resolve_live_tag_frames,
        annotation::update_annotation,
        annotation::restore_annotation,
        annotation::retag_annotation,
        annotation::set_annotation_qualifiers,
        annotation::set_annotation_team,
        annotation::delete_annotation,
        fifa_timeline::import_fifa_timeline,
        fifa_timeline::replace_annotations,
        // Tracking
        tracking::load_tracking_extent,
        tracking::has_unreadable_pre_pipeline_tracking,
        tracking::load_tracking_window,
        tracking::load_tracked_players,
        tracking::load_player_track,
        tracking::load_tracked_goalkeepers,
        tracking::log_tracking_diagnostics,
        tracking::load_active_provider_analysis_data,
        tracking::analyze_player,
        tracking::compute_physical_metrics,
        tracking::compute_peak_passages,
        tracking::compute_zone_timeline,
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
        video_export::export_video_ranges,
        video_export::stop_video_export,
        video::get_media_url,
        // Pitch animation
        pitch_export::export_pitch_animation,
        pitch_export::cleanup_pitch_animation_frames,
        pitch_export::pitch_animation_limits,
        // Gaps
        gaps::detect_data_gaps,
        // Export
        export::export_fused_data,
        export::export_provider_data,
        export::export_annotations_only,
        export::annotation_list::export_annotation_list,
        export::annotation_list::load_data_export_rows,
        // Live capture
        live::devices::discover_local_cameras,
        live::start_live_capture,
        live::stop_live_capture,
        live::start_network_preview,
        live::stop_network_preview,
        // VFX persistence
        vfx::list_vfx_effects,
        vfx::save_vfx_effect,
        vfx::delete_vfx_effect,
        vfx::load_vfx_holds,
        vfx::save_vfx_holds,
        // VFX burn-in export
        burn_in::begin_burn_in_export,
        burn_in::push_burn_in_overlay_batch,
        burn_in::finish_burn_in_export,
        burn_in::cancel_burn_in_export,
        // Playback proxies (4K smoothness)
        proxy::get_proxy_status,
        proxy::generate_proxy,
        // Frame-accurate seek / step
        frame_index::build_frame_index,
        frame_index::probe_frame_rate,
        // AI tracking
        ai_tracking::start_ai_tracking,
        ai_tracking::cancel_ai_tracking,
        ai_tracking::list_ai_tracking_queue,
        ai_tracking::has_ai_tracking_for_video,
        ai_tracking::load_ai_detection_frame_window,
        ai_tracking::load_ai_track_ids_for_video,
        // Field calibration
        field_calibration::save_calibration_from_correspondences,
        field_calibration::load_calibration,
        field_calibration::calibration_at_time,
        field_calibration::calibration_track_series,
        field_calibration::calibration_overall_confidence,
        field_calibration::has_field_track_for_video,
        field_calibration::list_calibration_keyframes,
        field_calibration::list_calibration_review_spans,
        field_calibration::delete_calibration_keyframe,
        field_calibration::verify_calibration_with_frame,
        field_calibration::start_field_tracking,
        field_calibration::cancel_field_tracking,
        // Web Player capture flow (live capture)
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

    /// The application ACL is a hand-written list of command names
    /// (`permissions/first-party-commands.toml`), and Tauri rejects any
    /// command that no capability grants. A command added to
    /// `collect_commands!` without being added there compiles, ships, and
    /// then fails at runtime with "not allowed by ACL" — so the two lists are
    /// compared here instead.
    ///
    /// Deliberately excluded from the first-party set: nothing, today. If a
    /// command should be unreachable from first-party windows, exclude it here
    /// with the reason rather than silently dropping it from the TOML.
    const FIRST_PARTY_EXCLUSIONS: &[&str] = &[];

    fn registered_commands() -> Vec<String> {
        let source = include_str!("bindings.rs");
        let body = source
            .split_once("collect_commands![")
            .expect("collect_commands! block")
            .1
            .split_once("])")
            .expect("end of collect_commands!")
            .0;
        body.lines()
            .filter_map(|line| {
                let line = line.trim();
                if line.starts_with("//") {
                    return None;
                }
                // An optional trailing comma: `strip_suffix(',')?` would
                // silently skip a final entry written without one, dropping
                // that command out of this very check and shipping it
                // un-granted.
                let path = line.trim_end_matches(',');
                if path.is_empty() || !path.contains("::") {
                    return None;
                }
                path.rsplit("::").next().map(str::to_string)
            })
            .collect()
    }

    fn permission_commands(toml: &str) -> Vec<String> {
        let list = toml
            .split_once("commands.allow = [")
            .expect("commands.allow list")
            .1
            .split_once(']')
            .expect("end of list")
            .0;
        list.split(',')
            .map(|entry| entry.trim().trim_matches('"').to_string())
            .filter(|entry| !entry.is_empty())
            .collect()
    }

    #[test]
    fn the_command_extractor_does_not_skip_a_trailing_entry() {
        // The extractor reads this file's own text, so a parsing quirk fails
        // open: an entry it skips is one this check cannot notice is missing
        // from the ACL, and the command then ships un-granted. Guard the
        // shape that would do it — a last entry written without a comma.
        let names = registered_commands();
        assert!(names.contains(&"report_detected_stream".to_string()));
        assert!(names.contains(&"load_preferences".to_string()));
        // No stray empties or unparsed paths.
        assert!(names
            .iter()
            .all(|name| !name.is_empty() && !name.contains("::") && !name.contains(',')));
    }

    #[test]
    fn first_party_permission_matches_the_registered_commands() {
        let mut registered = registered_commands();
        registered.retain(|command| !FIRST_PARTY_EXCLUSIONS.contains(&command.as_str()));
        registered.sort();
        assert!(
            registered.len() > 50,
            "command extraction looks wrong: found {}",
            registered.len()
        );

        let mut granted =
            permission_commands(include_str!("../permissions/first-party-commands.toml"));
        granted.sort();

        let missing: Vec<_> = registered
            .iter()
            .filter(|command| !granted.contains(command))
            .collect();
        let stale: Vec<_> = granted
            .iter()
            .filter(|command| !registered.contains(command))
            .collect();

        assert!(
            missing.is_empty(),
            "these commands are registered but no capability grants them, so they will be \
             rejected at runtime — add them to permissions/first-party-commands.toml: {missing:?}"
        );
        assert!(
            stale.is_empty(),
            "these commands are granted but no longer registered — drop them from \
             permissions/first-party-commands.toml: {stale:?}"
        );
    }

    /// The Web Player window loads a remote page, so its grant is the app's
    /// actual trust boundary. It must stay at exactly one command.
    #[test]
    fn web_player_permission_grants_only_the_stream_report() {
        let granted = permission_commands(include_str!("../permissions/web-player.toml"));
        assert_eq!(
            granted,
            vec!["report_detected_stream"],
            "the Web Player runs untrusted remote content; widening this grant widens what any \
             page the user browses to can call"
        );
    }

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
