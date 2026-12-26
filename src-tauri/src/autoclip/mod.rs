//! Modular Auto-Clip engine supporting official local Live APIs (CS2 GSI, LoL Live Client Data,
//! Dota 2 GSI, War Thunder HTTP API, Minecraft latest.log), Windows-native OCR Vision detection
//! (BETA), and a universal Voice/Audio-Hype trigger (BETA).

pub mod vision;

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{AppHandle, Emitter};

use crate::capture::{self, ReplayBufferManager};
use crate::commands;
use crate::ffmpeg;
use crate::notify;
use crate::settings::{AutoClipConfig, AutoClipGameRule, ClipmaidSettings, MetadataStore, ProbeCacheStore};
use crate::sound::{self, SoundKind};

/// Tracks CS2 round kills & deaths across GSI payloads.
#[derive(Debug, Default)]
pub struct Cs2GsiTracker {
    last_round_kills: u32,
    last_round_hs: u32,
    last_deaths: u32,
    last_bomb_state: String,
    initialized: bool,
}

impl Cs2GsiTracker {
    pub fn process_json(&mut self, json: &Value) -> Vec<(&'static str, &'static str)> {
        let mut events = Vec::new();
        let state = json.get("player").and_then(|p| p.get("state"));
        let match_stats = json.get("player").and_then(|p| p.get("match_stats"));
        let round_kills = state
            .and_then(|s| s.get("round_kills"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let round_hs = state
            .and_then(|s| s.get("round_killhs"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let deaths = match_stats
            .and_then(|s| s.get("deaths"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let bomb_state = json
            .get("round")
            .and_then(|r| r.get("bomb"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        if !self.initialized {
            self.initialized = true;
            self.last_round_kills = round_kills;
            self.last_round_hs = round_hs;
            self.last_deaths = deaths;
            self.last_bomb_state = bomb_state;
            return events;
        }

        if round_kills > self.last_round_kills {
            match round_kills {
                2 => events.push(("double_kill", "Double Kill")),
                3 => events.push(("triple_kill", "Triple Kill")),
                4 => events.push(("quadra_kill", "Quadra Kill")),
                k if k >= 5 => events.push(("ace", "Ace (5K)")),
                _ => {}
            }
            if round_hs > self.last_round_hs {
                events.push(("headshot", "Headshot"));
            }
        }
        if deaths > self.last_deaths {
            events.push(("death", "Eigener Tod"));
        }
        if bomb_state != self.last_bomb_state
            && (bomb_state == "planted" || bomb_state == "defused")
        {
            let label = if bomb_state == "planted" {
                "Bombe gelegt"
            } else {
                "Bombe entschärft"
            };
            events.push(("bomb", label));
        }

        self.last_round_kills = round_kills;
        self.last_round_hs = round_hs;
        self.last_deaths = deaths;
        self.last_bomb_state = bomb_state;
        events
    }
}

/// Tracks Dota 2 kills, killstreaks, deaths, and Roshan state across GSI payloads.
#[derive(Debug, Default)]
pub struct Dota2GsiTracker {
    last_kills: u32,
    last_deaths: u32,
    last_streak: u32,
    last_roshan_state: String,
    initialized: bool,
}

impl Dota2GsiTracker {
    pub fn process_json(&mut self, json: &Value) -> Vec<(&'static str, &'static str)> {
        let mut events = Vec::new();
        let player = json.get("player");
        let kills = player
            .and_then(|p| p.get("kills"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let deaths = player
            .and_then(|p| p.get("deaths"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let streak = player
            .and_then(|p| p.get("kill_streak"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let roshan = json
            .get("map")
            .and_then(|m| m.get("roshan_state"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        if !self.initialized {
            self.initialized = true;
            self.last_kills = kills;
            self.last_deaths = deaths;
            self.last_streak = streak;
            self.last_roshan_state = roshan;
            return events;
        }

        if kills > self.last_kills {
            let delta = kills - self.last_kills;
            if streak >= 5 || delta >= 5 {
                events.push(("rampage", "Rampage"));
            } else if streak == 4 {
                events.push(("ultra_kill", "Ultra Kill"));
            } else if streak == 3 {
                events.push(("triple_kill", "Triple Kill"));
            } else if streak == 2 {
                events.push(("double_kill", "Double Kill"));
            }
        }
        if deaths > self.last_deaths {
            events.push(("death", "Eigener Tod"));
        }
        if roshan != self.last_roshan_state && roshan == "respawn_base" {
            events.push(("roshan", "Roshan besiegt"));
        }

        self.last_kills = kills;
        self.last_deaths = deaths;
        self.last_streak = streak;
        self.last_roshan_state = roshan;
        events
    }
}

/// Parses League of Legends Live Client Data API events (`https://127.0.0.1:2999/liveclientdata/eventdata`).
pub fn parse_lol_events(json: &Value, last_event_id: &mut i64) -> Vec<(&'static str, &'static str)> {
    let mut out = Vec::new();
    let Some(events) = json.get("Events").and_then(|v| v.as_array()) else {
        return out;
    };

    for ev in events {
        let id = ev.get("EventID").and_then(|v| v.as_i64()).unwrap_or(-1);
        if id <= *last_event_id {
            continue;
        }
        *last_event_id = id;

        let name = ev.get("EventName").and_then(|v| v.as_str()).unwrap_or("");
        match name {
            "Multikill" => {
                let streak = ev.get("KillStreak").and_then(|v| v.as_u64()).unwrap_or(0);
                match streak {
                    2 => out.push(("double_kill", "Double Kill")),
                    3 => out.push(("triple_kill", "Triple Kill")),
                    4 => out.push(("quadra_kill", "Quadra Kill")),
                    s if s >= 5 => out.push(("penta_kill", "Penta Kill")),
                    _ => {}
                }
            }
            "FirstBlood" => out.push(("first_blood", "First Blood")),
            "DragonKill" => out.push(("objective", "Dragon Kill")),
            "BaronKill" => out.push(("objective", "Baron Kill")),
            "ChampionKill" => {
                // Only flag if explicitly requested via generic kill/death logic later
            }
            _ => {}
        }
    }
    out
}

/// Parses War Thunder local HTTP `/hudmsg` JSON messages (`http://127.0.0.1:8111/hudmsg?lastEvt=0&lastDmg=0`).
pub fn parse_warthunder_hudmsg(
    json: &Value,
    last_id: &mut i64,
) -> Vec<(&'static str, &'static str)> {
    let mut out = Vec::new();
    let Some(damage) = json.get("damage").and_then(|v| v.as_array()) else {
        return out;
    };
    let mut kills_in_batch = 0u32;
    for entry in damage {
        let id = entry.get("id").and_then(|v| v.as_i64()).unwrap_or(-1);
        if id <= *last_id {
            continue;
        }
        *last_id = id;
        let msg = entry
            .get("msg")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if msg.contains("destroyed") || msg.contains("zerstört") || msg.contains("shot down") {
            kills_in_batch += 1;
            out.push(("kill", "Abschuss"));
        } else if msg.contains("critical") || msg.contains("kritisch") {
            out.push(("critical", "Kritischer Treffer"));
        } else if msg.contains("you were destroyed") || msg.contains("wurden zerstört") {
            out.push(("death", "Zerstört"));
        }
    }
    if kills_in_batch >= 2 {
        out.push(("multi_kill", "Multi-Kill"));
    }
    out
}

/// Parses a single line from Minecraft Java `latest.log` (English & German).
pub fn parse_minecraft_log_line(line: &str) -> Option<(&'static str, &'static str)> {
    let lower = line.to_ascii_lowercase();
    if lower.contains("has made the advancement")
        || lower.contains("hat den fortschritt")
        || lower.contains("has reached the goal")
        || lower.contains("has completed the challenge")
    {
        return Some(("advancement", "Advancement"));
    }
    if lower.contains("ender dragon") && lower.contains("slain")
        || lower.contains("wither") && lower.contains("slain")
        || lower.contains("enderdrache") && lower.contains("besiegt")
    {
        return Some(("boss_kill", "Boss besiegt"));
    }
    if lower.contains("was slain by")
        || lower.contains("fell from a high place")
        || lower.contains("tried to swim in lava")
        || lower.contains("blew up")
        || lower.contains("wurde von")
        || lower.contains("fiel aus großer höhe")
    {
        return Some(("death", "Tod"));
    }
    None
}

/// Maps a normalized active game window name to its Auto-Clip rule ID.
pub fn match_active_game_to_rule_id(active_game: &str) -> Option<&'static str> {
    let lower = active_game.to_ascii_lowercase();
    if lower.contains("counter-strike") || lower == "cs2" || lower.contains("csgo") {
        Some("cs2")
    } else if lower.contains("league of legends") {
        Some("lol")
    } else if lower.contains("dota 2") || lower.contains("dota2") {
        Some("dota2")
    } else if lower.contains("war thunder") || lower == "aces" {
        Some("warthunder")
    } else if lower.contains("minecraft") || lower == "javaw" {
        Some("minecraft")
    } else if lower.contains("valorant") {
        Some("valorant")
    } else if lower.contains("fortnite") {
        Some("fortnite")
    } else if lower.contains("call of duty") || lower.contains("warzone") || lower.contains("modern warfare") {
        Some("cod")
    } else if lower.contains("apex legends") || lower == "r5apex" {
        Some("apex")
    } else if lower.contains("overwatch") {
        Some("overwatch2")
    } else if lower.contains("rainbow six") || lower.contains("rainbowsix") {
        Some("r6")
    } else if lower.contains("pubg") || lower.contains("tslgame") {
        Some("pubg")
    } else {
        None
    }
}

fn find_steam_game_cfg_dir(game_id: &str) -> Option<PathBuf> {
    let rel = match game_id {
        "cs2" => "Counter-Strike Global Offensive/game/csgo/cfg",
        "dota2" => "dota 2 beta/game/dota/cfg",
        _ => return None,
    };

    let mut roots: Vec<PathBuf> = Vec::new();
    for letter in ['C', 'D', 'E', 'F', 'G'] {
        roots.push(PathBuf::from(format!("{letter}:/Program Files (x86)/Steam")));
        roots.push(PathBuf::from(format!("{letter}:/SteamLibrary")));
        roots.push(PathBuf::from(format!("{letter}:/Steam")));
    }

    // Also parse Steam's libraryfolders.vdf if present
    let mut extra_roots = Vec::new();
    for root in &roots {
        let vdf = root.join("steamapps").join("libraryfolders.vdf");
        if let Ok(content) = fs::read_to_string(&vdf) {
            for line in content.lines() {
                if let Some(idx) = line.find("\"path\"") {
                    let rest = &line[idx + 6..];
                    let quoted: Vec<&str> = rest.split('"').collect();
                    if quoted.len() >= 2 {
                        let cleaned = quoted[1].replace("\\\\", "/");
                        extra_roots.push(PathBuf::from(cleaned));
                    }
                }
            }
        }
    }
    roots.extend(extra_roots);

    for root in roots {
        let candidate = root.join("steamapps").join("common").join(rel);
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    None
}

/// Writes `gamestate_integration_clipmaid.cfg` into CS2 or Dota 2's Steam cfg directory.
pub fn install_gsi_config(game_id: &str, port: u16) -> Result<String, String> {
    let (label, endpoint, body) = match game_id {
        "cs2" => (
            "Counter-Strike 2",
            "cs2",
            format!(
                "\"Clipmaid GSI\"\n{{\n  \"uri\" \"http://127.0.0.1:{port}/cs2\"\n  \"timeout\" \"5.0\"\n  \"buffer\" \"0.1\"\n  \"throttle\" \"0.1\"\n  \"heartbeat\" \"30.0\"\n  \"data\"\n  {{\n    \"provider\" \"1\"\n    \"map\" \"1\"\n    \"round\" \"1\"\n    \"player_state\" \"1\"\n    \"player_match_stats\" \"1\"\n  }}\n}}\n"
            ),
        ),
        "dota2" => (
            "Dota 2",
            "dota2",
            format!(
                "\"Clipmaid GSI\"\n{{\n  \"uri\" \"http://127.0.0.1:{port}/dota2\"\n  \"timeout\" \"5.0\"\n  \"buffer\" \"0.1\"\n  \"throttle\" \"0.1\"\n  \"heartbeat\" \"30.0\"\n  \"data\"\n  {{\n    \"provider\" \"1\"\n    \"map\" \"1\"\n    \"player\" \"1\"\n  }}\n}}\n"
            ),
        ),
        _ => return Err(format!("GSI-Config wird für '{game_id}' nicht unterstützt.")),
    };
    let _ = endpoint;

    let cfg_dir = find_steam_game_cfg_dir(game_id).ok_or_else(|| {
        format!("{label} cfg-Ordner wurde nicht automatisch gefunden. Ist das Spiel über Steam installiert?")
    })?;
    let target = cfg_dir.join("gamestate_integration_clipmaid.cfg");
    fs::write(&target, body.as_bytes())
        .map_err(|e| format!("GSI-Config konnte nicht geschrieben werden: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

fn find_enabled_trigger(
    config: &AutoClipConfig,
    game_id: &str,
    trigger_id: &str,
) -> Option<(String, u32, u32)> {
    if !config.enabled {
        return None;
    }
    let rule: &AutoClipGameRule = config.games.iter().find(|g| g.id == game_id)?;
    if !rule.enabled {
        return None;
    }
    let enabled = rule
        .triggers
        .iter()
        .any(|t| t.id == trigger_id && t.enabled);
    if !enabled {
        return None;
    }
    let cooldown = if rule.cooldown_secs > 0 {
        rule.cooldown_secs
    } else {
        config.default_cooldown_secs.max(5)
    };
    Some((rule.name.clone(), rule.clip_duration_sec.clamp(10, 120), cooldown))
}

#[derive(Clone)]
struct TriggerContext {
    app_handle: AppHandle,
    settings: Arc<Mutex<ClipmaidSettings>>,
    capture: Arc<Mutex<ReplayBufferManager>>,
    metadata: Arc<Mutex<MetadataStore>>,
    probe_cache: Arc<Mutex<ProbeCacheStore>>,
    cooldowns: Arc<Mutex<HashMap<String, Instant>>>,
}

impl TriggerContext {
    fn maybe_trigger(&self, game_id: &str, trigger_id: &str, event_label: &str) {
        let current_settings = match self.settings.lock() {
            Ok(g) => g.clone(),
            Err(_) => return,
        };
        let Some((game_name, duration_sec, cooldown_secs)) =
            find_enabled_trigger(&current_settings.auto_clip_config, game_id, trigger_id)
        else {
            return;
        };
        self.fire_clip(
            game_id,
            &game_name,
            event_label,
            duration_sec,
            cooldown_secs,
            current_settings,
        );
    }

    fn maybe_trigger_voice_hype(&self, peak: u32) {
        let current_settings = match self.settings.lock() {
            Ok(g) => g.clone(),
            Err(_) => return,
        };
        let cfg = &current_settings.auto_clip_config;
        if !cfg.enabled || !cfg.voice_hype_enabled {
            return;
        }
        let threshold_scaled = u32::from(cfg.voice_hype_threshold.clamp(20, 100)) * 10;
        if peak < threshold_scaled {
            return;
        }
        let (game_name, _) = capture::resolve_current_game(None);
        let duration_sec = cfg.voice_hype_duration_sec.clamp(10, 120);
        let cooldown_secs = cfg.default_cooldown_secs.max(10);
        self.fire_clip(
            "voice_hype",
            &game_name,
            "Audio-Hype (BETA)",
            duration_sec,
            cooldown_secs,
            current_settings,
        );
    }

    fn fire_clip(
        &self,
        cooldown_key: &str,
        game_name: &str,
        event_label: &str,
        duration_sec: u32,
        cooldown_secs: u32,
        current_settings: ClipmaidSettings,
    ) {
        {
            let Ok(mut cd) = self.cooldowns.lock() else {
                return;
            };
            if let Some(last) = cd.get(cooldown_key) {
                if last.elapsed() < Duration::from_secs(u64::from(cooldown_secs)) {
                    return;
                }
            }
            cd.insert(cooldown_key.to_string(), Instant::now());
        }

        let delay = current_settings
            .auto_clip_config
            .post_event_delay_secs
            .min(10);
        let game_name = game_name.to_string();
        let event_label = event_label.to_string();
        let app_handle = self.app_handle.clone();
        let capture_arc = Arc::clone(&self.capture);
        let meta_arc = Arc::clone(&self.metadata);
        let probe_cache_arc = Arc::clone(&self.probe_cache);

        thread::spawn(move || {
            if delay > 0 {
                thread::sleep(Duration::from_secs(u64::from(delay)));
            }
            let clips_dir = PathBuf::from(&current_settings.clips_folder);
            let (saved_path, audio_roles) = {
                let Ok(mut manager) = capture_arc.lock() else {
                    return;
                };
                let roles = manager.active_audio_roles();
                match manager.save_clip(&clips_dir, duration_sec, &game_name) {
                    Ok(p) => (p, roles),
                    Err(err) => {
                        eprintln!("Clipmaid Auto-Clip save failed ({game_name} · {event_label}): {err}");
                        return;
                    }
                }
            };

            let badge = format!("Auto: {event_label}");
            let record = match commands::finalize_recorded_file(
                &saved_path,
                &clips_dir,
                game_name.clone(),
                "gaming",
                badge,
                audio_roles,
                Vec::new(),
                &meta_arc,
                &probe_cache_arc,
            ) {
                Ok(r) => r,
                Err(err) => {
                    eprintln!("Clipmaid Auto-Clip finalize failed: {err}");
                    return;
                }
            };

            if current_settings.sound_enabled {
                sound::play_sound_with_custom(
                    SoundKind::Clip,
                    Some(&current_settings.custom_clip_sound_path),
                );
            }
            notify::show_overlay(
                &app_handle,
                &current_settings,
                "Auto-Clip ausgelöst!",
                &format!("{game_name} · {event_label}"),
                "clip",
            );
            let _ = app_handle.emit("auto-clip-saved", &record);
        });
    }
}

fn read_http_post_body(stream: &mut TcpStream) -> Option<(String, String)> {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let mut raw = vec![0u8; 65_536];
    let n = stream.read(&mut raw).ok()?;
    if n == 0 {
        return None;
    }
    raw.truncate(n);
    let text = String::from_utf8_lossy(&raw).to_string();
    let (header, body) = text.split_once("\r\n\r\n")?;
    let first_line = header.lines().next()?;
    let path = first_line.split_whitespace().nth(1)?.to_string();
    Some((path, body.to_string()))
}

fn is_port_open(port: u16) -> bool {
    let addr = format!("127.0.0.1:{port}");
    addr.parse()
        .ok()
        .and_then(|sa| TcpStream::connect_timeout(&sa, Duration::from_millis(150)).ok())
        .is_some()
}

fn fetch_local_json_via_curl(url: &str) -> Option<Value> {
    let mut cmd = Command::new("curl");
    ffmpeg::configure_no_window(&mut cmd);
    let output = cmd
        .args(["-s", "-k", "--max-time", "1", url])
        .output()
        .ok()?;
    if !output.status.success() || output.stdout.is_empty() {
        return None;
    }
    serde_json::from_slice(&output.stdout).ok()
}

fn minecraft_latest_log_path() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let appdata = std::env::var("APPDATA").ok()?;
        let p = PathBuf::from(appdata).join(".minecraft").join("logs").join("latest.log");
        p.is_file().then_some(p)
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/// Manages background Auto-Clip listeners (local HTTP GSI, API/log pollers, Vision OCR, Voice-Hype).
pub struct AutoClipManager {
    stop_flag: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
}

impl Default for AutoClipManager {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for AutoClipManager {
    fn drop(&mut self) {
        self.stop();
    }
}

impl AutoClipManager {
    pub fn new() -> Self {
        Self {
            stop_flag: Arc::new(AtomicBool::new(false)),
            threads: Vec::new(),
        }
    }

    pub fn start(
        &mut self,
        app_handle: AppHandle,
        settings: Arc<Mutex<ClipmaidSettings>>,
        capture: Arc<Mutex<ReplayBufferManager>>,
        metadata: Arc<Mutex<MetadataStore>>,
        probe_cache: Arc<Mutex<ProbeCacheStore>>,
    ) {
        self.stop();
        self.stop_flag.store(false, Ordering::SeqCst);

        let ctx = TriggerContext {
            app_handle,
            settings: Arc::clone(&settings),
            capture,
            metadata,
            probe_cache,
            cooldowns: Arc::new(Mutex::new(HashMap::new())),
        };

        let gsi_port = settings
            .lock()
            .map(|g| g.auto_clip_config.gsi_port)
            .unwrap_or(42891);

        // 1. Local HTTP GSI listener for CS2 & Dota 2
        let stop_gsi = Arc::clone(&self.stop_flag);
        let ctx_gsi = ctx.clone();
        self.threads.push(thread::spawn(move || {
            let addr = format!("127.0.0.1:{gsi_port}");
            let Ok(listener) = TcpListener::bind(&addr) else {
                eprintln!("Clipmaid GSI listener could not bind {addr}");
                return;
            };
            let _ = listener.set_nonblocking(true);
            let mut cs2 = Cs2GsiTracker::default();
            let mut dota = Dota2GsiTracker::default();

            while !stop_gsi.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if let Some((path, body)) = read_http_post_body(&mut stream) {
                            if let Ok(json) = serde_json::from_str::<Value>(&body) {
                                if path.starts_with("/dota2") {
                                    for (tid, label) in dota.process_json(&json) {
                                        ctx_gsi.maybe_trigger("dota2", tid, label);
                                    }
                                } else {
                                    for (tid, label) in cs2.process_json(&json) {
                                        ctx_gsi.maybe_trigger("cs2", tid, label);
                                    }
                                }
                            }
                            let _ = stream.write_all(
                                b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK",
                            );
                        }
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(120));
                    }
                    Err(_) => {
                        thread::sleep(Duration::from_millis(250));
                    }
                }
            }
        }));

        // 2. Background poller for LoL, War Thunder, Minecraft log, Vision OCR (BETA), and Voice-Hype (BETA)
        let stop_poll = Arc::clone(&self.stop_flag);
        let ctx_poll = ctx;
        self.threads.push(thread::spawn(move || {
            let mut lol_last_event_id: i64 = -1;
            let mut wt_last_id: i64 = -1;
            let mut mc_offset: u64 = minecraft_latest_log_path()
                .and_then(|p| fs::metadata(p).ok())
                .map(|m| m.len())
                .unwrap_or(0);
            let mut ocr_prev_hash: u64 = 0;

            while !stop_poll.load(Ordering::SeqCst) {
                let cfg = ctx_poll
                    .settings
                    .lock()
                    .map(|g| g.auto_clip_config.clone())
                    .unwrap_or_default();

                if !cfg.enabled {
                    thread::sleep(Duration::from_millis(1500));
                    continue;
                }

                // Voice-Hype (universal BETA trigger)
                if cfg.voice_hype_enabled {
                    let peak = capture::wasapi_loopback::current_live_audio_peak();
                    ctx_poll.maybe_trigger_voice_hype(peak);
                }

                // LoL Live Client Data API (port 2999)
                if cfg.games.iter().any(|g| g.id == "lol" && g.enabled) && is_port_open(2999) {
                    if let Some(json) =
                        fetch_local_json_via_curl("https://127.0.0.1:2999/liveclientdata/eventdata")
                    {
                        for (tid, label) in parse_lol_events(&json, &mut lol_last_event_id) {
                            ctx_poll.maybe_trigger("lol", tid, label);
                        }
                    }
                }

                // War Thunder local HTTP API (port 8111)
                if cfg.games.iter().any(|g| g.id == "warthunder" && g.enabled) && is_port_open(8111)
                {
                    if let Some(json) =
                        fetch_local_json_via_curl("http://127.0.0.1:8111/hudmsg?lastEvt=0&lastDmg=0")
                    {
                        for (tid, label) in parse_warthunder_hudmsg(&json, &mut wt_last_id) {
                            ctx_poll.maybe_trigger("warthunder", tid, label);
                        }
                    }
                }

                // Minecraft Java latest.log tail
                if cfg.games.iter().any(|g| g.id == "minecraft" && g.enabled) {
                    if let Some(log_path) = minecraft_latest_log_path() {
                        if let Ok(mut file) = File::open(&log_path) {
                            if let Ok(meta) = file.metadata() {
                                if meta.len() < mc_offset {
                                    mc_offset = 0;
                                }
                                if meta.len() > mc_offset
                                    && file.seek(SeekFrom::Start(mc_offset)).is_ok()
                                {
                                    let mut new_text = String::new();
                                    if file.read_to_string(&mut new_text).is_ok() {
                                        mc_offset = meta.len();
                                        for line in new_text.lines() {
                                            if let Some((tid, label)) =
                                                parse_minecraft_log_line(line)
                                            {
                                                ctx_poll.maybe_trigger("minecraft", tid, label);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Vision OCR (BETA) only when a matching enabled beta game is active
                let (active_game, is_game) = capture::resolve_current_game(None);
                if is_game {
                    if let Some(rule_id) = match_active_game_to_rule_id(&active_game) {
                        if cfg
                            .games
                            .iter()
                            .any(|g| g.id == rule_id && g.is_beta && g.enabled)
                        {
                            if let Some((tid, label)) =
                                vision::capture_and_ocr_hud(rule_id, &mut ocr_prev_hash)
                            {
                                ctx_poll.maybe_trigger(rule_id, &tid, &label);
                            }
                        }
                    }
                }

                thread::sleep(Duration::from_millis(1200));
            }
        }));
    }

    pub fn stop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        for handle in self.threads.drain(..) {
            let _ = handle.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cs2_gsi_detects_double_triple_ace_headshot_and_bomb() {
        let mut tracker = Cs2GsiTracker::default();
        assert!(tracker
            .process_json(&json!({
                "player": { "state": { "round_kills": 0, "round_killhs": 0 }, "match_stats": { "deaths": 0 } },
                "round": { "bomb": "" }
            }))
            .is_empty());

        let e2 = tracker.process_json(&json!({
            "player": { "state": { "round_kills": 2, "round_killhs": 1 }, "match_stats": { "deaths": 0 } },
            "round": { "bomb": "planted" }
        }));
        assert!(e2.contains(&("double_kill", "Double Kill")));
        assert!(e2.contains(&("headshot", "Headshot")));
        assert!(e2.contains(&("bomb", "Bombe gelegt")));

        let e3 = tracker.process_json(&json!({
            "player": { "state": { "round_kills": 3, "round_killhs": 1 }, "match_stats": { "deaths": 0 } },
            "round": { "bomb": "planted" }
        }));
        assert_eq!(e3, vec![("triple_kill", "Triple Kill")]);

        let e5 = tracker.process_json(&json!({
            "player": { "state": { "round_kills": 5, "round_killhs": 2 }, "match_stats": { "deaths": 1 } },
            "round": { "bomb": "defused" }
        }));
        assert!(e5.contains(&("ace", "Ace (5K)")));
        assert!(e5.contains(&("death", "Eigener Tod")));
        assert!(e5.contains(&("bomb", "Bombe entschärft")));
    }

    #[test]
    fn dota2_gsi_detects_streaks_and_roshan() {
        let mut tracker = Dota2GsiTracker::default();
        assert!(tracker
            .process_json(&json!({ "player": { "kills": 0, "deaths": 0, "kill_streak": 0 }, "map": { "roshan_state": "alive" } }))
            .is_empty());
        let ev = tracker.process_json(&json!({
            "player": { "kills": 3, "deaths": 0, "kill_streak": 3 },
            "map": { "roshan_state": "respawn_base" }
        }));
        assert!(ev.contains(&("triple_kill", "Triple Kill")));
        assert!(ev.contains(&("roshan", "Roshan besiegt")));
    }

    #[test]
    fn parses_lol_and_warthunder_and_minecraft_events() {
        let mut lol_id = -1;
        let lol_ev = parse_lol_events(
            &json!({
                "Events": [
                    { "EventID": 1, "EventName": "FirstBlood" },
                    { "EventID": 2, "EventName": "Multikill", "KillStreak": 3 },
                    { "EventID": 3, "EventName": "DragonKill" }
                ]
            }),
            &mut lol_id,
        );
        assert_eq!(
            lol_ev,
            vec![
                ("first_blood", "First Blood"),
                ("triple_kill", "Triple Kill"),
                ("objective", "Dragon Kill")
            ]
        );
        assert!(parse_lol_events(
            &json!({ "Events": [{ "EventID": 3, "EventName": "DragonKill" }] }),
            &mut lol_id
        )
        .is_empty());

        let mut wt_id = -1;
        let wt_ev = parse_warthunder_hudmsg(
            &json!({
                "damage": [
                    { "id": 1, "msg": "Player destroyed Enemy" },
                    { "id": 2, "msg": "Player shot down Plane" }
                ]
            }),
            &mut wt_id,
        );
        assert!(wt_ev.contains(&("kill", "Abschuss")));
        assert!(wt_ev.contains(&("multi_kill", "Multi-Kill")));

        assert_eq!(
            parse_minecraft_log_line("[12:00:00] [Server thread/INFO]: Steve has made the advancement [Diamond!]"),
            Some(("advancement", "Advancement"))
        );
        assert_eq!(
            parse_minecraft_log_line("[12:00:00] [Server thread/INFO]: Steve was slain by Creeper"),
            Some(("death", "Tod"))
        );
    }

    #[test]
    fn maps_active_game_names_to_rule_ids() {
        assert_eq!(match_active_game_to_rule_id("Counter-Strike 2"), Some("cs2"));
        assert_eq!(match_active_game_to_rule_id("VALORANT"), Some("valorant"));
        assert_eq!(match_active_game_to_rule_id("Fortnite"), Some("fortnite"));
        assert_eq!(match_active_game_to_rule_id("Call of Duty Warzone"), Some("cod"));
        assert_eq!(match_active_game_to_rule_id("Apex Legends"), Some("apex"));
        assert_eq!(match_active_game_to_rule_id("Farming Simulator 25"), None);
    }
}
