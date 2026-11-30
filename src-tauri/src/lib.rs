pub mod capture;
pub mod commands;
pub mod ffmpeg;
pub mod settings;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(commands::AppState::default())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::get_app_info,
            commands::get_settings,
            commands::save_settings,
            commands::get_storage_stats,
            commands::list_clips,
            commands::delete_clip,
            commands::update_clip_metadata,
            commands::cleanup_old_clips,
            commands::get_clip_waveform,
            commands::trim_and_export_clip,
            commands::start_replay_buffer,
            commands::stop_replay_buffer,
            commands::save_replay_clip,
            commands::get_capture_status,
            commands::open_clips_folder,
            commands::reveal_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Clipmaid");
}
