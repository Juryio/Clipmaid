import type { CursorMode } from "./types";

export type ShortcutAction =
  | "toggle-play"
  | "shuttle-reverse"
  | "shuttle-pause"
  | "shuttle-forward"
  | "step-frame-back"
  | "step-frame-forward"
  | "jump-back"
  | "jump-forward"
  | "jump-start"
  | "jump-end"
  | "prev-cut"
  | "next-cut"
  | "set-in-point"
  | "set-out-point"
  | "clear-in-out"
  | "mode-select"
  | "mode-blade"
  | "select-left-clips"
  | "select-right-clips"
  | "toggle-magnet"
  | "toggle-snapping"
  | "toggle-linkage"
  | "toggle-preview-axis"
  | "split-selected"
  | "split-all"
  | "ripple-trim-left"
  | "ripple-trim-right"
  | "delete-selected"
  | "ripple-delete"
  | "extract-audio"
  | "toggle-crop"
  | "toggle-mute-clip"
  | "add-marker"
  | "add-marker-dialog"
  | "next-marker"
  | "undo"
  | "redo"
  | "copy"
  | "cut"
  | "paste"
  | "duplicate"
  | "select-all"
  | "group"
  | "ungroup"
  | "zoom-in"
  | "zoom-out"
  | "zoom-fit"
  | "escape"
  | "confirm-inline";

export interface ShortcutDefinition {
  action: ShortcutAction;
  keys: string;
  label: string;
  category: "Transport" | "Tools" | "Editing" | "Markers" | "Selection" | "View";
}

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  { action: "toggle-play", keys: "Space", label: "Play / Pause", category: "Transport" },
  { action: "shuttle-reverse", keys: "J", label: "Shuttle Reverse", category: "Transport" },
  { action: "shuttle-pause", keys: "K", label: "Shuttle Pause", category: "Transport" },
  { action: "shuttle-forward", keys: "L", label: "Shuttle Forward", category: "Transport" },
  { action: "step-frame-back", keys: "Left", label: "Previous Frame", category: "Transport" },
  { action: "step-frame-forward", keys: "Right", label: "Next Frame", category: "Transport" },
  { action: "jump-back", keys: "Shift+Left", label: "Jump Back 1s", category: "Transport" },
  { action: "jump-forward", keys: "Shift+Right", label: "Jump Forward 1s", category: "Transport" },
  { action: "jump-start", keys: "Home", label: "Go to Start", category: "Transport" },
  { action: "jump-end", keys: "End", label: "Go to End", category: "Transport" },
  { action: "prev-cut", keys: "Up", label: "Previous Edit Point", category: "Transport" },
  { action: "next-cut", keys: "Down", label: "Next Edit Point", category: "Transport" },
  { action: "set-in-point", keys: "I", label: "Set In Point", category: "Transport" },
  { action: "set-out-point", keys: "O", label: "Set Out Point", category: "Transport" },
  { action: "clear-in-out", keys: "Alt+X", label: "Clear In/Out", category: "Transport" },

  { action: "mode-select", keys: "A", label: "Select Tool", category: "Tools" },
  { action: "mode-blade", keys: "B", label: "Blade Tool", category: "Tools" },
  { action: "toggle-magnet", keys: "P", label: "Toggle Main Track Magnet", category: "Tools" },
  { action: "toggle-snapping", keys: "N", label: "Toggle Auto Snapping", category: "Tools" },
  { action: "toggle-linkage", keys: "~", label: "Toggle Track Linkage", category: "Tools" },
  { action: "toggle-preview-axis", keys: "S", label: "Toggle Preview Axis", category: "Tools" },

  { action: "split-selected", keys: "Ctrl+B", label: "Split Clip", category: "Editing" },
  { action: "split-all", keys: "Ctrl+Shift+B", label: "Split All Tracks", category: "Editing" },
  { action: "ripple-trim-left", keys: "Q", label: "Ripple Trim Left", category: "Editing" },
  { action: "ripple-trim-right", keys: "W", label: "Ripple Trim Right", category: "Editing" },
  { action: "delete-selected", keys: "Delete", label: "Delete", category: "Editing" },
  { action: "ripple-delete", keys: "Shift+Delete", label: "Ripple Delete", category: "Editing" },
  { action: "extract-audio", keys: "Shift+S", label: "Extract Audio", category: "Editing" },
  { action: "toggle-crop", keys: "Ctrl+Shift+C", label: "Crop Mode", category: "Editing" },
  { action: "toggle-mute-clip", keys: "Ctrl+M", label: "Mute Clip", category: "Editing" },
  { action: "undo", keys: "Ctrl+Z", label: "Undo", category: "Editing" },
  { action: "redo", keys: "Ctrl+Y", label: "Redo", category: "Editing" },
  { action: "copy", keys: "Ctrl+C", label: "Copy", category: "Editing" },
  { action: "cut", keys: "Ctrl+X", label: "Cut", category: "Editing" },
  { action: "paste", keys: "Ctrl+V", label: "Paste", category: "Editing" },
  { action: "duplicate", keys: "Ctrl+D", label: "Duplicate", category: "Editing" },

  { action: "add-marker", keys: "M", label: "Add Marker", category: "Markers" },
  { action: "add-marker-dialog", keys: "Alt+M", label: "Add Named Marker", category: "Markers" },
  { action: "next-marker", keys: "Shift+M", label: "Next Marker", category: "Markers" },

  { action: "select-all", keys: "Ctrl+A", label: "Select All", category: "Selection" },
  { action: "select-left-clips", keys: "[", label: "Select Clips Left", category: "Selection" },
  { action: "select-right-clips", keys: "]", label: "Select Clips Right", category: "Selection" },
  { action: "group", keys: "Ctrl+G", label: "Group Clips", category: "Selection" },
  { action: "ungroup", keys: "Ctrl+Shift+G", label: "Ungroup Clips", category: "Selection" },

  { action: "zoom-in", keys: "Ctrl+=", label: "Zoom In", category: "View" },
  { action: "zoom-out", keys: "Ctrl+-", label: "Zoom Out", category: "View" },
  { action: "zoom-fit", keys: "Shift+Z", label: "Zoom to Fit", category: "View" },
];

