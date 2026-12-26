import { useEffect, useRef, useState } from "react";
import { Monitor, Smartphone, Square } from "lucide-react";
import {
  computeProjectDuration,
  formatSmpteTimecode,
} from "../../../editor/math";
import type {
  CanvasSettings,
  ProjectState,
  StudioAspectRatio,
} from "../../../editor/types";
import type { ClipItem } from "../../../types/clipmaid";
import { InspectorSection } from "./KeyframeButton";

const ASPECT_OPTIONS: {
  id: StudioAspectRatio;
  label: string;
  Kind: "wide" | "tall" | "square";
}[] = [
  { id: "original", label: "Original", Kind: "wide" },
  { id: "16:9", label: "16:9", Kind: "wide" },
  { id: "9:16", label: "9:16", Kind: "tall" },
  { id: "1:1", label: "1:1", Kind: "square" },
  { id: "4:5", label: "4:5", Kind: "tall" },
  { id: "4:3", label: "4:3", Kind: "wide" },
];

const BG_MODES: { id: CanvasSettings["backgroundMode"]; label: string }[] = [
  { id: "black", label: "Schwarz" },
  { id: "color", label: "Farbe" },
  { id: "blur", label: "Blur" },
];

// User video-content canvas background swatches exported to video
const CANVAS_BG_SWATCHES = [
  "#000000",
  "#111218",
  "#1E1B4B",
  "#3B0764",
  "#0F172A",
  "#FFFFFF",
] as const;

export interface ProjectTabProps {
  project: ProjectState;
  sourceClip?: ClipItem | null;
  onBeginTx: (label: string) => void;
  onPreviewProject: (nextProject: ProjectState) => void;
  onCommitTx: () => void;
  onChangeAspectRatio: (aspectRatio: StudioAspectRatio) => void;
  onChangeCanvasSettings: (
    label: string,
    patch: Partial<CanvasSettings>,
  ) => void;
  onSaveClipDetails?: (patch: {
    title?: string;
    description?: string;
  }) => void;
}

