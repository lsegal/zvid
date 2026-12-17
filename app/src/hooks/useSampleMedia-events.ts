import type { Dispatch, SetStateAction } from "react";
import {
  PEER_MEDIA_REVEAL_MS,
  PEER_MEDIA_STATUS_INTERVAL_MS,
} from "../app/constants.ts";
import type { LocalMediaOverride } from "../app/types.ts";
import { logClient } from "../app/util.ts";
import { cacheMediaBlob } from "../media-cache";
import {
  type RemoteMediaProgressMap,
  withoutRemoteMediaProgress,
  withRemoteMediaProgress,
} from "../remote-media-sync.ts";
import type { SampleAssetEvent } from "../sample/sample-loader.ts";

export type SampleBatchInputs = {
  mediaHydrationInFlightRef: { current: Set<string> };
  setMediaHydrationTick: Dispatch<SetStateAction<number>>;
  setLocalMediaOverride: (mediaId: string, patch: LocalMediaOverride) => void;
  adoptMediaBlob: (mediaId: string, blob: Blob) => Promise<unknown>;
  setRemoteMediaProgress: Dispatch<SetStateAction<RemoteMediaProgressMap>>;
  setFailedSampleMediaIds: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setRevealedMediaIds: Dispatch<SetStateAction<ReadonlySet<string>>>;
  settleSessionMediaCheck: (
    mediaId: string,
    outcome: "restored" | "offline",
  ) => void;
  setStatus: Dispatch<SetStateAction<string>>;
};

// One download batch's state while its loader runs.
export type SampleBatchContext = {
  inputs: SampleBatchInputs;
  // The media of this batch that hasn't settled yet.
  ids: Set<string>;
  isPresent: (mediaId: string) => boolean;
  progressAt: Map<string, number>;
  // Adoptions still running when the loader returns.
  adopting: Promise<void>[];
};

export function settleSampleMedia(
  ctx: SampleBatchContext,
  mediaId: string,
  restored: boolean,
) {
  if (!ctx.ids.delete(mediaId)) {
    return;
  }
  const { inputs } = ctx;
  inputs.mediaHydrationInFlightRef.current.delete(mediaId);
  inputs.setRemoteMediaProgress((map) =>
    withoutRemoteMediaProgress(map, mediaId),
  );
  inputs.setMediaHydrationTick((tick) => tick + 1);
  inputs.settleSessionMediaCheck(mediaId, restored ? "restored" : "offline");
}

function revealSampleMedia(inputs: SampleBatchInputs, mediaId: string) {
  const { setRevealedMediaIds } = inputs;
  setRevealedMediaIds((current) => new Set(current).add(mediaId));
  window.setTimeout(() => {
    setRevealedMediaIds((current) => {
      if (!current.has(mediaId)) {
        return current;
      }
      const next = new Set(current);
      next.delete(mediaId);
      return next;
    });
  }, PEER_MEDIA_REVEAL_MS);
}

async function adoptSampleMedia(
  ctx: SampleBatchContext,
  mediaId: string,
  blob: Blob,
  downloaded: boolean,
) {
  const { inputs, isPresent } = ctx;
  let restored = false;
  try {
    if (isPresent(mediaId)) {
      await inputs.adoptMediaBlob(mediaId, blob);
      restored = true;
      if (downloaded) {
        revealSampleMedia(inputs, mediaId);
      }
    } else if (downloaded) {
      // Keep the bytes so reopening the sample is a cache hit.
      await cacheMediaBlob(mediaId, blob);
    }
  } catch (error) {
    logClient("media:sample:adopt:error", {
      mediaId,
      message: error instanceof Error ? error.message : String(error),
    });
    if (isPresent(mediaId)) {
      inputs.setLocalMediaOverride(mediaId, { availability: "offline" });
    }
  } finally {
    settleSampleMedia(ctx, mediaId, restored);
  }
}

function reportSampleProgress(
  ctx: SampleBatchContext,
  event: Extract<SampleAssetEvent, { phase: "receiving" }>,
) {
  const mediaId = event.asset.id;
  const now = performance.now();
  const last = ctx.progressAt.get(mediaId);
  if (
    last !== undefined &&
    event.received < event.total &&
    now - last < PEER_MEDIA_STATUS_INTERVAL_MS
  ) {
    return;
  }
  ctx.progressAt.set(mediaId, now);
  ctx.inputs.setRemoteMediaProgress((map) =>
    ctx.ids.has(mediaId)
      ? withRemoteMediaProgress(map, mediaId, {
          source: "url",
          phase: "receiving",
          received: event.received,
          total: event.total,
        })
      : map,
  );
}

function reportSampleFailure(
  ctx: SampleBatchContext,
  mediaId: string,
  error: Error,
) {
  const { inputs } = ctx;
  logClient("media:sample:download:error", {
    mediaId,
    message: error.message,
  });
  if (ctx.isPresent(mediaId)) {
    inputs.setFailedSampleMediaIds((current) => new Set(current).add(mediaId));
    inputs.setLocalMediaOverride(mediaId, {
      availability: "offline",
      lastError: error.message,
    });
    inputs.setStatus(error.message);
  }
  settleSampleMedia(ctx, mediaId, false);
}

// Follows one asset of the batch through the loader.
export function handleSampleAssetEvent(
  ctx: SampleBatchContext,
  event: SampleAssetEvent,
) {
  if (event.phase === "receiving") {
    reportSampleProgress(ctx, event);
  } else if (event.phase === "failed") {
    reportSampleFailure(ctx, event.asset.id, event.error);
  } else if (event.phase === "ready") {
    ctx.adopting.push(
      adoptSampleMedia(ctx, event.asset.id, event.blob, event.downloaded),
    );
  }
}
