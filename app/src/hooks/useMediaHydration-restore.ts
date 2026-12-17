import { readHydratableMedia } from "../app/media-hydration.ts";
import type { LocalMediaOverride } from "../app/types.ts";
import { logClient } from "../app/util.ts";
import type { MediaItem } from "../media";
import { cacheMediaBlob } from "../media-cache";

export type MediaRestoreDeps = {
  isRemoved: (mediaId: string) => boolean;
  setLocalMediaOverride: (mediaId: string, patch: LocalMediaOverride) => void;
  adoptMediaBlob: (mediaId: string, blob: Blob) => Promise<unknown>;
};

// Whether the item already has playable media, locally or in the project.
export function isMediaReady(
  item: MediaItem,
  override: LocalMediaOverride | undefined,
) {
  const effectivePreviewUrl = override?.previewUrl ?? item.previewUrl;
  const effectiveAvailability = override?.availability ?? item.availability;
  return Boolean(effectivePreviewUrl) || effectiveAvailability === "ready";
}

function markOffline(item: MediaItem, deps: MediaRestoreDeps) {
  if (!deps.isRemoved(item.id)) {
    deps.setLocalMediaOverride(item.id, { availability: "offline" });
  }
}

// Restores one media item from the media cache or the harness. Resolves true
// once the item's media was adopted.
export async function restoreMediaItem(
  item: MediaItem,
  deps: MediaRestoreDeps,
): Promise<boolean> {
  try {
    const media = await readHydratableMedia(item);
    if (!media) {
      markOffline(item, deps);
      return false;
    }
    if (deps.isRemoved(item.id)) {
      // Keep the bytes so the next hydration pass is a cache hit.
      if (!media.cached) {
        await cacheMediaBlob(item.id, media.blob);
      }
      return false;
    }

    await deps.adoptMediaBlob(item.id, media.blob);
    return true;
  } catch (error) {
    logClient("media:hydrate:error", {
      mediaId: item.id,
      message: error instanceof Error ? error.message : String(error),
    });
    markOffline(item, deps);
    return false;
  }
}
