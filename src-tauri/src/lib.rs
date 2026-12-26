use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};

pub mod autoclip;
pub mod capture;
pub mod commands;
pub mod ffmpeg;
pub mod hotkeys;
pub mod notify;
pub mod settings;
pub mod sound;
pub mod streamdeck;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let exiting = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let exiting_setup = std::sync::Arc::clone(&exiting);

    let app = tauri::Builder::default()
        .manage(commands::AppState::default())
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    // Minimize to system tray instead of exiting so background clipping keeps running.
                    api.prevent_close();
                    let _ = window.hide();
                } else if matches!(event, tauri::WindowEvent::Destroyed) {
                    if let Some(overlay) = window.app_handle().get_webview_window("overlay") {
                        let _ = overlay.destroy();
                    }
                    window.app_handle().exit(0);
                }
            }
        })
        .setup(move |app| {
            let _ = app.add_capability(
                tauri::ipc::CapabilityBuilder::new("overlay-minimal")
                    .window("overlay")
                    .permission("core:event:allow-listen")
                    .permission("core:event:allow-unlisten"),
            );

            let state = app.state::<commands::AppState>();
            let current_settings = state.settings.lock().map(|g| g.clone()).unwrap_or_default();
            commands::allow_clips_folder_scope(app.handle(), &current_settings.clips_folder);
            settings::ensure_clips_folder_structure(std::path::Path::new(
                &current_settings.clips_folder,
            ));

            if let Ok(base_cache) = app.path().app_cache_dir() {
                let editor_cache_dir = base_cache.join("clipmaid_editor");
                if std::fs::create_dir_all(&editor_cache_dir).is_ok() {
                    if let Ok(mut guard) = state.cache_dir.lock() {
                        *guard = editor_cache_dir.clone();
                    }
                    let _ = app
                        .asset_protocol_scope()
                        .allow_directory(&editor_cache_dir, true);
                }
            }

            if let Ok(mut hk) = state.hotkeys.lock() {
                hk.start(app.handle().clone(), &current_settings);
            }

            if let Ok(mut ac) = state.autoclip.lock() {
                ac.start(
                    app.handle().clone(),
                    std::sync::Arc::clone(&state.settings),
                    std::sync::Arc::clone(&state.capture),
                    std::sync::Arc::clone(&state.metadata),
                    std::sync::Arc::clone(&state.probe_cache),
                );
            }

            if let Ok(mut sd) = state.streamdeck.lock() {
                sd.start(
                    app.handle().clone(),
                    std::sync::Arc::clone(&state.capture),
                    std::sync::Arc::clone(&state.manual_recorder),
                    std::sync::Arc::clone(&state.settings),
                );
            }

            // Automatically start the continuous replay buffer on launch so clipping is always ready.
            if (current_settings.autostart_with_windows || current_settings.auto_clip_enabled)
                && ffmpeg::is_available()
            {
                let capture_arc = std::sync::Arc::clone(&state.capture);
                let settings_clone = current_settings.clone();
                let exiting_thread = std::sync::Arc::clone(&exiting_setup);
                std::thread::spawn(move || {
                    if exiting_thread.load(std::sync::atomic::Ordering::Acquire) {
                        return;
                    }
                    if let Ok(mut manager) = capture_arc.lock() {
                        if exiting_thread.load(std::sync::atomic::Ordering::Acquire) {
                            return;
                        }
                        let _ = manager.start(&settings_clone);
                    }
                });
            }

            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_icon(tauri::include_image!("./icons/icon.png"));
                let _ = win.center();
                let _ = win.show();
                let _ = win.set_focus();
            }

            let show_item = MenuItem::with_id(app, "tray_show", "Clipmaid öffnen", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let clip_item = MenuItem::with_id(app, "tray_clip", "Clip speichern", true, None::<&str>)?;
            let replay_item = MenuItem::with_id(app, "tray_replay", "Replay-Buffer An/Aus", true, None::<&str>)?;
            let rec_item = MenuItem::with_id(app, "tray_rec", "Aufnahme Start/Stopp", true, None::<&str>)?;
            let shot_item = MenuItem::with_id(app, "tray_shot", "4K Screenshot", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "tray_quit", "Clipmaid beenden", true, None::<&str>)?;
            let tray_menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &sep1,
                    &clip_item,
                    &replay_item,
                    &rec_item,
                    &shot_item,
                    &sep2,
                    &quit_item,
                ],
            )?;

            let _tray = TrayIconBuilder::new()
                .icon(tauri::include_image!("./icons/icon.png"))
                .tooltip("Clipmaid — läuft im Hintergrund")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app_handle, event| match event.id().as_ref() {
                    "tray_show" => {
                        if let Some(win) = app_handle.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "tray_clip" => {
                        let _ = app_handle.emit("clipmaid://hotkey", "save_clip");
                    }
                    "tray_replay" => {
                        let _ = app_handle.emit("clipmaid://hotkey", "toggle_desktop_capture");
                    }
                    "tray_rec" => {
                        let _ = app_handle.emit("clipmaid://hotkey", "toggle_manual_recording");
                    }
                    "tray_shot" => {
                        let _ = app_handle.emit("clipmaid://hotkey", "take_screenshot");
                    }
                    "tray_quit" => {
                        if let Some(overlay) = app_handle.get_webview_window("overlay") {
                            let _ = overlay.destroy();
                        }
                        app_handle.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(win) = tray.app_handle().get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                })
                .build(app)?;

            if let Ok(overlay) = tauri::WebviewWindowBuilder::new(
                app,
                "overlay",
                tauri::WebviewUrl::App("index.html?overlay=1".into()),
            )
            .title("Clipmaid Overlay")
            .inner_size(390.0, 96.0)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .visible(false)
            .focusable(false)
            .shadow(false)
            .build()
            {
                let _ = overlay.set_ignore_cursor_events(true);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_info,
            commands::get_settings,
            commands::save_settings,
            commands::set_hotkeys_paused,
            commands::get_storage_stats,
            commands::list_monitors,
            commands::list_audio_devices,
            commands::list_audio_sessions,
            commands::list_drives,
            commands::pick_clips_folder,
            commands::pick_custom_sound_file,
            commands::list_clips,
            commands::delete_clip,
            commands::list_screenshots,
            commands::delete_screenshot,
            commands::update_clip_metadata,
            commands::cleanup_old_clips,
            commands::get_clip_waveform,
            commands::get_clip_track_waveforms,
            commands::get_clip_filmstrip,
            commands::get_clip_audio_preview_tracks,
            commands::capture_frame_snapshot,
            commands::trim_and_export_clip,
            commands::start_replay_buffer,
            commands::stop_replay_buffer,
            commands::set_desktop_capture_mode,
            commands::toggle_mic_mute,
            commands::save_replay_clip,
            commands::get_capture_status,
            commands::start_manual_recording,
            commands::stop_manual_recording,
            commands::get_manual_recording_status,
            commands::take_screenshot,
            commands::add_bookmark,
            commands::copy_file_to_clipboard,
            commands::check_for_updates,
            commands::open_release_url,
            commands::install_gsi_config,
            commands::test_auto_clip,
            commands::test_notification_overlay,
            commands::open_clips_folder,
            commands::reveal_file,
            commands::pick_media_files,
            commands::probe_media_asset,
            commands::get_clip_filmstrip_lod,
            commands::get_clip_waveform_lod,
            commands::generate_reversed_proxy,
            commands::write_temp_overlay_png,
            commands::export_timeline_project,
            commands::save_editor_project,
            commands::load_editor_project,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Clipmaid");

    app.run(move |app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            exiting.store(true, std::sync::atomic::Ordering::Release);
            let state = app_handle.state::<commands::AppState>();
            if let Ok(mut hk) = state.hotkeys.lock() {
                hk.stop();
            }
            if let Ok(mut ac) = state.autoclip.lock() {
                ac.stop();
            }
            if let Ok(mut sd) = state.streamdeck.lock() {
                sd.stop();
            }
            if let Ok(mut manager) = state.capture.lock() {
                manager.stop();
            };
            if let Ok(mut recorder) = state.manual_recorder.lock() {
                let _ = recorder.stop();
            };
        }
    });
}
