import { type PointerEvent as ReactPointerEvent, useMemo, useRef } from "react";
import { Mic, Volume2, VolumeX } from "lucide-react";
import { formatShortTime } from "../utils/format";

type DragTarget = "playhead" | "start" | "end" | null;

interface EditorTimelineProps {
  durationSec: number;
  safeDuration: number;
  playhead: number;
  trimStart: number;
  trimEnd: number;
  gameVolume: number;
  gameMuted: boolean;
  chatVolume: number;
  chatMuted: boolean;
  micVolume: number;
  micMuted: boolean;
  track1Wave: number[];
  track2Wave: number[];
  track3Wave: number[];
  onSeek: (sec: number) => void;
  onChangeTrimStart: (sec: number) => void;
  onChangeTrimEnd: (sec: number) => void;
  onCommitTrim: (startSec: number, endSec: number) => void;
  onChangeGameVolume: (vol: number) => void;
  onCommitGameVolume: (vol: number) => void;
  onToggleGameMute: () => void;
  onChangeChatVolume: (vol: number) => void;
  onCommitChatVolume: (vol: number) => void;
  onToggleChatMute: () => void;
  onChangeMicVolume: (vol: number) => void;
  onCommitMicVolume: (vol: number) => void;
  onToggleMicMute: () => void;
}

