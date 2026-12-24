import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hydrateProjectMedia } from "../app/session-project.ts";
import type {
  AdoptMediaResult,
  LocalMediaOverride,
  ProjectState,
} from "../app/types.ts";
import { logClient } from "../app/util.ts";
import { setDrumSampleMedia } from "../fx/effects/drum-rack/drum-media.ts";
import { setLutMedia } from "../fx/effects/lut/lut-media.ts";
import { setShapeImageMedia } from "../fx/effects/shape/custom-mask.ts";
import { getHarness } from "../harness";
import { type MediaItem, toShareableMediaItem, withMediaType } from "../media";
import { cacheMediaBlob } from "../media-cache";
import type { RemovedMedia } from "../media-store";
import { revokeObjectUrl } from "../object-url-retention.ts";
import {
  type AdoptOptions,
  adoptionAnalyzes,
  analyzeBlobAs,
  cacheAdoptedBlob,
  canBackfillDetails,
  verifyAdoptedBlob,
} from "./useMediaLibrary-adopt.ts";
import {
  applyLocalMediaOverride,
  clearedMediaOverrides,
  errorText,
  type LocalMediaOverrides,
  pruneLocalMediaOverrides,
  revokeMediaUrl,
  storageClearedStatus,
} from "./useMediaLibrary-overrides.ts";

export {
  type MediaImportResult,
  type MediaLibraryCommandsInputs,
  useMediaLibraryCommands,
} from "./useMediaLibrary-commands.ts";

type ProjectUpdater = (current: ProjectState) => ProjectState;

export type MediaLibraryInputs = {
  projectMediaItems: MediaItem[];
  projectSnapshotRef: { current: ProjectState };
  hydrateProject: (updater: ProjectUpdater) => void;
  setStatus: (status: string) => void;
};

function blobName(blob: Blob) {
  return blob instanceof File ? blob.name : "";
}

