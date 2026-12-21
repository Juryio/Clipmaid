import type { HistoryEntry, HistoryState, ProjectState } from "./types";

const MAX_HISTORY_ENTRIES = 100;
const COALESCE_WINDOW_MS = 400;

function statesEqual(a: ProjectState, b: ProjectState): boolean {
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

function capPast(entries: HistoryEntry[]): HistoryEntry[] {
  if (entries.length <= MAX_HISTORY_ENTRIES) return entries;
  return entries.slice(entries.length - MAX_HISTORY_ENTRIES);
}

export function createHistoryState(): HistoryState {
  return {
    past: [],
    future: [],
    transactionBaseline: null,
  };
}

export function beginTransaction(
  history: HistoryState,
  label: string,
  state: ProjectState,
): HistoryState {
  return {
    ...history,
    transactionBaseline: { label, state },
  };
}

export function commitTransaction(
  history: HistoryState,
  finalState: ProjectState,
  nowMs = Date.now(),
): HistoryState {
  const baseline = history.transactionBaseline;
  if (!baseline) return history;

  if (statesEqual(baseline.state, finalState)) {
    return {
      ...history,
      transactionBaseline: null,
    };
  }

  const entry: HistoryEntry = {
    label: baseline.label,
    before: baseline.state,
    after: finalState,
    timestampMs: nowMs,
  };

  return {
    past: capPast([...history.past, entry]),
    future: [],
    transactionBaseline: null,
  };
}

export function cancelTransaction(history: HistoryState): HistoryState {
  if (!history.transactionBaseline) return history;
  return {
    ...history,
    transactionBaseline: null,
  };
}

export function pushHistory(
  history: HistoryState,
  label: string,
  before: ProjectState,
  after: ProjectState,
  coalesceKey?: string,
  nowMs = Date.now(),
): HistoryState {
  if (statesEqual(before, after)) {
    return history;
  }

  if (coalesceKey && history.past.length > 0) {
    const last = history.past[history.past.length - 1];
    if (
      last.coalesceKey === coalesceKey &&
      nowMs - last.timestampMs <= COALESCE_WINDOW_MS
    ) {
      const merged: HistoryEntry = {
        ...last,
        label,
        after,
        timestampMs: nowMs,
      };
      return {
        past: [...history.past.slice(0, -1), merged],
        future: [],
        transactionBaseline: null,
      };
    }
  }

  const entry: HistoryEntry = {
    label,
    before,
    after,
    coalesceKey,
    timestampMs: nowMs,
  };

  return {
    past: capPast([...history.past, entry]),
    future: [],
    transactionBaseline: null,
  };
}

export function undoHistory(
  history: HistoryState,
  currentProject: ProjectState,
): { history: HistoryState; project: ProjectState } {
  if (history.past.length === 0) {
    return { history, project: currentProject };
  }

  const entry = history.past[history.past.length - 1];
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, entry],
      transactionBaseline: null,
    },
    project: entry.before,
  };
}

export function redoHistory(
  history: HistoryState,
  currentProject: ProjectState,
): { history: HistoryState; project: ProjectState } {
  if (history.future.length === 0) {
    return { history, project: currentProject };
  }

  const entry = history.future[history.future.length - 1];
  return {
    history: {
      past: capPast([...history.past, entry]),
      future: history.future.slice(0, -1),
      transactionBaseline: null,
    },
    project: entry.after,
  };
}
