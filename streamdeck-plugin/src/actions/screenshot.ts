import {
  action,
  type KeyDownEvent,
  SingletonAction,
} from "@elgato/streamdeck";

import { triggerAction } from "../clipmaid-client";

@action({ UUID: "com.clipmaid.streamdeck.screenshot" })
export class ScreenshotAction extends SingletonAction {
  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    const result = await triggerAction("take_screenshot");
    if (result.ok) {
      await ev.action.showOk();
    } else {
      await ev.action.showAlert();
    }
  }
}
