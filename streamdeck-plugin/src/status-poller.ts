import {
  DEFAULT_PORT,
  getStatus,
  normalizePort,
  type ClipmaidStatus,
} from "./clipmaid-client";

export type StatusListener = (status: ClipmaidStatus | null) => void;

const POLL_INTERVAL_MS = 2000;

class StatusPoller {
  private listeners = new Set<StatusListener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastStatus: ClipmaidStatus | null = null;
  private polling = false;
  private refreshPending = false;
  private port: number = DEFAULT_PORT;

  setPort(port?: number | string): void {
    const nextPort = normalizePort(port);
    if (nextPort === this.port) return;
    this.port = nextPort;
    if (this.listeners.size > 0) {
      void this.refreshNow(nextPort);
    }
  }

  subscribe(listener: StatusListener, port?: number | string): () => void {
    if (port !== undefined) {
      this.port = normalizePort(port);
    }
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.start();
    } else if (this.lastStatus !== null) {
      this.notifyListener(listener, this.lastStatus);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stop();
      }
    };
  }

  async refreshNow(port?: number | string): Promise<ClipmaidStatus | null> {
    if (port !== undefined) {
      this.port = normalizePort(port);
    }
    if (this.polling) {
      this.refreshPending = true;
      return this.lastStatus;
    }

    this.polling = true;
    try {
      let status: ClipmaidStatus | null = this.lastStatus;
      do {
        this.refreshPending = false;
        status = await getStatus(this.port);
        if (this.listeners.size === 0) {
          this.lastStatus = null;
          return status;
        }
        this.lastStatus = status;
        for (const listener of Array.from(this.listeners)) {
          this.notifyListener(listener, status);
        }
      } while (this.refreshPending && this.listeners.size > 0);
      return status;
    } finally {
      this.polling = false;
      this.refreshPending = false;
    }
  }

  private notifyListener(
    listener: StatusListener,
    status: ClipmaidStatus | null,
  ): void {
    try {
      listener(status);
    } catch {
      // Isolate throwing listeners so other subscribers still receive updates.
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
    this.lastStatus = null;
    this.refreshPending = false;
  }
}

export const statusPoller = new StatusPoller();
