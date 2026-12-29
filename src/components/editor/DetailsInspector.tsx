import { useEffect, useMemo, useRef, useState } from "react";
import {
  Group,
  Lock,
  Scissors,
  Sliders,
  Trash2,
  Ungroup,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  applyTransitionToAll,
  type ClipPropertiesPatch,
  deleteClips,
  deleteTransition,
  extractAudio,
  groupClips,
  setTransition,
  toggleReverse,
  ungroupClips,
  updateCanvasSettings,
  updateClipProperties,
  updateTransitionDuration,
} from "../../editor/commands";
import { formatSmpteTimecode } from "../../editor/math";
import type {
  AudioClip,
  CanvasSettings,
  Clip,
  ProjectState,
  StudioAspectRatio,
  StudioTransitionType,
  TimelineViewportState,
  VideoClip,
} from "../../editor/types";
import type { ClipItem } from "../../types/clipmaid";
import { AdjustTab } from "./inspector/AdjustTab";
import { AudioTab } from "./inspector/AudioTab";
import { ProjectTab } from "./inspector/ProjectTab";
import { SpeedTab } from "./inspector/SpeedTab";
import { TextTab } from "./inspector/TextTab";
import { TransitionTab } from "./inspector/TransitionTab";
import { VideoTab } from "./inspector/VideoTab";

type InspectorTabId = "video" | "audio" | "speed" | "adjust" | "text" | "transform";

const TAB_LABELS: Record<InspectorTabId, string> = {
  video: "Video",
  audio: "Audio",
  speed: "Tempo",
  adjust: "Anpassen",
  text: "Text",
  transform: "Transform",
};

const CLIP_KIND_LABELS: Record<Clip["kind"], string> = {
  video: "Video",
  audio: "Audio",
  image: "Bild",
  freeze: "Standbild",
  text: "Text",
  adjustment: "Anpassung",
};

function getAvailableTabsForClip(clip: Clip): InspectorTabId[] {
  switch (clip.kind) {
    case "video":
      return ["video", "audio", "speed", "adjust"];
    case "image":
    case "freeze":
      return ["video", "adjust"];
    case "audio":
      return ["audio", "speed"];
    case "text":
      return ["text", "transform"];
    case "adjustment":
      return ["adjust"];
  }
}

export interface DetailsInspectorProps {
  project: ProjectState;
  viewport: TimelineViewportState;
  sourceClip?: ClipItem | null;
  reversingClipIds?: ReadonlySet<string>;
  isReversingProxy?: boolean;
  isInteractiveCrop?: boolean;
  onToggleInteractiveCrop?: () => void;
  onBeginTransaction: (label: string) => void;
  onPreviewProject: (nextProject: ProjectState) => void;
  onCommitTransaction: (finalProject?: ProjectState) => void;
  onCancelTransaction?: () => void;
  onCommitDiscrete?: (label: string, nextProject: ProjectState) => void;
  onSelectClip?: (clipId: string) => void;
  onClearSelection?: () => void;
  onSeekToTime?: (timelineSec: number) => void;
  onExtractAudio?: (clipId: string) => void;
  onToggleReverse?: (clipId: string) => void;
  onSaveClipDetails?: (patch: { title?: string; description?: string }) => void;
}

