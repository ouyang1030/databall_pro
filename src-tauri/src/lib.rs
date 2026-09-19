//! Tauri application library entry point.
//!
//! This module serves as the main entry point for the Tauri application.
//! Command implementations are organized in the `commands` module,
//! and shared types are in the `types` module.

// Ask the linker for a Common-Controls v6 dependency in the application
// manifest of anything that links this crate.
//
// muda's `common-controls-v6` feature, which Tauri enables by default, imports
// comctl32's TaskDialogIndirect. That entry point exists only in the v6
// side-by-side assembly; a binary whose manifest does not ask for it binds to
// the System32 comctl32 (v5.82) instead and the loader kills the process with
// STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139) before main runs. tauri-build
// embeds the dependency for the application binary, which is why only the test
// harnesses ever failed.
//
// This lives here rather than in build.rs because a .drectve directive travels
// with the object file into every binary that links the rlib. Cargo's
// `rustc-link-arg-tests` reaches integration tests but not the unit-test
// harness built from the library itself, which is the one that actually dies -
// and an external <exe>.manifest does not rescue it either.
//
// Only the dependency is declared. rustc already arranges manifest embedding
// for windows-msvc executables, and .drectve rejects /MANIFEST:EMBED with
// LNK4229 rather than honouring it.
#[cfg(all(target_os = "windows", target_env = "msvc"))]
#[link_section = ".drectve"]
#[used]
static COMMON_CONTROLS_V6: [u8; 167] = *b" /MANIFESTDEPENDENCY:\"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\"";

mod bindings;
mod commands;
pub mod db;
mod error;
pub mod http;
pub mod inference;
pub mod models;
mod parsers;
mod provider_export;
pub mod sidecar;
mod types;
mod utils;

use tauri::Manager;

// Re-export only what's needed externally
pub use types::DEFAULT_QUICK_PANE_SHORTCUT;

/// Recreate the main window from config (used when the window was closed but the app is still running)
fn recreate_main_window(handle: &tauri::AppHandle) {
    let Some(config) = handle.config().app.windows.first().cloned() else {
        log::error!("No main window config found, cannot recreate window");
        return;
    };

    #[allow(unused_mut)]
    let mut builder = tauri::webview::WebviewWindowBuilder::new(handle, "main", config.url)
        .inner_size(config.width, config.height)
        .min_inner_size(
            config.min_width.unwrap_or(1024.0),
            config.min_height.unwrap_or(700.0),
        )
        .resizable(config.resizable)
        .fullscreen(config.fullscreen)
        .maximized(config.maximized)
        .center()
        .decorations(config.decorations)
        .transparent(config.transparent)
        .shadow(config.shadow);

    // macOS: Apply title bar overlay style for native traffic lights + rounded corners
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
        if let Some(pos) = config.traffic_light_position {
            builder = builder.traffic_light_position(tauri::LogicalPosition::new(pos.x, pos.y));
        }
    }

    // Windows: disable decorations for custom title bar
    #[cfg(target_os = "windows")]
    {
        builder = builder.decorations(false);
    }

    let _ = builder.build();
}

