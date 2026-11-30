import { Clapperboard, Clock, Play, Radio } from "lucide-react";
import { formatSessionClock } from "../utils/format";
import type { CaptureStatus, ClipmaidSettings } from "../types/clipmaid";

interface LiveSessionHeroProps {
  isRecording: boolean;
  captureStatus: CaptureStatus | null;
  activeGameTitle: string | null;
  sessionSeconds: number;
  sessionClipsCount: number;
  lastClipLabel: string | null;
  settings: ClipmaidSettings;
  isSavingClip: boolean;
  onToggleRecording: () => void;
  onSaveReplayClip: () => void;
}

export function LiveSessionHero({
  isRecording,
  captureStatus,
  activeGameTitle,
  sessionSeconds,
  sessionClipsCount,
  lastClipLabel,
  settings,
  isSavingClip,
  onToggleRecording,
  onSaveReplayClip,
}: LiveSessionHeroProps) {
  const activeEncoder = captureStatus?.active_encoder || settings.encoder;
  const bufferSegments = captureStatus?.buffer_segments ?? 0;

  return (
    <section className="relative flex flex-col justify-between overflow-hidden rounded-2xl border border-white/[0.07] bg-[#11131b] p-5 shadow-lg">
      {/* Subtle ambient glow */}
      <div className="pointer-events-none absolute -top-20 -left-16 h-48 w-64 rounded-full bg-violet-600/12 blur-3xl" />
      <div className="pointer-events-none absolute -right-16 -bottom-24 h-44 w-56 rounded-full bg-emerald-500/6 blur-3xl" />

      {/* Top badges row */}
      <div className="relative flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-bold tracking-wide ${
              isRecording
                ? "bg-violet-600 text-white shadow-[0_0_16px_rgba(124,58,237,0.4)]"
                : "border border-white/[0.08] bg-[#181b25] text-zinc-400"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isRecording ? "bg-white" : "bg-zinc-500"
              }`}
            />
            {isRecording ? "LIVE SESSION" : "BEREIT"}
          </span>

          <span className="inline-flex items-center gap-2 rounded-md border border-white/[0.08] bg-[#181b25] px-2.5 py-1 text-xs font-medium text-zinc-300">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                activeGameTitle ? "bg-emerald-400" : "bg-zinc-600"
              }`}
            />
            {activeGameTitle ?? "Warte auf Spiel-Erkennung"}
          </span>
        </div>

        <div className="inline-flex items-center gap-2 rounded-md border border-white/[0.07] bg-[#171a23] px-2.5 py-1 font-mono text-xs font-semibold tabular-nums text-zinc-200">
          <span
            className={`h-2 w-2 rounded-full ${
              isRecording ? "bg-rose-500 animate-rec-dot" : "bg-zinc-600"
            }`}
          />
          <span className={isRecording ? "text-rose-400" : "text-zinc-500"}>
            {isRecording ? "REC" : "IDLE"}
          </span>
          <span>{formatSessionClock(sessionSeconds)}</span>
        </div>
      </div>

      {/* Main title + session pills */}
      <div className="relative my-5">
        <h1 className="text-2xl font-bold tracking-tight text-white sm:text-[26px]">
          {activeGameTitle ??
            (isRecording ? "Desktop-Aufnahme aktiv" : "Keine aktive Session")}
        </h1>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/25 bg-violet-500/12 px-3 py-1.5 text-xs font-medium text-violet-200">
            <Play className="h-3 w-3 text-violet-400" />
            {sessionClipsCount} Clips erfasst
          </span>

          <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#181b24] px-3 py-1.5 text-xs text-zinc-300">
            <Clock className="h-3 w-3 text-zinc-400" />
            {lastClipLabel ? `Letzter Clip ${lastClipLabel}` : "Noch kein Clip"}
          </span>

          <button
            type="button"
            onClick={onToggleRecording}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              isRecording
                ? "border-rose-500/35 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                : "border-violet-500/35 bg-violet-600/20 text-violet-200 hover:bg-violet-600/35 hover:text-white"
            }`}
          >
            <Radio className="h-3 w-3" />
            {isRecording ? "Aufnahme stoppen" : "Replay-Buffer starten"}
          </button>

          {isRecording && (
            <button
              type="button"
              disabled={isSavingClip}
              onClick={onSaveReplayClip}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white shadow-[0_0_14px_rgba(124,58,237,0.4)] transition hover:bg-violet-500 disabled:opacity-50"
            >
              <Clapperboard className="h-3 w-3" />
              {isSavingClip ? "Speichert..." : "Jetzt clippen"}
            </button>
          )}
        </div>
      </div>

      {/* Bottom right hardware configuration */}
      <div className="relative flex items-center justify-end">
        <div className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-white/[0.06] bg-[#161922]/90 px-3 py-1.5 font-mono text-[11px] text-zinc-300">
          <span>
            {settings.resolution} @ {settings.fps} FPS
          </span>
          <span className="text-zinc-600">·</span>
          <span>{activeEncoder}</span>
          <span className="text-zinc-600">|</span>
          <span className="text-zinc-400">
            {isRecording
              ? `Buffer: ${bufferSegments * 2}s / ${settings.replay_buffer_seconds}s`
              : `Buffer: ${settings.replay_buffer_seconds}s`}
          </span>
        </div>
      </div>
    </section>
  );
}