export function EditorTimeline({
  durationSec,
  safeDuration,
  playhead,
  trimStart,
  trimEnd,
  gameVolume,
  gameMuted,
  chatVolume,
  chatMuted,
  micVolume,
  micMuted,
  track1Wave,
  track2Wave,
  track3Wave,
  onSeek,
  onChangeTrimStart,
  onChangeTrimEnd,
  onCommitTrim,
  onChangeGameVolume,
  onCommitGameVolume,
  onToggleGameMute,
  onChangeChatVolume,
  onCommitChatVolume,
  onToggleChatMute,
  onChangeMicVolume,
  onCommitMicVolume,
  onToggleMicMute,
}: EditorTimelineProps) {
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const dragTargetRef = useRef<DragTarget>(null);

  const rulerTicks = useMemo(() => {
    const step = safeDuration <= 30 ? 5 : safeDuration <= 90 ? 10 : 15;
    const ticks: number[] = [];
    for (let s = 0; s <= safeDuration; s += step) {
      ticks.push(s);
    }
    if (ticks[ticks.length - 1] !== safeDuration) {
      ticks.push(safeDuration);
    }
    return ticks;
  }, [safeDuration]);

  const secFromPointer = (clientX: number): number => {
    const el = timelineRef.current;
    if (!el) return playhead;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(ratio * safeDuration);
  };

  const handleTimelinePointerDown = (
    e: ReactPointerEvent<HTMLDivElement>,
    target: DragTarget,
  ) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragTargetRef.current = target;
    const sec = secFromPointer(e.clientX);
    if (target === "start") {
      const next = Math.min(sec, Math.max(0, trimEnd - 1));
      onChangeTrimStart(next);
      onSeek(next);
    } else if (target === "end") {
      const next = Math.max(sec, Math.min(safeDuration, trimStart + 1));
      onChangeTrimEnd(next);
    } else if (target === "playhead") {
      onSeek(sec);
    }
  };

  const handleTimelinePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = dragTargetRef.current;
    if (!target) return;
    const sec = secFromPointer(e.clientX);
    if (target === "start") {
      const next = Math.min(sec, Math.max(0, trimEnd - 1));
      onChangeTrimStart(next);
      onSeek(next);
    } else if (target === "end") {
      const next = Math.max(sec, Math.min(safeDuration, trimStart + 1));
      onChangeTrimEnd(next);
    } else if (target === "playhead") {
      onSeek(sec);
    }
  };

  const handleTimelinePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragTargetRef.current) return;
    dragTargetRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if not captured
    }
    onCommitTrim(trimStart, trimEnd);
  };

  const startPct = (trimStart / safeDuration) * 100;
  const endPct = (trimEnd / safeDuration) * 100;
  const playheadPct = (playhead / safeDuration) * 100;

  return (
    <div className="flex shrink-0 border-t border-white/[0.06] bg-[#0e1017] select-none">
      {/* Left Track Headers & Sliders */}
      <div className="flex w-[210px] shrink-0 flex-col border-r border-white/[0.06] bg-[#10121a]">
        <div className="flex h-7 items-center justify-between border-b border-white/[0.06] px-3 font-mono text-[11px] text-zinc-300">
          <span>
            {formatShortTime(playhead)} / {formatShortTime(durationSec)}
          </span>
        </div>

        <div className="flex h-10 items-center border-b border-white/[0.05] px-3 text-xs font-medium text-zinc-200">
          Clip-Spur
        </div>

        {/* Track 1: Audiogerät (Emerald) */}
        <div className="flex h-11 flex-col justify-center border-b border-white/[0.05] px-3">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-emerald-400">Audiogerät</span>
            <span className="font-mono text-[10px] text-zinc-400">
              {gameMuted ? "Stumm" : `${gameVolume}%`}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleGameMute}
              className="text-zinc-400 hover:text-white"
            >
              {gameMuted ? (
                <VolumeX className="h-3 w-3 text-rose-400" />
              ) : (
                <Volume2 className="h-3 w-3 text-emerald-400" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={200}
              disabled={gameMuted}
              value={gameMuted ? 0 : gameVolume}
              onChange={(e) => onChangeGameVolume(Number(e.target.value))}
              onMouseUp={() => onCommitGameVolume(gameVolume)}
              className="h-1 flex-1 accent-emerald-400 disabled:opacity-40"
            />
          </div>
        </div>

        {/* Track 2: Chatgerät (Sky Blue) */}
        <div className="flex h-11 flex-col justify-center border-b border-white/[0.05] px-3">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-sky-400">Chatgerät</span>
            <span className="font-mono text-[10px] text-zinc-400">
              {chatMuted ? "Stumm" : `${chatVolume}%`}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleChatMute}
              className="text-zinc-400 hover:text-white"
            >
              {chatMuted ? (
                <VolumeX className="h-3 w-3 text-rose-400" />
              ) : (
                <Volume2 className="h-3 w-3 text-sky-400" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={200}
              disabled={chatMuted}
              value={chatMuted ? 0 : chatVolume}
              onChange={(e) => onChangeChatVolume(Number(e.target.value))}
              onMouseUp={() => onCommitChatVolume(chatVolume)}
              className="h-1 flex-1 accent-sky-400 disabled:opacity-40"
            />
          </div>
        </div>

        {/* Track 3: Mikrofon (Amber) */}
        <div className="flex h-11 flex-col justify-center px-3">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-amber-400">Mikrofon</span>
            <span className="font-mono text-[10px] text-zinc-400">
              {micMuted ? "Stumm" : `${micVolume}%`}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleMicMute}
              className="text-zinc-400 hover:text-white"
            >
              {micMuted ? (
                <VolumeX className="h-3 w-3 text-rose-400" />
              ) : (
                <Mic className="h-3 w-3 text-amber-400" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={200}
              disabled={micMuted}
              value={micMuted ? 0 : micVolume}
              onChange={(e) => onChangeMicVolume(Number(e.target.value))}
              onMouseUp={() => onCommitMicVolume(micVolume)}
              className="h-1 flex-1 accent-amber-400 disabled:opacity-40"
            />
          </div>
        </div>
      </div>

      {/* Right Interactive Timeline Canvas */}
      <div
        ref={timelineRef}
        onPointerDown={(e) => handleTimelinePointerDown(e, "playhead")}
        onPointerMove={handleTimelinePointerMove}
        onPointerUp={handleTimelinePointerUp}
        className="relative flex-1 cursor-pointer overflow-hidden bg-[#0b0d13]"
      >
        {/* Ruler */}
        <div className="relative h-7 border-b border-white/[0.06] bg-[#10121a]">
          {rulerTicks.map((tick) => {
            const leftPct = (tick / safeDuration) * 100;
            return (
              <div
                key={tick}
                style={{ left: `${leftPct}%` }}
                className="absolute top-0 flex h-full -translate-x-1/2 flex-col items-center justify-end pb-1"
              >
                <span className="font-mono text-[10px] text-zinc-500">
                  {formatShortTime(tick)}
                </span>
                <span className="mt-0.5 h-1.5 w-[1px] bg-zinc-600" />
              </div>
            );
          })}
        </div>

        {/* Lane 0: Video Trim Track */}
        <div className="relative h-10 border-b border-white/[0.05] bg-[#131621]/60">
          <div
            style={{
              left: `${startPct}%`,
              width: `${Math.max(1, endPct - startPct)}%`,
            }}
            className="absolute inset-y-1 rounded border-y-2 border-emerald-400/80 bg-emerald-500/10"
          />
        </div>

        {/* Lane 1: Audiogerät (Emerald) */}
        <div
          className={`relative flex h-11 items-center gap-[2px] border-b border-white/[0.05] px-1 transition ${
            gameMuted ? "opacity-30" : "bg-emerald-950/25"
          }`}
        >
          {track1Wave.length > 0 ? (
            track1Wave.map((peak, idx) => (
              <span
                key={idx}
                className="flex-1 rounded-full bg-emerald-400/80"
                style={{ height: `${Math.max(10, peak * 0.78)}%` }}
              />
            ))
          ) : (
            <div className="h-[2px] w-full rounded bg-emerald-500/40" />
          )}
        </div>

        {/* Lane 2: Chatgerät (Sky Blue) */}
        <div
          className={`relative flex h-11 items-center gap-[2px] border-b border-white/[0.05] px-1 transition ${
            chatMuted || track2Wave.length === 0
              ? "bg-sky-950/15 opacity-45"
              : "bg-sky-950/25"
          }`}
        >
          {track2Wave.length > 0 ? (
            track2Wave.map((peak, idx) => (
              <span
                key={idx}
                className="flex-1 rounded-full bg-sky-400/85"
                style={{ height: `${Math.max(10, peak * 0.78)}%` }}
              />
            ))
          ) : (
            <div className="flex w-full items-center justify-center">
              <span className="h-[2px] w-full rounded bg-sky-500/35" />
            </div>
          )}
        </div>

        {/* Lane 3: Mikrofon (Amber) */}
        <div
          className={`relative flex h-11 items-center gap-[2px] px-1 transition ${
            micMuted || track3Wave.length === 0
              ? "bg-amber-950/15 opacity-45"
              : "bg-amber-950/25"
          }`}
        >
          {track3Wave.length > 0 ? (
            track3Wave.map((peak, idx) => (
              <span
                key={idx}
                className="flex-1 rounded-full bg-amber-400/85"
                style={{ height: `${Math.max(10, peak * 0.78)}%` }}
              />
            ))
          ) : (
            <div className="h-[2px] w-full rounded bg-amber-500/35" />
          )}
        </div>

        {/* Dimmed Excluded Left & Right Trim Zones */}
        <div
          style={{ width: `${startPct}%` }}
          className="pointer-events-none absolute top-7 bottom-0 left-0 bg-black/55"
        />
        <div
          style={{ left: `${endPct}%`, right: 0 }}
          className="pointer-events-none absolute top-7 bottom-0 bg-black/55"
        />

        {/* Draggable Trim Start Bracket */}
        <div
          onPointerDown={(e) => handleTimelinePointerDown(e, "start")}
          style={{ left: `${startPct}%` }}
          title="Start-Schnittpunkt verschieben"
          className="absolute top-7 bottom-0 z-10 w-2.5 -translate-x-1/2 cursor-ew-resize bg-emerald-400/90 hover:bg-emerald-300"
        >
          <div className="mx-auto mt-2 h-6 w-0.5 rounded bg-zinc-950/70" />
        </div>

        {/* Draggable Trim End Bracket */}
        <div
          onPointerDown={(e) => handleTimelinePointerDown(e, "end")}
          style={{ left: `${endPct}%` }}
          title="End-Schnittpunkt verschieben"
          className="absolute top-7 bottom-0 z-10 w-2.5 -translate-x-1/2 cursor-ew-resize bg-emerald-400/90 hover:bg-emerald-300"
        >
          <div className="mx-auto mt-2 h-6 w-0.5 rounded bg-zinc-950/70" />
        </div>

        {/* Synchronized White Playhead Needle across all 4 lanes */}
        <div
          style={{ left: `${playheadPct}%` }}
          className="pointer-events-none absolute top-5 bottom-0 z-20 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_8px_rgba(255,255,255,0.65)]"
        >
          <div className="mx-auto -mt-0.5 h-2.5 w-2.5 rotate-45 bg-white" />
        </div>
      </div>
    </div>
  );
}
