import {
  action,
  type KeyDownEvent,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";

import { triggerAction, type ClipmaidStatus } from "../clipmaid-client";
import { statusPoller } from "../status-poller";

@action({ UUID: "com.clipmaid.streamdeck.toggle-recording" })
export class ToggleRecordingAction extends SingletonAction {
  private unsubscribe: (() => void) | null = null;
  private visibleIds = new Set<string>();

  override onWillAppear(ev: WillAppearEvent): void {
    this.visibleIds.add(ev.action.id);
    if (!this.unsubscribe) {
      this.unsubscribe = statusPoller.subscribe((status) => {
        this.applyStatus(status);
      });
    }
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    this.visibleIds.delete(ev.action.id);
    if (this.visibleIds.size === 0 && this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    const result = await triggerAction("toggle_recording");
    if (!result.ok) {
      await ev.action.showAlert();
      return;
    }
    setTimeout(() => {
      void statusPoller.refreshNow();
    }, 250);
  }

  private applyStatus(status: ClipmaidStatus | null): void {
    const targetState = status?.manual_recording ? 1 : 0;
    for (const act of this.actions) {
      if (act.isKey()) {
        void act.setState(targetState);
      }
    }
  }
}
