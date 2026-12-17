import type { LocalMediaOverride } from "../app/types.ts";
import type { MediaItem } from "../media";
import type { SampleAsset } from "../sample/sample-manifest.ts";
import { findBundledSampleAsset } from "../sample/samples.ts";

export type SampleDownloadBatch = {
  controller: AbortController;
  // The media of this batch that hasn't settled yet.
  ids: Set<string>;
};

// Closing or replacing the sample cancels its downloads.
export function abortAbsentBatches(
  batches: Iterable<SampleDownloadBatch>,
  isPresent: (mediaId: string) => boolean,
) {
  for (const batch of batches) {
    if (![...batch.ids].some(isPresent)) {
      batch.controller.abort();
    }
  }
}

// The failed ids still in the project, or null when none left it.
export function prunedFailedIds(
  failed: ReadonlySet<string>,
  projectMediaItems: MediaItem[],
) {
  const presentIds = new Set(projectMediaItems.map((item) => item.id));
  if (![...failed].some((id) => !presentIds.has(id))) {
    return null;
  }
  return new Set([...failed].filter((id) => presentIds.has(id)));
}

function isMediaLoaded(
  item: MediaItem,
  override: LocalMediaOverride | undefined,
) {
  return Boolean(
    override?.previewUrl ||
      item.previewUrl ||
      (override?.availability ?? item.availability) === "ready",
  );
}

// The bundled sample assets to download: media not yet loaded, hydrating or
// failed, each keyed by its item's id.
export function collectWantedSampleAssets(
  projectMediaItems: MediaItem[],
  overrides: Record<string, LocalMediaOverride>,
  skipped: (mediaId: string) => boolean,
) {
  const wanted: SampleAsset[] = [];
  const ids = new Set<string>();
  for (const item of projectMediaItems) {
    if (
      isMediaLoaded(item, overrides[item.id]) ||
      skipped(item.id) ||
      ids.has(item.id)
    ) {
      continue;
    }
    const asset = findBundledSampleAsset(item.sourcePath);
    if (asset) {
      // Loaded and cached under the item's id.
      wanted.push({ ...asset, id: item.id });
      ids.add(item.id);
    }
  }
  return { wanted, ids };
}