export function ProjectTab({
  project,
  sourceClip,
  onBeginTx,
  onPreviewProject,
  onCommitTx,
  onChangeAspectRatio,
  onChangeCanvasSettings,
  onSaveClipDetails,
}: ProjectTabProps) {
  const { canvas } = project;
  const projectDuration = computeProjectDuration(project);
  const [descriptionDraft, setDescriptionDraft] = useState(
    sourceClip?.description ?? "",
  );
  const txActiveRef = useRef(false);
  const onCommitTxRef = useRef(onCommitTx);
  const initialTitleRef = useRef<string | null>(null);
  const savedDescriptionRef = useRef(sourceClip?.description ?? "");

  useEffect(() => {
    onCommitTxRef.current = onCommitTx;
  }, [onCommitTx]);

  useEffect(() => {
    return () => {
      if (txActiveRef.current) {
        txActiveRef.current = false;
        onCommitTxRef.current();
      }
    };
  }, []);

  useEffect(() => {
    const desc = sourceClip?.description ?? "";
    setDescriptionDraft(desc);
    savedDescriptionRef.current = desc;
  }, [sourceClip?.id, sourceClip?.description]);

  const beginTx = (label: string) => {
    if (txActiveRef.current) return;
    txActiveRef.current = true;
    onBeginTx(label);
  };

  const commitTx = () => {
    if (!txActiveRef.current) return;
    txActiveRef.current = false;
    onCommitTxRef.current();
  };

  return (
    <div className="divide-y divide-rule">
      <InspectorSection title="Canvas-Format">
        <div
          className="grid grid-cols-3 gap-1.5"
          role="radiogroup"
          aria-label="Seitenverhältnis"
        >
          {ASPECT_OPTIONS.map(({ id, label, Kind }) => {
            const active = canvas.aspectRatio === id;
            const Icon =
              Kind === "tall"
                ? Smartphone
                : Kind === "square"
                  ? Square
                  : Monitor;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onChangeAspectRatio(id)}
                className={`flex h-8 items-center justify-center gap-1 rounded-none border px-2 text-xs font-medium transition-colors ${
                  active
                    ? "border-accent bg-accent-soft text-ink"
                    : "border-rule bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
                }`}
              >
                <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="space-y-1 border border-rule bg-paper p-2.5 text-xs tabular-nums">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Auflösung</span>
            <span className="font-medium text-ink">
              {canvas.width} x {canvas.height}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Bildrate</span>
            <span className="font-medium text-ink">{canvas.fps} FPS</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted">Gesamtdauer</span>
            <span className="font-medium text-ink">
              {formatSmpteTimecode(projectDuration, canvas.fps)}
            </span>
          </div>
        </div>
      </InspectorSection>

      <InspectorSection title="Hintergrund">
        <div
          className="grid grid-cols-3 gap-1.5"
          role="radiogroup"
          aria-label="Hintergrundmodus"
        >
          {BG_MODES.map((mode) => {
            const active = canvas.backgroundMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() =>
                  onChangeCanvasSettings(`Hintergrund ${mode.label}`, {
                    backgroundMode: mode.id,
                  })
                }
                className={`h-8 rounded-none border px-2 text-xs font-medium transition-colors ${
                  active
                    ? "border-accent bg-accent-soft text-ink"
                    : "border-rule bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
                }`}
              >
                {mode.label}
              </button>
            );
          })}
        </div>

        {canvas.backgroundMode === "color" && (
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-ink-2">Hintergrundfarbe</span>
              <input
                type="color"
                value={canvas.backgroundColor}
                aria-label="Hintergrundfarbe wählen"
                onFocus={() => beginTx("Hintergrundfarbe ändern")}
                onChange={(e) => {
                  if (!txActiveRef.current) beginTx("Hintergrundfarbe ändern");
                  onPreviewProject({
                    ...project,
                    canvas: {
                      ...project.canvas,
                      backgroundColor: e.target.value,
                    },
                  });
                }}
                onBlur={commitTx}
                className="h-6 w-9 cursor-pointer rounded-none border border-rule-2 bg-paper p-0.5"
              />
            </div>

            <div className="grid grid-cols-6 gap-1">
              {CANVAS_BG_SWATCHES.map((swatch) => {
                const active =
                  canvas.backgroundColor.toUpperCase() === swatch;
                return (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={`Hintergrundfarbe ${swatch}`}
                    onClick={() =>
                      onChangeCanvasSettings("Hintergrundfarbe ändern", {
                        backgroundColor: swatch,
                      })
                    }
                    style={{ backgroundColor: swatch }}
                    className={`h-5 w-full rounded-none border transition-transform ${
                      active
                        ? "border-accent ring-1 ring-accent"
                        : "border-rule-2"
                    }`}
                  />
                );
              })}
            </div>
          </div>
        )}
      </InspectorSection>

      <InspectorSection title="Clip-Metadaten">
        <div className="space-y-2.5">
          <label className="block text-xs text-muted">
            Titel
            <input
              type="text"
              value={project.name}
              onFocus={() => {
                initialTitleRef.current = project.name;
                beginTx("Projekttitel ändern");
              }}
              onChange={(e) => {
                if (!txActiveRef.current) {
                  initialTitleRef.current = project.name;
                  beginTx("Projekttitel ändern");
                }
                onPreviewProject({
                  ...project,
                  name: e.target.value,
                });
              }}
              onBlur={(e) => {
                commitTx();
                const nextTitle = e.target.value;
                if (
                  initialTitleRef.current !== null &&
                  nextTitle !== initialTitleRef.current
                ) {
                  onSaveClipDetails?.({ title: nextTitle });
                }
                initialTitleRef.current = null;
              }}
              placeholder="Projekttitel"
              className="mt-1 h-8 w-full rounded-none border border-rule-2 bg-paper px-2.5 text-xs text-ink placeholder:text-muted"
            />
          </label>

          {sourceClip && (
            <label className="block text-xs text-muted">
              Beschreibung
              <textarea
                rows={3}
                value={descriptionDraft}
                onChange={(e) => setDescriptionDraft(e.target.value)}
                onBlur={() => {
                  if (descriptionDraft !== savedDescriptionRef.current) {
                    savedDescriptionRef.current = descriptionDraft;
                    onSaveClipDetails?.({ description: descriptionDraft });
                  }
                }}
                placeholder="Beschreibung hier eingeben"
                className="mt-1 w-full resize-none rounded-none border border-rule-2 bg-paper px-2.5 py-2 text-xs text-ink placeholder:text-muted"
              />
            </label>
          )}
        </div>
      </InspectorSection>
    </div>
  );
}
