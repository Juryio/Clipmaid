import streamDeck from "@elgato/streamdeck";

import { SaveClipAction } from "./actions/save-clip";
import { ScreenshotAction } from "./actions/screenshot";
import { ToggleMicAction } from "./actions/toggle-mic";
import { ToggleRecordingAction } from "./actions/toggle-recording";
import { ToggleReplayAction } from "./actions/toggle-replay";

streamDeck.actions.registerAction(new SaveClipAction());
streamDeck.actions.registerAction(new ToggleRecordingAction());
streamDeck.actions.registerAction(new ToggleReplayAction());
streamDeck.actions.registerAction(new ToggleMicAction());
streamDeck.actions.registerAction(new ScreenshotAction());

streamDeck.connect();
