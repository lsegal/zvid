import { logClient } from "../app/util.ts";
import { getCachedMediaBlob } from "../media-cache";
import { withRemoteMediaProgress } from "../remote-media-sync.ts";
import {
  loadSampleAssets,
  SampleLoadCanceledError,
  type SampleLoadDeps,
  sha256Hex,
} from "../sample/sample-loader.ts";
import type { SampleAsset } from "../sample/sample-manifest.ts";
import {
  handleSampleAssetEvent,
  type SampleBatchContext,
  type SampleBatchInputs,
  settleSampleMedia,
} from "./useSampleMedia-events.ts";
import type { SampleDownloadBatch } from "./useSampleMedia-queue.ts";

// The bytes are cached when they are adopted (or, for media that left the
// project meanwhile, right after the download), so the loader itself only
// reads the cache.
const SAMPLE_MEDIA_DEPS: SampleLoadDeps = {
  fetch: (url, init) => fetch(url, init),
  getCached: getCachedMediaBlob,
  cache: async () => {},
  digest: sha256Hex,
};

// Marks the batch's media as hydrating and queued in the shared progress.
function queueSampleMedia(inputs: SampleBatchInputs, ids: Set<string>) {
  for (const mediaId of ids) {
    inputs.mediaHydrationInFlightRef.current.add(mediaId);
    inputs.setLocalMediaOverride(mediaId, { availability: "hydrating" });
  }
  inputs.setRemoteMediaProgress((map) => {
    let next = map;
    for (const mediaId of ids) {
      next = withRemoteMediaProgress(next, mediaId, {
        source: "url",
        phase: "queued",
        received: 0,
        total: 0,
      });
    }
    return next;
  });
}

// Downloads one batch of sample assets, adopting each as it is ready.
export function runSampleDownloadBatch(
  inputs: SampleBatchInputs,
  queued: {
    wanted: SampleAsset[];
    ids: Set<string>;
    batches: Set<SampleDownloadBatch>;
    isPresent: (mediaId: string) => boolean;
  },
) {
  const { wanted, ids, batches, isPresent } = queued;
  const controller = new AbortController();
  const batch: SampleDownloadBatch = { controller, ids };
  batches.add(batch);
  queueSampleMedia(inputs, ids);

  const ctx: SampleBatchContext = {
    inputs,
    ids,
    isPresent,
    progressAt: new Map(),
    adopting: [],
  };
  void loadSampleAssets(wanted, SAMPLE_MEDIA_DEPS, {
    signal: controller.signal,
    onAsset: (event) => handleSampleAssetEvent(ctx, event),
  })
    .catch((error) => {
      if (!(error instanceof SampleLoadCanceledError)) {
        logClient("media:sample:load:error", {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    })
    .finally(async () => {
      await Promise.all(ctx.adopting);
      batches.delete(batch);
      // Media the loader stopped before it settled, when canceled.
      for (const mediaId of [...ids]) {
        if (isPresent(mediaId)) {
          inputs.setLocalMediaOverride(mediaId, { availability: "offline" });
        }
        settleSampleMedia(ctx, mediaId, false);
      }
    });
}
