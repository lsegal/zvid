import { useCallback, useEffect, useRef } from "react";
import type { LocalMediaOverride, ProjectState } from "../app/types.ts";
import type { MediaItem } from "../media";
import { runSampleDownloadBatch } from "./useSampleMedia-batch.ts";
import type { SampleBatchInputs } from "./useSampleMedia-events.ts";
import {
  abortAbsentBatches,
  collectWantedSampleAssets,
  prunedFailedIds,
  type SampleDownloadBatch,
} from "./useSampleMedia-queue.ts";

export type SampleMediaInputs = SampleBatchInputs & {
  projectMediaItems: MediaItem[];
  localMediaOverridesRef: { current: Record<string, LocalMediaOverride> };
  mediaHydrationTick: number;
  projectSnapshotRef: { current: ProjectState };
  failedSampleMediaIds: ReadonlySet<string>;
};

// Loads a bundled sample's media while the sample is open, the way media
// syncs from a peer: every asset not yet ready is queued, cached ones are
// ready at once, and the rest download a few at a time with their progress
// in the shared remote media progress, so clips show the skeleton and the
// Media Sync dialog lists them. A failed download is remembered until the
// user retries it; media that leaves the project stops downloading.
export function useSampleMedia({
  projectMediaItems,
  localMediaOverridesRef,
  mediaHydrationTick,
  setMediaHydrationTick,
  mediaHydrationInFlightRef,
  projectSnapshotRef,
  setLocalMediaOverride,
  adoptMediaBlob,
  setRemoteMediaProgress,
  failedSampleMediaIds,
  setFailedSampleMediaIds,
  setRevealedMediaIds,
  settleSessionMediaCheck,
  setStatus,
}: SampleMediaInputs) {
  const failedRef = useRef(failedSampleMediaIds);
  failedRef.current = failedSampleMediaIds;
  const batchesRef = useRef(new Set<SampleDownloadBatch>());

  useEffect(() => {
    const batches = batchesRef.current;
    return () => {
      for (const batch of batches) {
        batch.controller.abort();
      }
    };
  }, []);

  useEffect(() => {
    // mediaHydrationTick reruns this whenever a hydration settles, so media
    // skipped while it was in flight is picked up.
    void mediaHydrationTick;
    const isPresent = (mediaId: string) =>
      projectSnapshotRef.current.mediaItems.some(
        (candidate) => candidate.id === mediaId,
      );

    // Closing or replacing the sample cancels its downloads, and forgets its
    // failed ones so reopening it tries them again.
    abortAbsentBatches(batchesRef.current, isPresent);
    const nextFailed = prunedFailedIds(failedRef.current, projectMediaItems);
    if (nextFailed) {
      failedRef.current = nextFailed;
      setFailedSampleMediaIds(nextFailed);
    }

    const { wanted, ids } = collectWantedSampleAssets(
      projectMediaItems,
      localMediaOverridesRef.current,
      (mediaId) =>
        mediaHydrationInFlightRef.current.has(mediaId) ||
        failedRef.current.has(mediaId),
    );
    if (!wanted.length) {
      return;
    }

    runSampleDownloadBatch(
      {
        mediaHydrationInFlightRef,
        setMediaHydrationTick,
        setLocalMediaOverride,
        adoptMediaBlob,
        setRemoteMediaProgress,
        setFailedSampleMediaIds,
        setRevealedMediaIds,
        settleSessionMediaCheck,
        setStatus,
      },
      { wanted, ids, batches: batchesRef.current, isPresent },
    );
  }, [
    adoptMediaBlob,
    localMediaOverridesRef,
    mediaHydrationInFlightRef,
    mediaHydrationTick,
    projectMediaItems,
    projectSnapshotRef,
    setLocalMediaOverride,
    setMediaHydrationTick,
    setFailedSampleMediaIds,
    setRemoteMediaProgress,
    setRevealedMediaIds,
    settleSessionMediaCheck,
    setStatus,
  ]);

  // Forgets a failed download so the effect downloads the media again.
  const retrySampleMedia = useCallback(
    (mediaId: string) => {
      if (!failedRef.current.has(mediaId)) {
        return;
      }
      const next = new Set(failedRef.current);
      next.delete(mediaId);
      failedRef.current = next;
      setFailedSampleMediaIds(next);
      setLocalMediaOverride(mediaId, { lastError: undefined });
      setMediaHydrationTick((tick) => tick + 1);
    },
    [setFailedSampleMediaIds, setLocalMediaOverride, setMediaHydrationTick],
  );

  return { retrySampleMedia };
}
