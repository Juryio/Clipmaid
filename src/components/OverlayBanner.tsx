import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Camera, CheckCircle2, Radio, Sparkles } from "lucide-react";
import clipmaidLogo from "../assets/clipmaid-logo.png";

interface OverlayPayload {
  title: string;
  subtitle: string;
  kind: string;
  theme: string;
  font: string;
  radius?: string;
  border?: string;
  seq: number;
}

export function OverlayBanner() {
  const [payload, setPayload] = useState<OverlayPayload>({
    title: "Clipmaid hat geclippt!",
    subtitle: "Replay gespeichert",
    kind: "clip",
    theme: "arctic",
    font: "modern",
    radius: "rounded",
    border: "crisp",
    seq: 0,
  });

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;

    void listen<OverlayPayload>("clipmaid://overlay-notify", (event) => {
      if (!active) return;
      const next = event.payload;
      document.documentElement.dataset.theme = next.theme || "arctic";
      document.documentElement.dataset.font = next.font || "modern";
      document.documentElement.dataset.radius = next.radius || "rounded";
      document.documentElement.dataset.border = next.border || "crisp";
      setPayload(next);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch((error) => {
        console.error("[OverlayBanner] listen failed:", error);
      });

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, []);

  const badgeIcon =
    payload.kind === "screenshot" ? (
      <Camera className="h-4 w-4 text-accent" aria-hidden="true" />
    ) : payload.kind === "record_start" ? (
      <Radio className="h-4 w-4 animate-pulse text-error" aria-hidden="true" />
    ) : payload.kind === "record_stop" ? (
      <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />
    ) : (
      <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
    );

  const badgeLabel =
    payload.kind === "screenshot"
      ? "FOTO"
      : payload.kind === "record_start"
        ? "REC"
        : payload.kind === "record_stop"
          ? "SAVED"
          : "CLIP";

  return (
    <div className="flex h-screen w-screen items-center justify-center p-2 select-none">
      <div
        key={payload.seq}
        className="relative flex w-full items-center gap-3 overflow-hidden rounded-[var(--radius-card)] border border-accent/65 bg-paper/95 px-3.5 py-2.5 shadow-[0_14px_34px_-10px_rgba(0,0,0,0.32)] backdrop-blur-md"
        style={
          payload.border === "glow"
            ? {
                boxShadow:
                  "var(--card-glow), 0 14px 34px -10px rgba(0,0,0,0.32)",
              }
            : undefined
        }
      >
        {/* Logo badge */}
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-rule-2 bg-paper-2 p-1.5">
          <img
            src={clipmaidLogo}
            alt="Clipmaid"
            className="h-full w-full rounded-lg object-contain"
          />
        </div>

        {/* Notification copy */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {badgeIcon}
            <span className="display-head truncate text-sm font-semibold text-ink">
              {payload.title}
            </span>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted">{payload.subtitle}</p>
        </div>

        <span className="shrink-0 rounded-lg border border-accent/40 bg-accent-soft px-2 py-0.5 text-[10px] font-semibold tracking-wider text-accent uppercase">
          {badgeLabel}
        </span>

        {/* Smooth 3.5s countdown glow bar */}
        <div
          key={`bar-${payload.seq}`}
          className="animate-overlay-progress absolute right-0 bottom-0 left-0 h-[3px] bg-accent"
        />
      </div>
    </div>
  );
}
