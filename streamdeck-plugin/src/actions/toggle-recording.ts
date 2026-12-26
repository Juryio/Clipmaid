import {
  action,
  type KeyDownEvent,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";

import { triggerAction, type ClipmaidStatus } from "../clipmaid-client";
import { statusPoller } from "../status-poller";

export type ToggleRecordingSettings = {
  port?: number;
};

@action({ UUID: "com.clipmaid.streamdeck.toggle-recording" })
export class ToggleRecordingAction extends SingletonAction<ToggleRecordingSettings> {
  private unsubscribe: (() => void) | null = null;
  private visibleIds = new Set<string>();
  private refreshTimers = new Set<ReturnType<typeof setTimeout>>();

  override onWillAppear(ev: WillAppearEvent<ToggleRecordingSettings>): void {
    this.visibleIds.add(ev.action.id);
    const port = ev.payload.settings?.port;
    if (!this.unsubscribe) {
      this.unsubscribe = statusPoller.subscribe((status) => {
        this.applyStatus(status);
      }, port);
    } else if (port !== undefined) {
      statusPoller.setPort(port);
    }
  }

  override onWillDisappear(
    ev: WillDisappearEvent<ToggleRecordingSettings>,
  ): void {
    this.visibleIds.delete(ev.action.id);
    if (this.visibleIds.size === 0) {
      for (const timer of this.refreshTimers) {
        clearTimeout(timer);
      }
      this.refreshTimers.clear();
      if (this.unsubscribe) {
        this.unsubscribe();
        this.unsubscribe = null;
      }
    }
  }

  override async onKeyDown(
    ev: KeyDownEvent<ToggleRecordingSettings>,
  ): Promise<void> {
    const port = ev.payload.settings?.port;
    const result = await triggerAction("toggle_recording", { port });
    if (!result.ok) {
      await ev.action.showAlert();
      return;
    }
    const timer = setTimeout(() => {
      this.refreshTimers.delete(timer);
      void statusPoller.refreshNow(port);
    }, 250);
    this.refreshTimers.add(timer);
  }

  private applyStatus(status: ClipmaidStatus | null): void {
    if (!status) return;
    const targetState = status.manual_recording ? 1 : 0;
    for (const act of this.actions) {
      if (act.isKey()) {
        void act.setState(targetState);
      }
    }
  }
}
