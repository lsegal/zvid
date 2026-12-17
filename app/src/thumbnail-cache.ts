// A shared cache of thumbnails decoded from media at a given time. Source
// spans and layer clips both ask for frames by (media, time), so a frame they
// have in common is only decoded once.
//
// Callers describe every thumbnail they currently need with `setWanted`. Each
// request names an owner, the span or clip showing it. When an owner moves to a
// new time, its previous thumbnail stays visible until the new one is ready,
// so trimming a clip does not flash an empty thumbnail. Object URLs are revoked
// as soon as nothing wants or shows them.

import type { ThumbnailSize } from "./thumbnail-cache-keys.ts";
import {
  needsDecode,
  releaseEntries,
  revokeEntries,
  settleEntry,
  shownKeysChanged,
  type ThumbnailEntry,
  type ThumbnailOwners,
  updateShownKeys as updateOwnerShownKeys,
} from "./thumbnail-cache-state.ts";

export {
  getClipThumbnailTimeSeconds,
  getThumbnailCacheKey,
  type ThumbnailSize,
} from "./thumbnail-cache-keys.ts";

export type ThumbnailRequest<M> = {
  key: string;
  owner: string;
  media: M;
  // The media URL the frame is decoded from. A failed decode is retried when
  // this changes, e.g. after the media is relinked.
  sourceUrl: string;
  timeSeconds: number;
  // Decodes at the harness's default size when omitted. The key must name the
  // size, see `getThumbnailCacheKey`.
  size?: ThumbnailSize;
};

export type ThumbnailSnapshot = {
  get: (key: string, owner?: string) => string | undefined;
};

export type ThumbnailCache<M> = {
  setWanted: (requests: Iterable<ThumbnailRequest<M>>) => void;
  getSnapshot: () => ThumbnailSnapshot;
  subscribe: (listener: () => void) => () => void;
  // Revokes every thumbnail and forgets all requests. The cache stays usable.
  clear: () => void;
};

export type ThumbnailCacheOptions<M> = {
  generate: (
    media: M,
    timeSeconds: number,
    size?: ThumbnailSize,
  ) => Promise<string | undefined>;
  revoke: (url: string) => void;
  // Decodes are expensive, so only this many run at once.
  concurrency?: number;
  // Coalesces change notifications so a burst of finished decodes re-renders
  // once. Defaults to a short timeout.
  scheduleNotify?: (notify: () => void) => void;
  onError?: (request: ThumbnailRequest<M>, error: unknown) => void;
};

export const DEFAULT_THUMBNAIL_CONCURRENCY = 4;

export function createThumbnailCache<M>({
  generate,
  revoke,
  concurrency = DEFAULT_THUMBNAIL_CONCURRENCY,
  scheduleNotify = (notify) => {
    setTimeout(notify, 32);
  },
  onError,
}: ThumbnailCacheOptions<M>): ThumbnailCache<M> {
  const entries = new Map<string, ThumbnailEntry>();
  const wanted = new Map<string, ThumbnailRequest<M>>();
  const owners: ThumbnailOwners = { current: new Map(), shown: new Map() };
  const queue: string[] = [];
  const listeners = new Set<() => void>();
  let running = 0;
  // Bumped by `clear` so decodes started before it are discarded.
  let generation = 0;
  let notifyScheduled = false;

  const readUrl = (key: string | undefined) =>
    key === undefined ? undefined : entries.get(key)?.url;
  const createSnapshot = (): ThumbnailSnapshot => ({
    get(key, owner) {
      return (
        readUrl(key) ??
        (owner === undefined ? undefined : readUrl(owners.shown.get(owner)))
      );
    },
  });
  let snapshot = createSnapshot();

  function notify() {
    if (notifyScheduled) {
      return;
    }

    notifyScheduled = true;
    scheduleNotify(() => {
      notifyScheduled = false;
      snapshot = createSnapshot();
      for (const listener of listeners) {
        listener();
      }
    });
  }

  function updateShownKeys() {
    updateOwnerShownKeys(owners, entries);
  }

  // Drops settled entries that nothing wants or shows. Pending entries stay so
  // a decode already running is not started twice; they are dropped when it
  // finishes, or skipped if it never started.
  function releaseUnused() {
    const shownKeys = new Set(owners.shown.values());
    return releaseEntries(
      entries,
      (key) => wanted.has(key) || shownKeys.has(key),
      revoke,
    );
  }

  function pump() {
    while (running < concurrency && queue.length) {
      const key = queue.shift() as string;
      const request = wanted.get(key);
      if (!request) {
        entries.delete(key);
        continue;
      }

      running += 1;
      void decode(request, generation);
    }
  }

  async function decode(request: ThumbnailRequest<M>, startedIn: number) {
    let url: string | undefined;
    let failed = false;
    try {
      url = await generate(request.media, request.timeSeconds, request.size);
    } catch (error) {
      failed = true;
      onError?.(request, error);
    }

    if (startedIn !== generation) {
      if (url) {
        revoke(url);
      }
      return;
    }

    running -= 1;
    settleEntry(
      entries,
      request.key,
      { url, failed, wanted: wanted.has(request.key) },
      revoke,
    );

    updateShownKeys();
    releaseUnused();
    notify();
    pump();
  }

  return {
    setWanted(requests) {
      wanted.clear();
      owners.current.clear();
      for (const request of requests) {
        owners.current.set(request.owner, request.key);
        if (!wanted.has(request.key)) {
          wanted.set(request.key, request);
        }
      }

      let changed = false;
      for (const [key, request] of wanted) {
        if (!needsDecode(entries.get(key), request.sourceUrl)) {
          continue;
        }

        entries.set(key, { status: "pending", sourceUrl: request.sourceUrl });
        queue.push(key);
        changed = true;
      }

      const previousShown = new Map(owners.shown);
      updateShownKeys();
      changed = shownKeysChanged(previousShown, owners.shown) || changed;
      changed = releaseUnused() || changed;
      if (changed) {
        notify();
      }
      pump();
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clear() {
      generation += 1;
      running = 0;
      queue.length = 0;
      revokeEntries(entries, revoke);
      wanted.clear();
      owners.current.clear();
      owners.shown.clear();
      notify();
    },
  };
}
