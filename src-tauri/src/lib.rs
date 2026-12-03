use tauri::Manager;

pub mod capture;
pub mod commands;
pub mod ffmpeg;
pub mod settings;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(commands::AppState::default())
        .plugin(tauri_plugin_opener::init())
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
            if let Ok(mut manager) = state.capture.lock() {
                manager.stop();
            };
        }
    });
}
