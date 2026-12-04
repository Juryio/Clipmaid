use tauri::Manager;

pub mod capture;
pub mod commands;
pub mod ffmpeg;
pub mod hotkeys;
pub mod settings;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(commands::AppState::default())
        .setup(|app| {
            let state = app.state::<commands::AppState>();
            let current_settings = state.settings.lock().map(|g| g.clone()).unwrap_or_default();
            commands::allow_clips_folder_scope(app.handle(), &current_settings.clips_folder);

            if let Ok(mut hk) = state.hotkeys.lock() {
                hk.start(app.handle().clone(), &current_settings);
            }

            // Respect `auto_clip_enabled`: automatically arm the replay buffer on startup.
            if current_settings.auto_clip_enabled && ffmpeg::is_available() {
                let capture_arc = std::sync::Arc::clone(&state.capture);
                let settings_clone = current_settings.clone();
                std::thread::spawn(move || {
                    if let Ok(mut manager) = capture_arc.lock() {
                        let _ = manager.start(&settings_clone);
                    }
                });
            }

            if let Some(win) = app.get_webview_window("main") {
                let _ = win.center();
                let _ = win.show();
                let _ = win.set_focus();
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_info,
            commands::get_settings,
            commands::save_settings,
            commands::get_storage_stats,
            commands::list_monitors,
            commands::list_audio_devices,
            commands::list_clips,
            commands::delete_clip,
            commands::update_clip_metadata,
            commands::cleanup_old_clips,
            commands::get_clip_waveform,
            commands::get_clip_track_waveforms,
            commands::capture_frame_snapshot,
            commands::trim_and_export_clip,
            commands::start_replay_buffer,
            commands::stop_replay_buffer,
            commands::set_desktop_capture_mode,
            commands::toggle_mic_mute,
            commands::save_replay_clip,
            commands::get_capture_status,
            commands::open_clips_folder,
            commands::reveal_file,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Clipmaid");

    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            let state = app_handle.state::<commands::AppState>();
            if let Ok(mut hk) = state.hotkeys.lock() {
                hk.stop();
            }
            if let Ok(mut manager) = state.capture.lock() {
                manager.stop();
            };
        }
    });
}
