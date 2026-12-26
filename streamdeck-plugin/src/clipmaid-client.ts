export const DEFAULT_PORT = 47621;

export type ClipmaidActionName =
  | "save_clip"
  | "toggle_replay"
  | "toggle_mic"
  | "toggle_recording"
  | "take_screenshot";

export interface ClipmaidStatus {
  ok: boolean;
  app: string;
  version: string;
  replay_armed: boolean;
  replay_recording: boolean;
  mic_muted: boolean;
  manual_recording: boolean;
  manual_recording_started_at: number | null;
  session_clips_count: number;
  active_game: string | null;
  default_clip_duration_sec: number;
}

export interface ActionResult {
  ok: boolean;
  dispatched?: string;
  error?: string;
}

export interface TriggerActionOptions {
  port?: number | string;
  durationSec?: number;
}

export function normalizePort(port?: number | string): number {
  const num = typeof port === "string" ? Number(port.trim()) : port;
  if (
    typeof num === "number" &&
    Number.isInteger(num) &&
    num >= 1024 &&
    num <= 65535
  ) {
    return num;
  }
  return DEFAULT_PORT;
}

export async function getStatus(
  port?: number | string,
): Promise<ClipmaidStatus | null> {
  const resolvedPort = normalizePort(port);
  try {
    const res = await fetch(`http://127.0.0.1:${resolvedPort}/api/status`, {
      method: "GET",
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as ClipmaidStatus;
    return data && data.ok === true ? data : null;
  } catch {
    return null;
  }
}

export async function triggerAction(
  action: ClipmaidActionName,
  options: TriggerActionOptions = {},
): Promise<ActionResult> {
  const resolvedPort = normalizePort(options.port);
  const body: { action: ClipmaidActionName; duration_sec?: number } = {
    action,
  };
  if (
    action === "save_clip" &&
    typeof options.durationSec === "number" &&
    options.durationSec >= 1 &&
    options.durationSec <= 600
  ) {
    body.duration_sec = Math.round(options.durationSec);
  }

  try {
    const res = await fetch(`http://127.0.0.1:${resolvedPort}/api/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2500),
    });
    const data = (await res.json().catch(() => null)) as ActionResult | null;
    if (!res.ok) {
      return {
        ok: false,
        error: data?.error ?? `http_${res.status}`,
      };
    }
    return {
      ok: data?.ok === true,
      dispatched: data?.dispatched,
      error: data?.error,
    };
  } catch {
    return { ok: false, error: "offline" };
  }
}
