// Whether the session is actually being kept in this browser. Autosave and
// File › Save report each write here; while the latest write from either one
// failed, the app shows a warning that stays up until a save succeeds, so a
// failing save is never only a passing status message.

import { useSyncExternalStore } from "react";

export type SaveSource = "autosave" | "library";

export type SaveFailure = {
  source: SaveSource;
  message: string;
  // Tries the failed save again.
  retry: () => void;
};

export type SaveHealth = {
  reportFailure(source: SaveSource, error: unknown, retry: () => void): void;
  reportSuccess(source: SaveSource): void;
  // The most recent failure that no later save from its source cleared.
  getFailure(): SaveFailure | null;
  subscribe(listener: () => void): () => void;
};

export function describeSaveError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function createSaveHealth(): SaveHealth {
  const failures = new Map<SaveSource, SaveFailure>();
  let latest: SaveFailure | null = null;
  const listeners = new Set<() => void>();

  const update = () => {
    const next = [...failures.values()].at(-1) ?? null;
    if (next === latest) {
      return;
    }
    latest = next;
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    reportFailure(source, error, retry) {
      failures.delete(source);
      failures.set(source, {
        source,
        message: describeSaveError(error),
        retry,
      });
      update();
    },
    reportSuccess(source) {
      if (failures.delete(source)) {
        update();
      }
    },
    getFailure: () => latest,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const saveHealth = createSaveHealth();

export function useSaveFailure(health: SaveHealth = saveHealth) {
  return useSyncExternalStore(health.subscribe, health.getFailure);
}
