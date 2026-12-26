import { getStatus, type ClipmaidStatus } from "./clipmaid-client";

export type StatusListener = (status: ClipmaidStatus | null) => void;

const POLL_INTERVAL_MS = 2000;

class StatusPoller {
  private listeners = new Set<StatusListener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastStatus: ClipmaidStatus | null = null;
  private polling = false;

  subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.start();
    } else if (this.lastStatus !== null) {
      listener(this.lastStatus);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stop();
      }
    };
  }

  async refreshNow(): Promise<ClipmaidStatus | null> {
    if (this.polling) return this.lastStatus;
    this.polling = true;
    try {
      const status = await getStatus();
      this.lastStatus = status;
      for (const listener of this.listeners) {
        listener(status);
      }
      return status;
    } finally {
      this.polling = false;
    }
  }

  private start(): void {
    if (this.timer) return;
    void this.refreshNow();
    this.timer = setInterval(() => {
      void this.refreshNow();
    }, POLL_INTERVAL_MS);
  }

  private stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const statusPoller = new StatusPoller();
