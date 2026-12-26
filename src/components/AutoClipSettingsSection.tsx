import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bell,
  Check,
  Download,
  Eye,
  Mic,
  Sparkles,
  Zap,
} from "lucide-react";
import { installGsiConfig, testAutoClip } from "../services/tauriBridge";
import type { AutoClipConfig, AutoClipGameRule } from "../types/clipmaid";
import { DEFAULT_AUTO_CLIP_CONFIG } from "../utils/format";

function parseClampedInt(
  raw: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

interface AutoClipSettingsSectionProps {
  config?: AutoClipConfig;
  onChange: (next: AutoClipConfig) => void;
}

export function AutoClipSettingsSection({
  config,
  onChange,
}: AutoClipSettingsSectionProps) {
  const cfg = config ?? DEFAULT_AUTO_CLIP_CONFIG;
  const [statusMsg, setStatusMsg] = useState<{
    text: string;
    tone: "ok" | "err";
  } | null>(null);
  const [installingIds, setInstallingIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [defaultCooldownDraft, setDefaultCooldownDraft] = useState(() =>
    String(cfg.default_cooldown_secs),
  );
  const [gameCooldownDrafts, setGameCooldownDrafts] = useState<
    Record<string, string>
  >(() =>
    Object.fromEntries(cfg.games.map((g) => [g.id, String(g.cooldown_secs)])),
  );
  const [voiceHypeDraft, setVoiceHypeDraft] = useState(
    cfg.voice_hype_threshold,
  );
  const voiceDebounceRef = useRef<number | null>(null);
  const cfgRef = useRef(cfg);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    cfgRef.current = cfg;
  }, [cfg]);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    setDefaultCooldownDraft(String(cfg.default_cooldown_secs));
  }, [cfg.default_cooldown_secs]);

  useEffect(() => {
    setGameCooldownDrafts(
      Object.fromEntries(cfg.games.map((g) => [g.id, String(g.cooldown_secs)])),
    );
  }, [cfg.games]);

  useEffect(() => {
    setVoiceHypeDraft(cfg.voice_hype_threshold);
  }, [cfg.voice_hype_threshold]);

  useEffect(() => {
    return () => {
      if (voiceDebounceRef.current !== null) {
        window.clearTimeout(voiceDebounceRef.current);
      }
    };
  }, []);

  const commitVoiceHype = (value: number) => {
    if (voiceDebounceRef.current !== null) {
      window.clearTimeout(voiceDebounceRef.current);
      voiceDebounceRef.current = null;
    }
    const clamped = Math.max(30, Math.min(98, Math.round(value)));
    if (clamped !== cfgRef.current.voice_hype_threshold) {
      onChangeRef.current({
        ...cfgRef.current,
        voice_hype_threshold: clamped,
      });
    }
  };

  const commitDefaultCooldown = () => {
    const next = parseClampedInt(
      defaultCooldownDraft,
      cfg.default_cooldown_secs,
      5,
      120,
    );
    setDefaultCooldownDraft(String(next));
    if (next !== cfg.default_cooldown_secs) {
      onChange({ ...cfg, default_cooldown_secs: next });
    }
  };

  const commitGameCooldown = (rule: AutoClipGameRule) => {
    const raw = gameCooldownDrafts[rule.id] ?? String(rule.cooldown_secs);
    const next = parseClampedInt(raw, rule.cooldown_secs, 5, 120);
    setGameCooldownDrafts((prev) => ({ ...prev, [rule.id]: String(next) }));
    if (next !== rule.cooldown_secs) {
      updateGame(rule.id, (g) => ({ ...g, cooldown_secs: next }));
    }
  };

  const apiGames = cfg.games.filter((g) => !g.is_beta);
  const betaGames = cfg.games.filter((g) => g.is_beta);

  const updateGame = (
    gameId: string,
    updater: (rule: AutoClipGameRule) => AutoClipGameRule,
  ) => {
    onChange({
      ...cfg,
      games: cfg.games.map((g) => (g.id === gameId ? updater(g) : g)),
    });
  };

  const handleInstallGsi = async (gameId: string) => {
    if (installingIds.has(gameId)) return;
    setInstallingIds((prev) => {
      const next = new Set(prev);
      next.add(gameId);
      return next;
    });
    setStatusMsg(null);
    try {
      const path = await installGsiConfig(gameId);
      setStatusMsg({
        text: `GSI-Config installiert: ${path} (Spiel danach neu starten)`,
        tone: "ok",
      });
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : String(err),
        tone: "err",
      });
    } finally {
      setInstallingIds((prev) => {
        const next = new Set(prev);
        next.delete(gameId);
        return next;
      });
    }
  };

  const handleTest = async () => {
    try {
      const msg = await testAutoClip();
      setStatusMsg({ text: msg, tone: "ok" });
    } catch (err) {
      setStatusMsg({
        text: err instanceof Error ? err.message : String(err),
        tone: "err",
      });
    }
  };

  const renderGameCard = (rule: AutoClipGameRule) => {
    const canInstallGsi = rule.id === "cs2" || rule.id === "dota2";
    const integrationLabel =
      rule.integration === "live_api"
        ? "Live-API"
        : rule.integration === "log_file"
          ? "Log-API"
          : "OCR / Vision";

    return (
      <div
        key={rule.id}
        className={`flex flex-col gap-3 rounded-xl border p-4 transition-colors ${
          rule.enabled
            ? "border-accent/50 bg-paper-3"
            : "border-rule/70 bg-paper-3/60"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-ink">{rule.name}</span>
            <span
              className={`rounded-lg px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                rule.is_beta
                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                  : "bg-accent-soft text-accent"
              }`}
            >
              {rule.is_beta ? "BETA · OCR" : integrationLabel}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {canInstallGsi && (
              <button
                type="button"
                disabled={installingIds.has(rule.id)}
                onClick={() => void handleInstallGsi(rule.id)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-rule-2 bg-paper px-2.5 text-[11px] font-medium text-ink transition-colors hover:bg-paper-2 disabled:opacity-50"
              >
                <Download className="h-3 w-3" aria-hidden="true" />
                {installingIds.has(rule.id) ? "Installiere…" : "GSI-Config"}
              </button>
            )}
            <button
              type="button"
              role="switch"
              aria-checked={rule.enabled}
              aria-label={`${rule.name} Auto-Clip`}
              onClick={() =>
                updateGame(rule.id, (g) => ({ ...g, enabled: !g.enabled }))
              }
              className={`relative h-5 w-9 rounded-full transition-colors ${
                rule.enabled ? "bg-accent" : "bg-rule-2"
              }`}
            >
              <span
                className={`absolute top-0.5 h-4 w-4 rounded-full bg-paper transition-transform ${
                  rule.enabled ? "left-[18px]" : "left-0.5"
                }`}
              />
            </button>
          </div>
        </div>

        {/* Event trigger chips */}
        <div className="flex flex-wrap gap-1.5">
          {rule.triggers.map((t) => (
            <button
              key={t.id}
              type="button"
              disabled={!rule.enabled}
              onClick={() =>
                updateGame(rule.id, (g) => ({
                  ...g,
                  triggers: g.triggers.map((x) =>
                    x.id === t.id ? { ...x, enabled: !x.enabled } : x,
                  ),
                }))
              }
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-45 ${
                t.enabled
                  ? "border-accent/60 bg-accent-soft text-accent"
                  : "border-rule bg-paper text-muted hover:text-ink"
              }`}
            >
              {t.enabled && <Check className="h-3 w-3" aria-hidden="true" />}
              {t.label}
            </button>
          ))}
        </div>

        {/* Per-game duration & cooldown */}
        <div className="flex flex-wrap items-center gap-4 border-t border-rule/50 pt-2.5 text-xs text-muted">
          <label className="flex items-center gap-1.5">
            <span>Clip-Länge:</span>
            <select
              value={rule.clip_duration_sec}
              disabled={!rule.enabled}
              onChange={(e) =>
                updateGame(rule.id, (g) => ({
                  ...g,
                  clip_duration_sec: Number(e.target.value),
                }))
              }
              className="h-7 rounded-lg border border-rule-2 bg-paper px-2 text-xs text-ink disabled:opacity-50"
            >
              <option value={15}>15s</option>
              <option value={30}>30s</option>
              <option value={45}>45s</option>
              <option value={60}>60s</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <span>Cooldown:</span>
            <input
              type="number"
              min={5}
              max={120}
              step={1}
              value={gameCooldownDrafts[rule.id] ?? String(rule.cooldown_secs)}
              disabled={!rule.enabled}
              onChange={(e) =>
                setGameCooldownDrafts((prev) => ({
                  ...prev,
                  [rule.id]: e.target.value,
                }))
              }
              onBlur={() => commitGameCooldown(rule)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
              className="h-7 w-16 rounded-lg border border-rule-2 bg-paper px-2 text-xs text-ink tabular-nums disabled:opacity-50"
            />
            <span>s</span>
          </label>
        </div>
      </div>
    );
  };

  return (
    <section className="flex flex-col gap-5 rounded-2xl border border-rule bg-paper-2 p-5 xl:col-span-2">
      {/* Header + Global toggle */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-ink">
              Automatisches Clippen (Auto-Clip)
            </h2>
            <p className="mt-0.5 max-w-2xl text-xs text-muted">
              Optional: Clipmaid erkennt Highlights (z. B. Triple Kill in CS2)
              und clippt automatisch im Hintergrund — mit Overlay-Hinweis und
              Sound.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleTest()}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-rule-2 bg-paper px-3 text-xs font-medium text-ink transition-colors hover:bg-paper-3"
          >
            <Bell className="h-3.5 w-3.5" aria-hidden="true" />
            Testen
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={cfg.enabled}
            aria-label="Auto-Clip global aktivieren"
            onClick={() => onChange({ ...cfg, enabled: !cfg.enabled })}
            className={`relative h-6 w-11 rounded-full transition-colors ${
              cfg.enabled ? "bg-accent" : "bg-rule-2"
            }`}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-paper transition-transform ${
                cfg.enabled ? "left-[22px]" : "left-0.5"
              }`}
            />
          </button>
        </div>
      </div>

      {/* Sub-controls dimmed & disabled when global Auto-Clip is OFF */}
      <fieldset
        disabled={!cfg.enabled}
        aria-disabled={!cfg.enabled}
        className={`flex min-w-0 flex-col gap-5 border-0 p-0 transition-opacity ${
          cfg.enabled ? "" : "opacity-55"
        }`}
      >
        {/* Global timing row */}
        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-rule/70 bg-paper-3 p-3.5 text-xs text-muted">
          <label className="flex items-center gap-2">
            <Zap className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>Nachlaufzeit nach Event:</span>
            <select
              value={cfg.post_event_delay_secs}
              onChange={(e) =>
                onChange({
                  ...cfg,
                  post_event_delay_secs: Number(e.target.value),
                })
              }
              className="h-7 rounded-lg border border-rule-2 bg-paper px-2 text-xs text-ink disabled:opacity-50"
            >
              <option value={0}>0s (sofort)</option>
              <option value={2}>2s</option>
              <option value={3}>3s (empfohlen)</option>
              <option value={5}>5s</option>
              <option value={8}>8s</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span>Standard-Cooldown:</span>
            <input
              type="number"
              min={5}
              max={120}
              step={1}
              value={defaultCooldownDraft}
              onChange={(e) => setDefaultCooldownDraft(e.target.value)}
              onBlur={commitDefaultCooldown}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
              className="h-7 w-16 rounded-lg border border-rule-2 bg-paper px-2 text-xs text-ink tabular-nums disabled:opacity-50"
            />
            <span>s</span>
          </label>
          <span className="tabular-nums">
            Lokaler GSI-Port:{" "}
            <strong className="text-ink">{cfg.gsi_port}</strong>
          </span>
        </div>

        {statusMsg && (
          <div
            className={`rounded-xl border px-3.5 py-2 text-xs ${
              statusMsg.tone === "ok"
                ? "border-accent/40 bg-accent-soft text-accent"
                : "border-amber-500/40 bg-amber-500/10 text-amber-300"
            }`}
          >
            {statusMsg.text}
          </div>
        )}

        {/* Official Live APIs & Logs */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-2">
              Offizielle lokale Live-APIs &amp; Logs (Anti-Cheat-sicher, 0
              FPS-Verlust)
            </h3>
          </div>
          {cfg.games.length === 0 ? (
            <div className="rounded-xl border border-rule/70 bg-paper-3/60 p-4 text-center text-xs text-muted">
              Keine Auto-Clip-Spielregeln konfiguriert.
            </div>
          ) : apiGames.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {apiGames.map(renderGameCard)}
            </div>
          ) : (
            <div className="rounded-xl border border-rule/70 bg-paper-3/60 p-4 text-center text-xs text-muted">
              Keine Live-API-Spiele verfügbar.
            </div>
          )}
        </div>

        {/* Vision OCR (BETA) */}
        <div className="flex flex-col gap-3 border-t border-rule pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <Eye className="h-4 w-4 text-amber-400" aria-hidden="true" />
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-2">
              Bilderkennung / OCR für Spiele ohne Live-API
            </h3>
            <span className="rounded-lg border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
              BETA
            </span>
          </div>

          <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-400"
              aria-hidden="true"
            />
            <p>
              <strong>Beta-Hinweis:</strong> Valorant, Fortnite, Call of Duty,
              Apex Legends, Overwatch 2, Rainbow Six Siege und PUBG bieten keine
              freie lokale Live-API. Clipmaid nutzt dafür lokale
              Windows-Bilderkennung (OCR) des Bildschirm-HUDs. Dies ist{" "}
              <strong>Anti-Cheat-sicher</strong>, kann aber je nach Auflösung,
              Sprache oder Patch ungenau sein und etwas CPU beanspruchen.
            </p>
          </div>

          {betaGames.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {betaGames.map(renderGameCard)}
            </div>
          ) : (
            <div className="rounded-xl border border-rule/70 bg-paper-3/60 p-4 text-center text-xs text-muted">
              Keine OCR-Spiele konfiguriert.
            </div>
          )}
        </div>

        {/* Universal Voice / Audio-Hype (BETA) */}
        <div className="flex flex-col gap-3 border-t border-rule pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mic className="h-4 w-4 text-amber-400" aria-hidden="true" />
              <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-2">
                Universeller Voice- &amp; Audio-Hype-Trigger (alle Spiele)
              </h3>
              <span className="rounded-lg border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
                BETA
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={cfg.voice_hype_enabled}
              aria-label="Voice-Hype Auto-Clip"
              onClick={() =>
                onChange({
                  ...cfg,
                  voice_hype_enabled: !cfg.voice_hype_enabled,
                })
              }
              className={`relative h-5 w-9 rounded-full transition-colors disabled:opacity-50 ${
                cfg.voice_hype_enabled ? "bg-accent" : "bg-rule-2"
              }`}
            >
              <span
                className={`absolute top-0.5 h-4 w-4 rounded-full bg-paper transition-transform ${
                  cfg.voice_hype_enabled ? "left-[18px]" : "left-0.5"
                }`}
              />
            </button>
          </div>
          <p className="text-xs text-muted">
            Clippt automatisch bei lauten Reaktionen (z. B. Jubel/Lachen in
            REPO, Farming Simulator oder Horror-Spielen).
          </p>
          <div className="flex flex-wrap items-center gap-5 rounded-xl border border-rule/70 bg-paper-3 p-3.5 text-xs text-muted">
            <label className="flex items-center gap-2">
              <span>Empfindlichkeit:</span>
              <input
                type="range"
                min={30}
                max={98}
                value={voiceHypeDraft}
                disabled={!cfg.voice_hype_enabled}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setVoiceHypeDraft(next);
                  if (voiceDebounceRef.current !== null) {
                    window.clearTimeout(voiceDebounceRef.current);
                  }
                  voiceDebounceRef.current = window.setTimeout(() => {
                    commitVoiceHype(next);
                  }, 250);
                }}
                onPointerUp={() => commitVoiceHype(voiceHypeDraft)}
                onKeyUp={() => commitVoiceHype(voiceHypeDraft)}
                onBlur={() => commitVoiceHype(voiceHypeDraft)}
                className="accent-accent"
              />
              <span className="w-9 tabular-nums text-ink">
                {voiceHypeDraft}%
              </span>
            </label>
            <label className="flex items-center gap-1.5">
              <span>Clip-Länge:</span>
              <select
                value={cfg.voice_hype_duration_sec}
                disabled={!cfg.voice_hype_enabled}
                onChange={(e) =>
                  onChange({
                    ...cfg,
                    voice_hype_duration_sec: Number(e.target.value),
                  })
                }
                className="h-7 rounded-lg border border-rule-2 bg-paper px-2 text-xs text-ink disabled:opacity-50"
              >
                <option value={15}>15s</option>
                <option value={30}>30s</option>
                <option value={45}>45s</option>
                <option value={60}>60s</option>
              </select>
            </label>
          </div>
        </div>
      </fieldset>
    </section>
  );
}