// The session's media as this tab sees it: the project's items with the
// object URLs and availability this tab resolved for them, and the calls
// that load, cache and adopt their files.
export function useMediaLibrary({
  projectMediaItems,
  projectSnapshotRef,
  hydrateProject,
  setStatus,
}: MediaLibraryInputs) {
  const [localMediaOverrides, setLocalMediaOverrides] =
    useState<LocalMediaOverrides>({});
  const localMediaOverridesRef = useRef<LocalMediaOverrides>({});
  const mediaObjectUrlsRef = useRef(new Map<string, string>());

  const mediaItems = useMemo(
    () =>
      projectMediaItems.map((item) => ({
        ...item,
        ...(localMediaOverrides[item.id] ?? {}),
        availability:
          localMediaOverrides[item.id]?.availability ?? item.availability,
      })),
    [localMediaOverrides, projectMediaItems],
  );
  const mediaItemsById = useMemo(
    () => new Map(mediaItems.map((item) => [item.id, item])),
    [mediaItems],
  );
  // Shape ▸ Custom draws its masks from the session's SVG media, LUT
  // grades with its .cube media and Drum Rack pads play its audio media.
  useEffect(() => {
    setShapeImageMedia(mediaItems);
    setLutMedia(mediaItems);
    setDrumSampleMedia(mediaItems);
  }, [mediaItems]);

  const setLocalMediaOverride = useCallback(
    (mediaId: string, patch: LocalMediaOverride) => {
      setLocalMediaOverrides((current) =>
        applyLocalMediaOverride(
          current,
          mediaId,
          patch,
          mediaObjectUrlsRef.current,
        ),
      );
    },
    [],
  );

  const seedLocalMediaItems = useCallback(
    (items: MediaItem[]) => {
      for (const item of items) {
        if (item.previewUrl.startsWith("blob:")) {
          mediaObjectUrlsRef.current.set(item.id, item.previewUrl);
        }
        setLocalMediaOverride(item.id, {
          availability: item.previewUrl ? "ready" : item.availability,
          previewUrl: item.previewUrl || undefined,
          thumbnailUrl: item.thumbnailUrl,
        });
      }
    },
    [setLocalMediaOverride],
  );

  // Caching skips a file rather than failing when browser storage is full, so
  // the user learns the file won't survive a refresh.
  const reportMediaNotCached = useCallback(
    (mediaId: string, blob: Blob, name?: string) => {
      const displayName =
        name ??
        projectSnapshotRef.current.mediaItems.find(
          (candidate) => candidate.id === mediaId,
        )?.name ??
        (blob instanceof File ? blob.name : mediaId);
      logClient("media:cache:skipped", { mediaId, size: blob.size });
      setStatus(
        `${displayName} not cached, browser storage is full; it will need relinking after refresh.`,
      );
    },
    [projectSnapshotRef, setStatus],
  );

  // Re-analyzes `blob` as `existing`, keeping its color, path and In/Out
  // points, and commits what was read, such as file details it lacked.
  const analyzeAdoptedMedia = useCallback(
    async (
      mediaId: string,
      blob: Blob,
      existing: MediaItem,
      previewUrl: string,
    ) => {
      try {
        const analyzed = await analyzeBlobAs(
          mediaId,
          blob,
          existing,
          previewUrl,
        );
        if (!analyzed) {
          return undefined;
        }
        seedLocalMediaItems([analyzed]);
        const shareable = toShareableMediaItem(analyzed);
        hydrateProject((current) => hydrateProjectMedia(current, [shareable]));
        return shareable;
      } catch (error) {
        logClient("media:adopt:analyze:error", {
          mediaId,
          message: errorText(error),
        });
        return undefined;
      }
    },
    [hydrateProject, seedLocalMediaItems],
  );

  const adoptMediaBlob = useCallback(
    async (
      mediaId: string,
      adoptedBlob: Blob,
      options?: AdoptOptions,
    ): Promise<AdoptMediaResult> => {
      const existing = projectSnapshotRef.current.mediaItems.find(
        (item) => item.id === mediaId,
      );
      const blob = withMediaType(
        adoptedBlob,
        existing?.name ?? blobName(adoptedBlob),
      );
      const warning = options?.verify
        ? await verifyAdoptedBlob(
            mediaId,
            blob,
            existing,
            setLocalMediaOverride,
          )
        : undefined;
      await cacheAdoptedBlob(mediaId, blob, reportMediaNotCached);

      const previousPreviewUrl = mediaObjectUrlsRef.current.get(mediaId);
      const previewUrl = URL.createObjectURL(blob);
      mediaObjectUrlsRef.current.set(mediaId, previewUrl);
      setLocalMediaOverride(mediaId, { availability: "ready", previewUrl });
      if (previousPreviewUrl && previousPreviewUrl !== previewUrl) {
        revokeObjectUrl(previousPreviewUrl);
      }

      if (!adoptionAnalyzes(existing, options)) {
        return { previewUrl, warning };
      }
      const analyzed = await analyzeAdoptedMedia(
        mediaId,
        blob,
        existing,
        previewUrl,
      );
      return { previewUrl, warning, ...(analyzed && { analyzed }) };
    },
    [
      analyzeAdoptedMedia,
      projectSnapshotRef,
      reportMediaNotCached,
      setLocalMediaOverride,
    ],
  );

  // Reads the file details of media saved without them that this tab can
  // read, as when the Media drawer shows it. Each item is tried once per tab.
  const backfilledMediaIdsRef = useRef(new Set<string>());
  const backfillMediaDetails = useCallback(
    async (mediaId: string) => {
      const existing = projectSnapshotRef.current.mediaItems.find(
        (item) => item.id === mediaId,
      );
      const local = mediaItemsById.get(mediaId);
      if (
        !existing ||
        !canBackfillDetails(existing, local) ||
        backfilledMediaIdsRef.current.has(mediaId)
      ) {
        return;
      }
      backfilledMediaIdsRef.current.add(mediaId);
      try {
        const blob = await getHarness().readMediaBlob(local);
        await analyzeAdoptedMedia(mediaId, blob, existing, local.previewUrl);
      } catch (error) {
        logClient("media:details:backfill:error", {
          mediaId,
          message: errorText(error),
        });
      }
    },
    [analyzeAdoptedMedia, mediaItemsById, projectSnapshotRef],
  );

  const cacheLocalMediaItems = useCallback(
    async (items: MediaItem[]) => {
      const harness = getHarness();
      await Promise.allSettled(
        items
          .filter((item) => item.previewUrl)
          .map(async (item) => {
            const blob = await harness.readMediaBlob(item);
            const cached = await cacheMediaBlob(item.id, blob);
            if (cached.status === "skipped") {
              reportMediaNotCached(item.id, blob, item.name);
            }
          }),
      );
    },
    [reportMediaNotCached],
  );

  useEffect(() => {
    localMediaOverridesRef.current = localMediaOverrides;
  }, [localMediaOverrides]);

  useEffect(
    () => () => {
      for (const url of mediaObjectUrlsRef.current.values()) {
        revokeObjectUrl(url);
      }
      mediaObjectUrlsRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    const activeIds = new Set(projectMediaItems.map((item) => item.id));
    setLocalMediaOverrides((current) =>
      pruneLocalMediaOverrides(current, activeIds, mediaObjectUrlsRef.current),
    );
  }, [projectMediaItems]);

  // Media whose cached copy the storage dialog removed while it was loaded
  // from that copy can no longer be read, so it goes offline for relinking.
  // Media imported in this tab keeps playing, but the status warns that it
  // will be offline after a reload.
  const handleMediaStorageCleared = useCallback(
    ({ invalidated, uncached }: RemovedMedia, clearedCount: number) => {
      for (const mediaId of invalidated) {
        revokeMediaUrl(mediaObjectUrlsRef.current, mediaId);
      }
      if (invalidated.length) {
        setLocalMediaOverrides((current) =>
          clearedMediaOverrides(current, invalidated),
        );
      }
      setStatus(
        storageClearedStatus(clearedCount, invalidated.length, uncached.length),
      );
    },
    [setStatus],
  );

  return {
    mediaItems,
    mediaItemsById,
    localMediaOverridesRef,
    setLocalMediaOverride,
    seedLocalMediaItems,
    reportMediaNotCached,
    adoptMediaBlob,
    backfillMediaDetails,
    cacheLocalMediaItems,
    handleMediaStorageCleared,
  };
}
