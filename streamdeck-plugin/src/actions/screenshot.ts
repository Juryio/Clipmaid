import {
  action,
  type KeyDownEvent,
  SingletonAction,
} from "@elgato/streamdeck";

import { triggerAction } from "../clipmaid-client";

export type ScreenshotSettings = {
  port?: number;
};

@action({ UUID: "com.clipmaid.streamdeck.screenshot" })
export class ScreenshotAction extends SingletonAction<ScreenshotSettings> {
  override async onKeyDown(
    ev: KeyDownEvent<ScreenshotSettings>,
  ): Promise<void> {
    const result = await triggerAction("take_screenshot", {
      port: ev.payload.settings?.port,
    });
    if (result.ok) {
      await ev.action.showOk();
    } else {
      await ev.action.showAlert();
    }
  }
}
