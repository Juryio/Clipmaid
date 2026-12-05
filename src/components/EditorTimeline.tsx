import {
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { Minus, Plus } from "lucide-react";
import { formatShortTime, formatTimecode } from "../utils/format";

type DragTarget = "playhead" | "start" | "end" | "range" | null;
export type AudioTrackRole = "game" | "chat" | "mic";

interface TrackRowConfig {
  role: AudioTrackRole;
  label: string;
  volume: number;
  muted: boolean;
  wave: number[];
  barClass: string;
  bgClass: string;
  textClass: string;
  accentClass: string;
  onChangeVolume: (vol: number) => void;
  onCommitVolume: (vol: number) => void;
  onToggleMute: () => void;
}

interface EditorTimelineProps {
  durationSec: number;
  safeDuration: number;
  playhead: number;
  trimStart: number;
  trimEnd: number;
  audioTracks: number;
  audioTrackRoles: string[];
  filmstripUrl?: string;
  soloTrack: AudioTrackRole | null;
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
  onToggleSoloTrack: (role: AudioTrackRole) => void;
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

const MIN_TRIM_SEC = 0.2;

function roundTenth(sec: number): number {
  return Math.round(sec * 10) / 10;
}

export function EditorTimeline({
  safeDuration,
  playhead,
  trimStart,
  trimEnd,
  audioTracks,
  audioTrackRoles,
  filmstripUrl,
  soloTrack,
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
  onToggleSoloTrack,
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
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragTargetRef = useRef<DragTarget>(null);
  const rangeAnchorRef = useRef({
    pointerSec: 0,
    start: trimStart,
    end: trimEnd,
  });
  const latestTrimRef = useRef({ start: trimStart, end: trimEnd });
  latestTrimRef.current = { start: trimStart, end: trimEnd };

  const [zoom, setZoom] = useState(1);
  const [activeDrag, setActiveDrag] = useState<DragTarget>(null);
  const [hoverSec, setHoverSec] = useState<number | null>(null);

  const visibleTracks = useMemo<TrackRowConfig[]>(() => {
    const all: Record<AudioTrackRole, TrackRowConfig> = {
      game: {
        role: "game",
        label: "Audiogerät",
        volume: gameVolume,
        muted: gameMuted,
        wave: track1Wave,
        barClass: "bg-track-game",
        bgClass: "bg-track-game-bg",
        textClass: "text-track-game",
        accentClass: "accent-track-game",
        onChangeVolume: onChangeGameVolume,
        onCommitVolume: onCommitGameVolume,
        onToggleMute: onToggleGameMute,
      },
      chat: {
        role: "chat",
        label: "Chatgerät",
        volume: chatVolume,
        muted: chatMuted,
        wave: track2Wave,
        barClass: "bg-track-chat",
        bgClass: "bg-track-chat-bg",
        textClass: "text-track-chat",
        accentClass: "accent-track-chat",
        onChangeVolume: onChangeChatVolume,
        onCommitVolume: onCommitChatVolume,
        onToggleMute: onToggleChatMute,
      },
      mic: {
        role: "mic",
        label: "Mikrofon",
        volume: micVolume,
        muted: micMuted,
        wave: track3Wave,
        barClass: "bg-track-mic",
        bgClass: "bg-track-mic-bg",
        textClass: "text-track-mic",
        accentClass: "accent-track-mic",
        onChangeVolume: onChangeMicVolume,
        onCommitVolume: onCommitMicVolume,
        onToggleMute: onToggleMicMute,
      },
    };

    if (audioTrackRoles.length > 0) {
      const ordered: TrackRowConfig[] = [];
      for (const role of audioTrackRoles) {
        if (role === "game" || role === "chat" || role === "mic") {
          if (!ordered.some((t) => t.role === role)) {
            ordered.push(all[role]);
          }
        }
      }
      if (ordered.length > 0) return ordered;
    }

    if (audioTracks >= 3) {
      return [all.game, all.chat, all.mic];
    }
    if (audioTracks === 2) {
      return [all.game, all.mic];
    }
    if (audioTracks === 1) {
      return [all.game];
    }

    const fallback: TrackRowConfig[] = [];
    if (track1Wave.length > 0) fallback.push(all.game);
    if (track2Wave.length > 0) fallback.push(all.chat);
    if (track3Wave.length > 0) fallback.push(all.mic);
    return fallback;
  }, [
    audioTrackRoles,
    audioTracks,
    chatMuted,
    chatVolume,
    gameMuted,
    gameVolume,
    micMuted,
    micVolume,
    onChangeChatVolume,
    onChangeGameVolume,
    onChangeMicVolume,
    onCommitChatVolume,
    onCommitGameVolume,
    onCommitMicVolume,
    onToggleChatMute,
    onToggleGameMute,
    onToggleMicMute,
    track1Wave,
    track2Wave,
    track3Wave,
  ]);

  const rulerTicks = useMemo(() => {
    const effectiveSpan = safeDuration / zoom;
    const step =
      effectiveSpan <= 8
        ? 1
        : effectiveSpan <= 20
          ? 2
          : effectiveSpan <= 45
            ? 5
            : effectiveSpan <= 100
              ? 10
              : 15;
    const ticks: number[] = [];
    for (let s = 0; s <= safeDuration; s += step) {
      ticks.push(s);
    }
    const last = ticks[ticks.length - 1];
    if (last === undefined || Math.abs(last - safeDuration) > 0.4) {
      ticks.push(safeDuration);
    }
    return ticks;
  }, [safeDuration, zoom]);

  const secFromPointer = (clientX: number): number => {
    const el = canvasRef.current;
    if (!el) return playhead;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return playhead;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return roundTenth(ratio * safeDuration);
  };

  const applyDragMove = (target: DragTarget, sec: number) => {
    if (target === "start") {
      const maxStart = Math.max(0, roundTenth(latestTrimRef.current.end - MIN_TRIM_SEC));
      const next = Math.max(0, Math.min(sec, maxStart));
      latestTrimRef.current.start = next;
      onChangeTrimStart(next);
      onSeek(next);
    } else if (target === "end") {
      const minEnd = Math.min(safeDuration, roundTenth(latestTrimRef.current.start + MIN_TRIM_SEC));
      const next = Math.min(safeDuration, Math.max(sec, minEnd));
      latestTrimRef.current.end = next;
      onChangeTrimEnd(next);
      onSeek(next);
    } else if (target === "range") {
      const anchor = rangeAnchorRef.current;
      const span = anchor.end - anchor.start;
      const rawStart = anchor.start + (sec - anchor.pointerSec);
      const clampedStart = roundTenth(
        Math.max(0, Math.min(safeDuration - span, rawStart)),
      );
      const clampedEnd = roundTenth(Math.min(safeDuration, clampedStart + span));
      latestTrimRef.current = { start: clampedStart, end: clampedEnd };
      onChangeTrimStart(clampedStart);
      onChangeTrimEnd(clampedEnd);
      onSeek(clampedStart);
    } else if (target === "playhead") {
      onSeek(sec);
    }
  };

  const handleTimelinePointerDown = (
    e: ReactPointerEvent<HTMLDivElement>,
    target: Exclude<DragTarget, null>,
  ) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragTargetRef.current = target;
    setActiveDrag(target);
    const sec = secFromPointer(e.clientX);
    if (target === "range") {
      rangeAnchorRef.current = {
        pointerSec: sec,
        start: trimStart,
        end: trimEnd,
      };
    }
    applyDragMove(target, sec);
  };

  const handleTimelinePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const sec = secFromPointer(e.clientX);
    if (!dragTargetRef.current) {
      setHoverSec(sec);
      return;
    }
    setHoverSec(null);
    applyDragMove(dragTargetRef.current, sec);
  };

  const handleTimelinePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const finished = dragTargetRef.current;
    if (!finished) return;
    dragTargetRef.current = null;
    setActiveDrag(null);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if not captured
    }
    if (finished === "start" || finished === "end" || finished === "range") {
      onCommitTrim(latestTrimRef.current.start, latestTrimRef.current.end);
    }
  };

  const handleTimelineWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.25 : 0.8;
    setZoom((prev) => {
      const next = Math.round(prev * factor * 10) / 10;
      return Math.max(1, Math.min(8, next));
    });
  };

  const stepZoom = (delta: number) => {
    setZoom((prev) => Math.max(1, Math.min(8, Math.round((prev + delta) * 10) / 10)));
  };

  const startPct = (trimStart / safeDuration) * 100;
  const endPct = (trimEnd / safeDuration) * 100;
  const playheadPct = (playhead / safeDuration) * 100;
  const hoverPct = hoverSec !== null ? (hoverSec / safeDuration) * 100 : null;

  return (
    <div className="flex shrink-0 border-t border-rule bg-paper select-none">
      {/* Left Track Headers & Mixers */}
      <div className="flex w-[236px] shrink-0 flex-col border-r border-rule bg-paper-2">
        {/* Timecode & Zoom bar */}
        <div className="flex h-8 items-center justify-between gap-1 border-b border-rule px-2.5 text-xs text-ink-2 tabular-nums">
          <span className="truncate">
            {formatTimecode(playhead)} / {formatTimecode(safeDuration)}
          </span>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              disabled={zoom <= 1}
              onClick={() => stepZoom(-0.5)}
              title="Rauszoomen"
              aria-label="Timeline rauszoomen"
              className="flex h-5 w-5 items-center justify-center rounded-none border border-rule bg-paper text-muted transition-colors hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Minus className="h-3 w-3" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              title="Zoom zurücksetzen (1×)"
              className="flex h-5 items-center justify-center rounded-none border border-rule bg-paper px-1.5 text-[11px] text-ink-2 tabular-nums transition-colors hover:bg-paper-3 hover:text-ink"
            >
              {zoom}×
            </button>
            <button
              type="button"
              disabled={zoom >= 8}
              onClick={() => stepZoom(0.5)}
              title="Reinzoomen"
              aria-label="Timeline reinzoomen"
              className="flex h-5 w-5 items-center justify-center rounded-none border border-rule bg-paper text-muted transition-colors hover:bg-paper-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Video Clip Header */}
        <div className="flex h-14 items-center justify-between border-b border-rule px-3 text-xs">
          <span className="font-medium text-ink">Videospur</span>
          <span className="text-muted tabular-nums">
            {formatTimecode(trimEnd - trimStart)}
          </span>
        </div>

        {/* Active Audio Track Mixers */}
        {visibleTracks.length > 0 ? (
          visibleTracks.map((track, idx) => {
            const isLast = idx === visibleTracks.length - 1;
            const isSolo = soloTrack === track.role;
            const dimmedBySolo = soloTrack !== null && !isSolo;
            const isEffectivelyMuted = track.muted || dimmedBySolo;

            return (
              <div
                key={track.role}
                className={`relative flex h-11 flex-col justify-center pr-2.5 pl-3.5 ${
                  !isLast ? "border-b border-rule" : ""
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`absolute top-0 bottom-0 left-0 w-[3px] ${track.barClass}`}
                />
                <div className="flex items-center justify-between gap-1 text-xs leading-tight">
                  <span className={`truncate font-medium ${track.textClass}`}>
                    {track.label}
                  </span>
                  <div className="flex items-center gap-1">
                    <span className="mr-1 text-[11px] text-muted tabular-nums">
                      {track.muted ? "Stumm" : `${track.volume}%`}
                    </span>
                    <button
                      type="button"
                      onClick={track.onToggleMute}
                      title={
                        track.muted
                          ? `${track.label} aktivieren`
                          : `${track.label} stummschalten`
                      }
                      aria-label={`${track.label} Mute`}
                      aria-pressed={track.muted}
                      className={`flex h-5 w-5 items-center justify-center rounded-none border text-[11px] font-medium transition-colors ${
                        track.muted
                          ? "border-error bg-error-soft text-error"
                          : "border-rule bg-paper text-muted hover:bg-paper-3 hover:text-ink"
                      }`}
                    >
                      M
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleSoloTrack(track.role)}
                      title={
                        isSolo
                          ? `Solo für ${track.label} beenden`
                          : `Nur ${track.label} abhören (Solo)`
                      }
                      aria-label={`${track.label} Solo`}
                      aria-pressed={isSolo}
                      className={`flex h-5 w-5 items-center justify-center rounded-none border text-[11px] font-medium transition-colors ${
                        isSolo
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-rule bg-paper text-muted hover:bg-paper-3 hover:text-ink"
                      }`}
                    >
                      S
                    </button>
                  </div>
                </div>

                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={200}
                    aria-label={`Lautstärke ${track.label}`}
                    disabled={track.muted}
                    value={track.muted ? 0 : track.volume}
                    onChange={(e) => track.onChangeVolume(Number(e.target.value))}
                    onPointerUp={() => track.onCommitVolume(track.volume)}
                    onKeyUp={() => track.onCommitVolume(track.volume)}
                    className={`h-1 flex-1 ${track.accentClass} ${
                      isEffectivelyMuted ? "opacity-45" : ""
                    } disabled:cursor-not-allowed disabled:opacity-50`}
                  />
                </div>
              </div>
            );
          })
        ) : (
          <div className="flex h-9 items-center px-3 text-xs text-muted">
            Kein Audio
          </div>
        )}
      </div>

      {/* Right Scrollable & Interactive Timeline Canvas */}
      <div
        ref={scrollContainerRef}
        onWheel={handleTimelineWheel}
        className="min-w-0 flex-1 overflow-x-auto bg-paper"
      >
        <div
          ref={canvasRef}
          onPointerDown={(e) => handleTimelinePointerDown(e, "playhead")}
          onPointerMove={handleTimelinePointerMove}
          onPointerUp={handleTimelinePointerUp}
          onPointerLeave={() => {
            if (!dragTargetRef.current) setHoverSec(null);
          }}
          style={{ width: `${zoom * 100}%` }}
          className="relative cursor-pointer overflow-hidden bg-paper"
        >
          {/* Ruler */}
          <div className="relative h-8 border-b border-rule bg-paper-2">
            {rulerTicks.map((tick) => {
              const leftPct = (tick / safeDuration) * 100;
              return (
                <div
                  key={tick}
                  style={{ left: `${leftPct}%` }}
                  className="pointer-events-none absolute top-0 flex h-full -translate-x-1/2 flex-col items-center justify-end pb-1"
                >
                  <span className="text-[11px] text-muted tabular-nums">
                    {formatShortTime(tick)}
                  </span>
                  <span className="mt-0.5 h-1.5 w-[1px] bg-rule-2" />
                </div>
              );
            })}

            {hoverSec !== null && hoverPct !== null && (
              <div
                style={{ left: `${hoverPct}%` }}
                className="pointer-events-none absolute top-1 z-20 -translate-x-1/2 border border-rule-2 bg-paper-3 px-1.5 py-0.5 text-[11px] text-ink tabular-nums"
              >
                {formatTimecode(hoverSec)}
              </div>
            )}
          </div>

          {/* Lane 0: Video Filmstrip & Trim Selection */}
          <div className="relative h-14 overflow-hidden border-b border-rule bg-frame">
            {filmstripUrl ? (
              <img
                src={filmstripUrl}
                alt=""
                draggable={false}
                className="pointer-events-none h-full w-full object-cover opacity-75 select-none"
              />
            ) : (
              <div
                aria-hidden="true"
                className="grid h-full w-full grid-cols-10 divide-x divide-rule bg-paper"
              >
                {Array.from({ length: 10 }).map((_, i) => (
                  <div key={i} className="h-full bg-paper-2 opacity-50" />
                ))}
              </div>
            )}

            {/* Selected Trim Window + Draggable Range Slider */}
            <div
              style={{
                left: `${startPct}%`,
                width: `${Math.max(0.5, endPct - startPct)}%`,
              }}
              className="pointer-events-none absolute inset-y-0 border-y-2 border-accent bg-accent-soft opacity-35"
            />
            <div
              onPointerDown={(e) => handleTimelinePointerDown(e, "range")}
              onPointerMove={handleTimelinePointerMove}
              onPointerUp={handleTimelinePointerUp}
              style={{
                left: `${startPct}%`,
                width: `${Math.max(0.5, endPct - startPct)}%`,
              }}
              title="Auswahlbereich verschieben"
              className={`absolute top-0 z-10 h-3.5 border-t-2 border-accent bg-accent-soft ${
                activeDrag === "range" ? "cursor-grabbing" : "cursor-grab"
              }`}
            />
          </div>

          {/* Active Audio Waveform Lanes */}
          {visibleTracks.length > 0 ? (
            visibleTracks.map((track, idx) => {
              const isLast = idx === visibleTracks.length - 1;
              const isEffectivelyMuted =
                track.muted || (soloTrack !== null && soloTrack !== track.role);
              return (
                <div
                  key={track.role}
                  className={`relative flex h-11 items-center gap-[2px] px-1 transition-opacity ${
                    track.bgClass
                  } ${!isLast ? "border-b border-rule" : ""} ${
                    isEffectivelyMuted ? "opacity-35" : ""
                  }`}
                >
                  {track.wave.length > 0 ? (
                    track.wave.map((peak, barIdx) => (
                      <span
                        key={barIdx}
                        className={`flex-1 rounded-none ${track.barClass} opacity-85`}
                        style={{ height: `${Math.max(10, peak * 0.78)}%` }}
                      />
                    ))
                  ) : (
                    <div
                      className={`h-[2px] w-full rounded-none ${track.barClass} opacity-35`}
                    />
                  )}
                </div>
              );
            })
          ) : (
            <div className="flex h-9 items-center px-3 text-xs text-muted">
              Keine Audiospur aufgenommen
            </div>
          )}

          {/* Dimmed Excluded Left & Right Trim Zones */}
          <div
            style={{ width: `${startPct}%` }}
            className="pointer-events-none absolute top-8 bottom-0 left-0 bg-scrim"
          />
          <div
            style={{ left: `${endPct}%`, right: 0 }}
            className="pointer-events-none absolute top-8 bottom-0 bg-scrim"
          />

          {/* Hover Vertical Hairline */}
          {hoverPct !== null && (
            <div
              aria-hidden="true"
              style={{ left: `${hoverPct}%` }}
              className="pointer-events-none absolute top-8 bottom-0 z-10 w-[1px] bg-rule-2"
            />
          )}

          {/* Draggable Trim Start Handle (In) */}
          <div
            onPointerDown={(e) => handleTimelinePointerDown(e, "start")}
            onPointerMove={handleTimelinePointerMove}
            onPointerUp={handleTimelinePointerUp}
            style={{ left: `${startPct}%` }}
            title="Start-Schnittpunkt verschieben"
            className="absolute top-8 bottom-0 z-20 w-3 -translate-x-1/2 cursor-ew-resize bg-accent transition-colors hover:bg-ink-2"
          >
            <div
              aria-hidden="true"
              className="mx-auto mt-2.5 h-7 w-0.5 rounded-none bg-accent-ink"
            />
            {activeDrag === "start" && (
              <span className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 border border-accent bg-paper-3 px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-ink tabular-nums">
                {formatTimecode(trimStart)}
              </span>
            )}
          </div>

          {/* Draggable Trim End Handle (Out) */}
          <div
            onPointerDown={(e) => handleTimelinePointerDown(e, "end")}
            onPointerMove={handleTimelinePointerMove}
            onPointerUp={handleTimelinePointerUp}
            style={{ left: `${endPct}%` }}
            title="End-Schnittpunkt verschieben"
            className="absolute top-8 bottom-0 z-20 w-3 -translate-x-1/2 cursor-ew-resize bg-accent transition-colors hover:bg-ink-2"
          >
            <div
              aria-hidden="true"
              className="mx-auto mt-2.5 h-7 w-0.5 rounded-none bg-accent-ink"
            />
            {activeDrag === "end" && (
              <span className="pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 border border-accent bg-paper-3 px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap text-ink tabular-nums">
                {formatTimecode(trimEnd)}
              </span>
            )}
          </div>

          {/* Synchronized Playhead Needle */}
          <div
            aria-hidden="true"
            style={{ left: `${playheadPct}%` }}
            className="pointer-events-none absolute top-6 bottom-0 z-30 w-[2px] -translate-x-1/2 bg-ink"
          >
            <div className="mx-auto -mt-0.5 h-2.5 w-2.5 rotate-45 bg-ink" />
          </div>
        </div>
      </div>
    </div>
  );
}