export interface ShortcutKeyEvent {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  target?: {
    tagName?: string;
    isContentEditable?: boolean;
  } | null;
}

export interface ShortcutContext {
  cursorMode?: CursorMode;
  selectedClipIds?: readonly string[];
  isEditingText?: boolean;
}

function isEditableTarget(target: ShortcutKeyEvent["target"]): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName?.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function resolveShortcutAction(
  event: ShortcutKeyEvent,
  context: ShortcutContext = {},
): ShortcutAction | null {
  if (event.isComposing) {
    return null;
  }

  const ctrl = Boolean(event.ctrlKey || event.metaKey);
  const shift = Boolean(event.shiftKey);
  const alt = Boolean(event.altKey);
  const key = event.key;
  const lower = key.toLowerCase();

  if (key === "Escape") {
    return "escape";
  }

  if (ctrl && key === "Enter") {
    return "confirm-inline";
  }

  if (context.isEditingText || isEditableTarget(event.target)) {
    return null;
  }

  // Ctrl / Meta modified shortcuts
  if (ctrl && !alt) {
    // Match zoom shortcuts regardless of shiftKey since `+` and `_` require Shift on standard keyboards.
    if (key === "=" || key === "+") {
      return "zoom-in";
    }
    if (key === "-" || key === "_") {
      return "zoom-out";
    }

    if (shift) {
      switch (lower) {
        case "b":
          return "split-all";
        case "c":
          return "toggle-crop";
        case "g":
          return "ungroup";
        case "z":
          return "redo";
      }
    } else {
      switch (lower) {
        case "b":
          return "split-selected";
        case "z":
          return "undo";
        case "y":
          return "redo";
        case "c":
          return "copy";
        case "x":
          return "cut";
        case "v":
          return "paste";
        case "d":
          return "duplicate";
        case "a":
          return "select-all";
        case "g":
          return "group";
        case "m":
          return "toggle-mute-clip";
      }
    }
    return null;
  }

  // Alt modified shortcuts
  if (alt && !ctrl) {
    if (!shift) {
      switch (lower) {
        case "m":
          return "add-marker-dialog";
        case "x":
          return "clear-in-out";
      }
    }
    return null;
  }

  // Shift modified shortcuts
  if (shift && !ctrl && !alt) {
    switch (lower) {
      case "s":
        return "extract-audio";
      case "k":
        return "add-marker-dialog";
      case "m":
        return "next-marker";
      case "z":
        return "zoom-fit";
      case "delete":
      case "backspace":
        return "ripple-delete";
      case "arrowleft":
        return "jump-back";
      case "arrowright":
        return "jump-forward";
    }
  }

  // Unmodified shortcuts
  if (!ctrl && !alt && !shift) {
    if (key === " " || event.code === "Space") return "toggle-play";
    if (key === "~" || key === "`" || event.code === "Backquote") {
      return "toggle-linkage";
    }

    switch (lower) {
      case "j":
        return "shuttle-reverse";
      case "k":
        return "shuttle-pause";
      case "l":
        return "shuttle-forward";
      case "arrowleft":
        return "step-frame-back";
      case "arrowright":
        return "step-frame-forward";
      case "arrowup":
        return "prev-cut";
      case "arrowdown":
        return "next-cut";
      case "home":
        return "jump-start";
      case "end":
        return "jump-end";
      case "i":
        return "set-in-point";
      case "o":
        return "set-out-point";
      case "a":
        return "mode-select";
      case "b":
        return "mode-blade";
      case "p":
        return "toggle-magnet";
      case "n":
        return "toggle-snapping";
      case "s":
        return "toggle-preview-axis";
      case "q":
        return "ripple-trim-left";
      case "w":
        return "ripple-trim-right";
      case "m":
        return "add-marker";
      case "[":
        return "select-left-clips";
      case "]":
        return "select-right-clips";
      case "delete":
      case "backspace":
        return "delete-selected";
    }
  }

  // Support `~` on Shift+Backquote (on US keyboards `~` has shiftKey=true)
  if (shift && !ctrl && !alt && (key === "~" || event.code === "Backquote")) {
    return "toggle-linkage";
  }

  return null;
}
