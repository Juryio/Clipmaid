import {
  action,
  type KeyDownEvent,
  SingletonAction,
} from "@elgato/streamdeck";

import { triggerAction } from "../clipmaid-client";
import { statusPoller } from "../status-poller";

export type SaveClipSettings = {
  durationSec?: number;
  port?: number;
};

@action({ UUID: "com.clipmaid.streamdeck.save-clip" })
export class SaveClipAction extends SingletonAction<SaveClipSettings> {
  override async onKeyDown(ev: KeyDownEvent<SaveClipSettings>): Promise<void> {
    const duration = Number(ev.payload.settings?.durationSec ?? 0);
    const port = ev.payload.settings?.port;
    const result = await triggerAction("save_clip", {
      port,
      durationSec: duration >= 1 && duration <= 600 ? duration : undefined,
    });

    if (result.ok) {
      await ev.action.showOk();
      void statusPoller.refreshNow(port);
    } else {
      await ev.action.showAlert();
    }
  }
}