/// Application entry point. Sets up all plugins and initializes the app.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = bindings::generate_bindings();

    // Export TypeScript bindings in debug builds
    #[cfg(debug_assertions)]
    bindings::export_ts_bindings();

    // Build with common plugins
    let mut app_builder =
        tauri::Builder::default().plugin(tauri_plugin_updater::Builder::new().build());

    // Single instance plugin must be registered FIRST
    // When user tries to open a second instance, focus the existing window instead
    #[cfg(desktop)]
    {
        app_builder = app_builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
                let _ = window.unminimize();
            } else {
                recreate_main_window(app);
            }
        }));
    }

    // Window state plugin - saves/restores window position and size
    // NOTE: Explicitly exclude DECORATIONS so the config value is always respected.
    // macOS needs decorations:true for native traffic lights + rounded corners.
    // Note: Only applies to windows listed in capabilities (main window only, not quick-pane)
    #[cfg(desktop)]
    {
        use tauri_plugin_window_state::StateFlags;
        app_builder = app_builder.plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(
                    StateFlags::POSITION
                        | StateFlags::SIZE
                        | StateFlags::MAXIMIZED
                        | StateFlags::VISIBLE
                        | StateFlags::FULLSCREEN,
                )
                .build(),
        );
    }

    app_builder = app_builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                // Use Debug level in development, Info in production
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .targets([
                    // Always log to stdout for development
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    // Log to webview console for development
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview),
                    // Log to file on desktop platforms (Console.app on macOS, AppData on Windows)
                    #[cfg(desktop)]
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: None,
                    }),
                ])
                .build(),
        );

    // macOS: Add NSPanel plugin for native panel behavior
    #[cfg(target_os = "macos")]
    {
        app_builder = app_builder.plugin(tauri_nspanel::init());
    }

    app_builder
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        // Scope note — the bare `**` entry that used to sit in
        // `tauri.conf.json`'s `assetProtocol.scope` is gone. It granted the
        // webview every file the OS user can read, and it was there because
        // the project directory and the video are only known at runtime
        // (which also produced the Windows video-reload failure: the scope
        // and the request disagreed about the `\\?\` path spelling).
        //
        // Those paths are now granted as they become known —
        // `commands::scope::grant_project_paths` on project open and create,
        // `grant_media_file` on relink — and `persisted-scope` (below) writes
        // the grants to disk so the next launch starts with them.
        //
        // What remains is `$HOME/**` plus `$RESOURCE/**`, the template's own
        // defaults. Narrowing those further is a separate step: it needs every
        // webview read of a user-chosen path outside a project to go through a
        // grant first, and the failure mode of missing one is a file the user
        // can see in the picker but not open.
        // Registered *before* `persisted-scope`: plugins initialise in
        // registration order, and this has to delete the stale scope file
        // before that plugin reads it back in. See the function's own comment
        // for why removing `**` from the config was not enough on its own.
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("asset-scope-reset")
                .setup(|app, _api| {
                    commands::scope::reset_persisted_asset_scope(app);
                    Ok(())
                })
                .build(),
        )
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_os::init())
        .manage(db::DuckDb::new())
        .manage(db::SqliteDb::new())
        .manage(commands::provider_import::ProviderImportCancellation::default())
        .manage(commands::live::LiveStreamManager::new())
        .manage(commands::live::LivePreviewManager::new())
        .manage(commands::burn_in::BurnInExportManager::default())
        .manage(sidecar::SidecarManager::new())
        .setup(|app| {
            log::info!("Application starting up");

            // Start local media server for safe video range request streaming on WebKit (E5-a style)
            let media_token = uuid::Uuid::new_v4().to_string().replace("-", "");
            let listener = std::net::TcpListener::bind("127.0.0.1:0")
                .expect("Failed to bind local media server");
            let media_port = listener
                .local_addr()
                .expect("Failed to query local address")
                .port();
            commands::video::start_media_server(listener, media_token.clone());
            app.manage(commands::video::MediaServerState {
                port: media_port,
                token: media_token,
            });

            // Register a libc::atexit hook that SIGTERMs any FFmpeg child
            // (recording and preview) on process shutdown. Required on
            // macOS: the vendored tao skips AppState::exit() in
            // applicationWillTerminate, so RunEvent::ExitRequested never
            // fires on Cmd+Q and without this hook the camera stays
            // captured after the app quits. SIGTERM rather than SIGKILL so
            // FFmpeg still writes the moov atom — see pid.rs.
            commands::live::install_exit_handler();
            // Locate a bundled static ffmpeg (if shipped) so video features
            // don't depend on a system install. Falls back to system ffmpeg.
            commands::video::init_bundled_ffmpeg(app.handle());
            // Reclaim PNG sequences stranded by a crash mid pitch-animation
            // export; the normal path cleans up after itself.
            commands::pitch_export::cleanup_stale_pitch_animation_frames(app.handle());
            // Same for live-capture HLS scratch dirs: a run that crashed or
            // was killed never removed its segments, which pile up by the
            // gigabyte. Off the setup thread; it is only housekeeping.
            std::thread::spawn(commands::live::remove_stale_hls_dirs);
            log::debug!(
                "App handle initialized for package: {}",
                app.package_info().name
            );

            // Set up global shortcut plugin (without any shortcuts - we register them separately)
            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::Builder;

                app.handle().plugin(Builder::new().build())?;
            }

            // Load saved preferences and register the quick pane shortcut
            #[cfg(desktop)]
            {
                let saved_shortcut = commands::preferences::load_quick_pane_shortcut(app.handle());
                let shortcut_to_register = saved_shortcut
                    .as_deref()
                    .unwrap_or(DEFAULT_QUICK_PANE_SHORTCUT);

                log::info!("Registering quick pane shortcut: {shortcut_to_register}");
                commands::quick_pane::register_quick_pane_shortcut(
                    app.handle(),
                    shortcut_to_register,
                )?;
            }

            // Create the quick pane window (hidden) - must be done on main thread
            if let Err(e) = commands::quick_pane::init_quick_pane(app.handle()) {
                log::error!("Failed to create quick pane: {e}");
                // Non-fatal: app can still run without quick pane
            }

            // NOTE: Application menu is built from JavaScript for i18n support
            // See src/lib/menu.ts for the menu implementation

            // Windows: disable native decorations so custom window controls are used.
            // Config has decorations: true for macOS native traffic lights + rounded corners,
            // but Windows needs decorations off for the custom title bar.
            #[cfg(target_os = "windows")]
            {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_decorations(false);
                }
            }

            // Main-window shutdown runs only after the webview is destroyed.
            // A `tauri://close-requested` JS listener may prevent the first
            // close while it flushes debounced VFX writes. Exiting directly
            // from `CloseRequested` would race that flush; the allowed second
            // close destroys the webview, and `Destroyed` is therefore the
            // durable shutdown boundary.
            //
            // Windows / Linux: we call `app_handle.exit(0)` here because
            // otherwise hidden quick-pane windows keep the process alive
            // after the main window closes — the next launch gets
            // intercepted by tauri-plugin-single-instance, which
            // recreates the main window inside the zombie process and
            // produces a white, unresponsive UI until the user kills
            // the leftover from Task Manager / `pkill`.
            //
            // macOS: we deliberately do NOT call `app_handle.exit(0)`
            // from this callback. Doing so re-enters AppKit termination
            // from inside the window-event main-thread callback, which
            // races with our patched `application_will_terminate` (in
            // `vendor/tao`) and raises an Objective-C exception that
            // bubbles into Rust as "Rust cannot catch foreign
            // exceptions, aborting" — the same crash family the tao
            // patch originally fixed.
            //
            // Instead we just synchronously stop any active FFmpeg
            // children so the recording is properly finalised
            // (SIGTERM — 'q' on stdin on Windows — then up to 12 s for
            // FFmpeg's own faststart pass, see `force_stop`),
            // then let macOS's default close-window behaviour proceed
            // (window hides, app stays in dock). To fully quit the app
            // the user does Cmd+Q, which goes through tao's
            // `applicationWillTerminate` and SIGTERMs FFmpeg on the way
            // out — that path now produces a playable MP4 too.
            if let Some(window) = app.get_webview_window("main") {
                let app_handle = app.handle().clone();
                window.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                        log::info!("Main window close requested; waiting for webview flush guard");
                        return;
                    }
                    if !matches!(event, tauri::WindowEvent::Destroyed) {
                        return;
                    }
                    log::info!("Main window destroyed; performing clean shutdown");

                    #[cfg(target_os = "macos")]
                    {
                        // Stop the live recording (writes moov, runs
                        // faststart) so the file on disk is playable
                        // when the user re-opens the project later.
                        // force_stop returns once FFmpeg has exited
                        // (or the 12 s grace fires), so we block the
                        // close just long enough to finalise the MP4.
                        commands::live::stop_all_live_pipelines(&app_handle);
                        if let Some(sidecar) = app_handle.try_state::<sidecar::SidecarManager>() {
                            sidecar.force_stop();
                        }
                        if let Some(burn_in) =
                            app_handle.try_state::<commands::burn_in::BurnInExportManager>()
                        {
                            burn_in.force_stop();
                        }
                        // Intentional: do not call app_handle.exit(0)
                        // here. See block comment above.
                    }

                    #[cfg(not(target_os = "macos"))]
                    {
                        log::info!("Exiting app to avoid zombie process");
                        app_handle.exit(0);
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(builder.invoke_handler())
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } => {
                if let Some(burn_in) =
                    app_handle.try_state::<commands::burn_in::BurnInExportManager>()
                {
                    burn_in.abort_for_window(&label);
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.set_focus();
                    let _ = window.unminimize();
                } else {
                    recreate_main_window(app_handle);
                }
            }
            tauri::RunEvent::ExitRequested { api, .. } => {
                log::info!("Exit requested, performing clean shutdown...");

                // Stop any running live capture and network preview
                commands::live::stop_all_live_pipelines(app_handle);

                if let Some(sidecar) = app_handle.try_state::<sidecar::SidecarManager>() {
                    sidecar.force_stop();
                }

                if let Some(burn_in) =
                    app_handle.try_state::<commands::burn_in::BurnInExportManager>()
                {
                    burn_in.force_stop();
                }

                // Close DuckDB connection
                if let Some(db) = app_handle.try_state::<db::DuckDb>() {
                    db.close();
                }

                // Close SQLite connection (mirror DuckDB cleanup so the WAL
                // is checkpointed and file handles released cleanly).
                if let Some(db) = app_handle.try_state::<db::SqliteDb>() {
                    db.close();
                }

                let _ = api;
            }
            tauri::RunEvent::Exit => {
                if let Some(burn_in) =
                    app_handle.try_state::<commands::burn_in::BurnInExportManager>()
                {
                    burn_in.force_stop();
                }
                log::info!("App exiting");
            }
            _ => {}
        });
}