export function DetailsInspector({
  project,
  viewport,
  sourceClip,
  reversingClipIds,
  isReversingProxy = false,
  isInteractiveCrop = false,
  onToggleInteractiveCrop,
  onBeginTransaction,
  onPreviewProject,
  onCommitTransaction,
  onCancelTransaction,
  onCommitDiscrete,
  onSelectClip,
  onClearSelection,
  onSeekToTime,
  onExtractAudio,
  onToggleReverse,
  onSaveClipDetails,
}: DetailsInspectorProps) {
  const draftProjectRef = useRef<ProjectState>(project);
  useEffect(() => {
    draftProjectRef.current = project;
  }, [project]);

  const selectedTransition = viewport.selectedTransitionId
    ? project.transitions[viewport.selectedTransitionId]
    : undefined;

  const selectedClips = useMemo(
    () =>
      viewport.selectedClipIds
        .map((id) => project.clips[id])
        .filter((c): c is Clip => Boolean(c)),
    [project.clips, viewport.selectedClipIds],
  );

  const singleClip =
    !selectedTransition && selectedClips.length === 1
      ? selectedClips[0]
      : undefined;

  const availableTabs = useMemo(
    () => (singleClip ? getAvailableTabsForClip(singleClip) : []),
    [singleClip],
  );

  const [activeTab, setActiveTab] = useState<InspectorTabId>("video");

  const effectiveTab: InspectorTabId =
    availableTabs.length > 0 && !availableTabs.includes(activeTab)
      ? availableTabs[0]
      : activeTab;

  const previewUpdate = (updater: (curr: ProjectState) => ProjectState) => {
    const next = updater(draftProjectRef.current);
    draftProjectRef.current = next;
    onPreviewProject(next);
  };

  const commitTx = () => {
    onCommitTransaction(draftProjectRef.current);
  };

  const commitDiscreteProject = (label: string, nextProject: ProjectState) => {
    draftProjectRef.current = nextProject;
    if (onCommitDiscrete) {
      onCommitDiscrete(label, nextProject);
    } else {
      onBeginTransaction(label);
      onPreviewProject(nextProject);
      onCommitTransaction(nextProject);
    }
  };

  const patchSingleClipPreview = (clipId: string, patch: ClipPropertiesPatch) => {
    previewUpdate((curr) =>
      updateClipProperties(curr, clipId, patch, {
        magnet: viewport.magnetEnabled,
        linkage: viewport.linkageEnabled,
      }),
    );
  };

  const patchSingleClipDiscrete = (
    clipId: string,
    label: string,
    patch: ClipPropertiesPatch,
  ) => {
    const next = updateClipProperties(draftProjectRef.current, clipId, patch, {
      magnet: viewport.magnetEnabled,
      linkage: viewport.linkageEnabled,
    });
    commitDiscreteProject(label, next);
  };

  let contextLabel = "Projekt";
  if (selectedTransition) {
    contextLabel = "Übergang";
  } else if (selectedClips.length > 1) {
    contextLabel = `${selectedClips.length} Clips`;
  } else if (singleClip) {
    contextLabel = CLIP_KIND_LABELS[singleClip.kind];
  }

  const singleTrackLocked = singleClip
    ? Boolean(project.tracks[singleClip.trackId]?.locked)
    : false;
  const transitionTrackLocked = selectedTransition
    ? Boolean(project.tracks[selectedTransition.trackId]?.locked)
    : false;

  const mainTrack =
    project.tracks["V1"] ??
    Object.values(project.tracks).find((t) => t.role === "main");

  const unlockedSelectedClips = useMemo(
    () => selectedClips.filter((c) => !project.tracks[c.trackId]?.locked),
    [selectedClips, project.tracks],
  );
  const allSelectedLocked =
    selectedClips.length > 1 && unlockedSelectedClips.length === 0;

  const handleBatchMuteToggle = () => {
    const audioTargets = unlockedSelectedClips.filter(
      (c): c is VideoClip | AudioClip =>
        c.kind === "video" || c.kind === "audio",
    );
    if (audioTargets.length === 0) return;

    const shouldMute = audioTargets.some((c) => !c.audio.muted);
    let next = draftProjectRef.current;
    for (const target of audioTargets) {
      next = updateClipProperties(
        next,
        target.id,
        { audio: { muted: shouldMute } },
        { magnet: viewport.magnetEnabled, linkage: viewport.linkageEnabled },
      );
    }
    commitDiscreteProject(
      shouldMute ? "Auswahl stummschalten" : "Auswahl Audio aktivieren",
      next,
    );
  };

  const handleBatchDelete = (ripple: boolean) => {
    const ids = unlockedSelectedClips.map((c) => c.id);
    if (ids.length === 0) return;
    const prev = draftProjectRef.current;
    const next = deleteClips(prev, ids, {
      ripple,
      magnet: viewport.magnetEnabled,
      linkage: viewport.linkageEnabled,
    });
    if (next === prev) return;
    commitDiscreteProject(
      ripple ? "Auswahl Ripple löschen" : "Auswahl löschen",
      next,
    );
    onClearSelection?.();
  };

  const renderMultiSelection = () => {
    const unlockedIds = unlockedSelectedClips.map((c) => c.id);
    const minStart = Math.min(...selectedClips.map((c) => c.startTime));
    const maxEnd = Math.max(
      ...selectedClips.map((c) => c.startTime + c.duration),
    );
    const span = Math.max(0, maxEnd - minStart);

    const countsByKind = selectedClips.reduce<Partial<Record<Clip["kind"], number>>>(
      (acc, c) => {
        acc[c.kind] = (acc[c.kind] ?? 0) + 1;
        return acc;
      },
      {},
    );

    const hasAnyUnlockedGroup = unlockedSelectedClips.some((c) =>
      Boolean(c.groupId),
    );
    const audioCapable = selectedClips.filter(
      (c): c is VideoClip | AudioClip =>
        c.kind === "video" || c.kind === "audio",
    );
    const unlockedAudioCapable = unlockedSelectedClips.filter(
      (c): c is VideoClip | AudioClip =>
        c.kind === "video" || c.kind === "audio",
    );
    const allAudioMuted =
      unlockedAudioCapable.length > 0 &&
      unlockedAudioCapable.every((c) => c.audio.muted);

    return (
      <div className="divide-y divide-rule">
        <section className="space-y-2.5 px-3 py-3">
          <h3 className="text-xs font-semibold text-ink-2">Mehrfachauswahl</h3>

          <div className="space-y-1.5 border border-rule bg-paper p-2.5 text-xs tabular-nums">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">Ausgewählt</span>
              <span className="font-medium text-ink">
                {selectedClips.length} Clips
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted">Zeitspanne</span>
              <span className="font-medium text-ink">
                {formatSmpteTimecode(span, project.canvas.fps)}
              </span>
            </div>
            <div className="flex flex-wrap gap-1 border-t border-rule pt-1.5">
              {(Object.entries(countsByKind) as [Clip["kind"], number][]).map(
                ([kind, count]) => (
                  <span
                    key={kind}
                    className="rounded-none border border-rule bg-paper-2 px-1.5 py-0.5 text-[11px] text-ink-2"
                  >
                    {count} {CLIP_KIND_LABELS[kind]}
                  </span>
                ),
              )}
            </div>
          </div>
        </section>

        <section className="space-y-2 px-3 py-3">
          <h3 className="text-xs font-semibold text-ink-2">Sammelaktionen</h3>

          <div className="grid grid-cols-1 gap-1.5">
            <button
              type="button"
              disabled={allSelectedLocked || unlockedIds.length < 2}
              onClick={() =>
                commitDiscreteProject(
                  "Clips gruppieren",
                  groupClips(draftProjectRef.current, unlockedIds),
                )
              }
              className="flex h-8 w-full items-center justify-center gap-1.5 rounded-none border border-rule-2 bg-paper px-3 text-xs font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Group className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              Gruppieren
            </button>

            {hasAnyUnlockedGroup && (
              <button
                type="button"
                disabled={allSelectedLocked}
                onClick={() =>
                  commitDiscreteProject(
                    "Gruppierung aufheben",
                    ungroupClips(draftProjectRef.current, unlockedIds),
                  )
                }
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-none border border-rule-2 bg-paper px-3 text-xs font-medium text-ink transition-colors hover:bg-paper-3 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Ungroup className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                Gruppierung aufheben
              </button>
            )}

            {audioCapable.length > 0 && (
              <button
                type="button"
                disabled={unlockedAudioCapable.length === 0}
                onClick={handleBatchMuteToggle}
                className={`flex h-8 w-full items-center justify-center gap-1.5 rounded-none border px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  allAudioMuted
                    ? "border-error bg-error-soft text-error"
                    : "border-rule-2 bg-paper text-ink hover:bg-paper-3"
                }`}
              >
                {allAudioMuted ? (
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {allAudioMuted ? "Stummschaltung aufheben" : "Stummschalten"}
              </button>
            )}

            <div className="grid grid-cols-2 gap-1.5 pt-1">
              <button
                type="button"
                disabled={allSelectedLocked}
                onClick={() => handleBatchDelete(false)}
                className="flex h-8 items-center justify-center gap-1 rounded-none border border-error bg-error-soft px-2 text-xs font-medium text-error transition-colors hover:bg-error hover:text-accent-ink disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Löschen
              </button>
              <button
                type="button"
                disabled={allSelectedLocked}
                onClick={() => handleBatchDelete(true)}
                className="flex h-8 items-center justify-center gap-1 rounded-none border border-error bg-error-soft px-2 text-xs font-medium text-error transition-colors hover:bg-error hover:text-accent-ink disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
                Ripple
              </button>
            </div>
          </div>
        </section>
      </div>
    );
  };

  return (
    <aside
      aria-label="Details-Inspektor"
      className="flex h-full min-h-0 flex-col bg-paper-2 text-ink"
    >
      {/* Panel 3 Header */}
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-rule px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <Sliders className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <h2 className="truncate text-xs font-semibold text-ink">Details</h2>
        </div>
        <span className="shrink-0 rounded-none border border-rule bg-paper px-1.5 py-0.5 text-[11px] font-medium text-ink-2 tabular-nums">
          {contextLabel}
        </span>
      </header>

      {/* Context Tabs for Single Clip */}
      {singleClip && availableTabs.length > 0 && (
        <nav
          aria-label="Inspektor-Bereiche"
          className="flex shrink-0 border-b border-rule bg-paper"
        >
          {availableTabs.map((tabId) => {
            const active = effectiveTab === tabId;
            return (
              <button
                key={tabId}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => setActiveTab(tabId)}
                className={`relative flex-1 rounded-none border-b-2 px-2 py-2 text-xs font-medium transition-colors ${
                  active
                    ? "border-accent bg-paper-2 text-ink"
                    : "border-transparent text-muted hover:bg-paper-3 hover:text-ink"
                }`}
              >
                {TAB_LABELS[tabId]}
              </button>
            );
          })}
        </nav>
      )}

      {/* Locked Track Banner */}
      {(singleTrackLocked || transitionTrackLocked || allSelectedLocked) && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-warning bg-warning-soft px-3 py-1.5 text-[11px] text-warning">
          <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>
            {allSelectedLocked
              ? "Alle ausgewählten Clips liegen auf gesperrten Spuren."
              : "Spur ist gesperrt. Bearbeitungen sind deaktiviert."}
          </span>
        </div>
      )}

      {/* Scrollable Inspector Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {selectedTransition ? (
          <TransitionTab
            transition={selectedTransition}
            leftClip={project.clips[selectedTransition.leftClipId]}
            rightClip={project.clips[selectedTransition.rightClipId]}
            canApplyToAllV1={Boolean(
              mainTrack && !mainTrack.locked && mainTrack.clipIds.length >= 2,
            )}
            disabled={transitionTrackLocked}
            onBeginTx={onBeginTransaction}
            onPreviewDuration={(dur) =>
              previewUpdate((curr) =>
                updateTransitionDuration(curr, selectedTransition.id, dur),
              )
            }
            onCommitTx={commitTx}
            onCancelTx={onCancelTransaction}
            onChangeType={(type: StudioTransitionType) => {
              const latest = draftProjectRef.current.transitions[selectedTransition.id];
              if (!latest) return;
              commitDiscreteProject(
                "Übergangstyp ändern",
                setTransition(
                  draftProjectRef.current,
                  latest.trackId,
                  latest.leftClipId,
                  latest.rightClipId,
                  type,
                  latest.durationSec,
                ),
              );
            }}
            onApplyToAllV1={() => {
              const latest = draftProjectRef.current.transitions[selectedTransition.id];
              if (!mainTrack || !latest) return;
              commitDiscreteProject(
                "Übergang auf alle V1-Schnitte anwenden",
                applyTransitionToAll(
                  draftProjectRef.current,
                  mainTrack.id,
                  latest.type,
                  latest.durationSec,
                ),
              );
            }}
            onRemoveTransition={() => {
              commitDiscreteProject(
                "Übergang entfernen",
                deleteTransition(draftProjectRef.current, selectedTransition.id),
              );
              onClearSelection?.();
            }}
          />
        ) : selectedClips.length > 1 ? (
          renderMultiSelection()
        ) : singleClip ? (
          <>
            {(effectiveTab === "video" || effectiveTab === "transform") &&
              (singleClip.kind === "video" ||
                singleClip.kind === "image" ||
                singleClip.kind === "freeze" ||
                singleClip.kind === "text") && (
                <VideoTab
                  clip={singleClip}
                  canvasWidth={project.canvas.width}
                  canvasHeight={project.canvas.height}
                  playheadSec={viewport.playheadSec}
                  disabled={singleTrackLocked}
                  isInteractiveCrop={isInteractiveCrop}
                  onToggleInteractiveCrop={onToggleInteractiveCrop}
                  onBeginTx={onBeginTransaction}
                  onPreviewPatch={(patch) =>
                    patchSingleClipPreview(singleClip.id, patch)
                  }
                  onCommitTx={commitTx}
                  onCancelTx={onCancelTransaction}
                  onCommitDiscrete={(label, patch) =>
                    patchSingleClipDiscrete(singleClip.id, label, patch)
                  }
                  onSeekToTime={onSeekToTime}
                />
              )}

            {effectiveTab === "audio" &&
              (singleClip.kind === "video" || singleClip.kind === "audio") && (
                <AudioTab
                  clip={singleClip}
                  asset={project.assets[singleClip.assetId]}
                  allClips={project.clips}
                  playheadSec={viewport.playheadSec}
                  disabled={singleTrackLocked}
                  onBeginTx={onBeginTransaction}
                  onPreviewPatch={(patch) =>
                    patchSingleClipPreview(singleClip.id, patch)
                  }
                  onCommitTx={commitTx}
                  onCancelTx={onCancelTransaction}
                  onCommitDiscrete={(label, patch) =>
                    patchSingleClipDiscrete(singleClip.id, label, patch)
                  }
                  onExtractAudio={(clipId) => {
                    if (onExtractAudio) {
                      onExtractAudio(clipId);
                    } else {
                      commitDiscreteProject(
                        "Audio extrahieren",
                        extractAudio(draftProjectRef.current, clipId),
                      );
                    }
                  }}
                  onSelectClip={onSelectClip}
                  onSeekToTime={onSeekToTime}
                />
              )}

            {effectiveTab === "speed" &&
              (singleClip.kind === "video" || singleClip.kind === "audio") && (
                <SpeedTab
                  clip={singleClip}
                  fps={project.canvas.fps}
                  disabled={singleTrackLocked}
                  isReversingProxy={
                    isReversingProxy ||
                    Boolean(reversingClipIds?.has(singleClip.id))
                  }
                  onBeginTx={onBeginTransaction}
                  onPreviewPatch={(patch) =>
                    patchSingleClipPreview(singleClip.id, patch)
                  }
                  onCommitTx={commitTx}
                  onCancelTx={onCancelTransaction}
                  onCommitDiscrete={(label, patch) =>
                    patchSingleClipDiscrete(singleClip.id, label, patch)
                  }
                  onToggleReverse={(clipId) => {
                    if (onToggleReverse) {
                      onToggleReverse(clipId);
                    } else {
                      commitDiscreteProject(
                        "Rückwärts umschalten",
                        toggleReverse(draftProjectRef.current, clipId),
                      );
                    }
                  }}
                />
              )}

            {effectiveTab === "adjust" &&
              (singleClip.kind === "video" ||
                singleClip.kind === "image" ||
                singleClip.kind === "freeze" ||
                singleClip.kind === "adjustment") && (
                <AdjustTab
                  key={singleClip.id}
                  clip={singleClip}
                  disabled={singleTrackLocked}
                  onBeginTx={onBeginTransaction}
                  onPreviewPatch={(patch) =>
                    patchSingleClipPreview(singleClip.id, patch)
                  }
                  onCommitTx={commitTx}
                  onCancelTx={onCancelTransaction}
                  onCommitDiscrete={(label, patch) =>
                    patchSingleClipDiscrete(singleClip.id, label, patch)
                  }
                />
              )}

            {effectiveTab === "text" && singleClip.kind === "text" && (
              <TextTab
                key={singleClip.id}
                clip={singleClip}
                disabled={singleTrackLocked}
                onBeginTx={onBeginTransaction}
                onPreviewPatch={(patch) =>
                  patchSingleClipPreview(singleClip.id, patch)
                }
                onCommitTx={commitTx}
                onCancelTx={onCancelTransaction}
                onCommitDiscrete={(label, patch) =>
                  patchSingleClipDiscrete(singleClip.id, label, patch)
                }
              />
            )}
          </>
        ) : (
          <ProjectTab
            project={project}
            sourceClip={sourceClip}
            onBeginTx={onBeginTransaction}
            onPreviewProject={(next) => {
              draftProjectRef.current = next;
              onPreviewProject(next);
            }}
            onCommitTx={commitTx}
            onChangeAspectRatio={(aspectRatio: StudioAspectRatio) =>
              commitDiscreteProject(
                `Format ${aspectRatio}`,
                updateCanvasSettings(draftProjectRef.current, { aspectRatio }),
              )
            }
            onChangeCanvasSettings={(
              label: string,
              patch: Partial<CanvasSettings>,
            ) =>
              commitDiscreteProject(
                label,
                updateCanvasSettings(draftProjectRef.current, patch),
              )
            }
            onSaveClipDetails={onSaveClipDetails}
          />
        )}
      </div>
    </aside>
  );
}
