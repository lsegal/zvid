import { LOCATE_OFFLINE_MEDIA_HINT } from "../app/constants.ts";
import type { LocalMediaOverride } from "../app/types.ts";
import { pluralize } from "../app/util.ts";
import type { MediaItem } from "../media";
import { revokeObjectUrl } from "../object-url-retention.ts";

export type LocalMediaOverrides = Record<string, LocalMediaOverride>;

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

// Revokes the object URL this tab made for `mediaId`, if any.
export function revokeMediaUrl(urls: Map<string, string>, mediaId: string) {
  const previewUrl = urls.get(mediaId);
  if (previewUrl) {
    revokeObjectUrl(previewUrl);
    urls.delete(mediaId);
  }
}

function isEmptyOverride(override: LocalMediaOverride) {
  return (
    !override.previewUrl && !override.thumbnailUrl && !override.availability
  );
}

// The override this tab seeds for freshly analyzed `item`: a file it holds a
// preview URL for is ready, unless analysis found it unusable, such as JSON
// that isn't a Lottie, which stays offline with the reason why.
export function seededMediaOverride(item: MediaItem): LocalMediaOverride {
  const offline = item.availability === "offline";
  return {
    availability: item.previewUrl && !offline ? "ready" : item.availability,
    previewUrl: item.previewUrl || undefined,
    thumbnailUrl: item.thumbnailUrl,
    lastError: offline ? item.lastError : undefined,
  };
}

// `current` with `patch` applied to `mediaId`'s override, revoking the preview
// URL it replaces when this tab made it.
export function applyLocalMediaOverride(
  current: LocalMediaOverrides,
  mediaId: string,
  patch: LocalMediaOverride,
  urls: Map<string, string>,
): LocalMediaOverrides {
  const previous = current[mediaId];
  const previousPreviewUrl = previous?.previewUrl;
  const nextPreviewUrl = patch.previewUrl ?? previousPreviewUrl;
  if (
    previousPreviewUrl !== nextPreviewUrl &&
    previousPreviewUrl &&
    urls.get(mediaId) === previousPreviewUrl
  ) {
    revokeMediaUrl(urls, mediaId);
  }

  const next = { ...previous, ...patch };
  if (next.availability === "ready") {
    delete next.lastError;
  }
  if (isEmptyOverride(next)) {
    const rest = { ...current };
    delete rest[mediaId];
    return rest;
  }
  return { ...current, [mediaId]: next };
}

// `current` without the overrides of media no longer in the project, or
// `current` itself when all of it still is.
export function pruneLocalMediaOverrides(
  current: LocalMediaOverrides,
  activeIds: ReadonlySet<string>,
  urls: Map<string, string>,
) {
  const entries = Object.entries(current);
  const kept = entries.filter(([mediaId]) => activeIds.has(mediaId));
  if (kept.length === entries.length) {
    return current;
  }
  for (const [mediaId] of entries) {
    if (!activeIds.has(mediaId)) {
      revokeMediaUrl(urls, mediaId);
    }
  }
  return Object.fromEntries(kept);
}

// `current` with `ids` offline because their cached copy was cleared.
export function clearedMediaOverrides(
  current: LocalMediaOverrides,
  ids: string[],
): LocalMediaOverrides {
  const next = { ...current };
  for (const mediaId of ids) {
    next[mediaId] = {
      availability: "offline",
      lastError: "Its cached copy was cleared",
    };
  }
  return next;
}

export function storageClearedStatus(
  clearedCount: number,
  invalidatedCount: number,
  uncachedCount = 0,
) {
  const offline = invalidatedCount
    ? ` ${pluralize(invalidatedCount, "file")} in this session went offline. ${LOCATE_OFFLINE_MEDIA_HINT}`
    : "";
  const uncached = uncachedCount
    ? ` ${pluralize(uncachedCount, "file")} in this session will be offline after a reload.`
    : "";
  return `Cleared ${pluralize(clearedCount, "cached media file")}.${offline}${uncached}`;
}
