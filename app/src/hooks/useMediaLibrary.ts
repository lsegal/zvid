import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LOCATE_OFFLINE_MEDIA_HINT,
  PALETTE,
  RELINK_DURATION_TOLERANCE_SECONDS,
} from "../app/constants.ts";
import {
  hydrateProjectMedia,
  mediaFrameRate,
  patchProjectState,
} from "../app/session-project.ts";
import type {
  AdoptMediaResult,
  LocalMediaOverride,
  ProjectState,
  SourceTrackDropTarget,
} from "../app/types.ts";
import { logClient, pluralize } from "../app/util.ts";
import { setDrumSampleMedia } from "../fx/effects/drum-rack/drum-media.ts";
import { setLutMedia } from "../fx/effects/lut/lut-media.ts";
import { setShapeImageMedia } from "../fx/effects/shape/custom-mask.ts";
import { getHarness } from "../harness";
import {
  describeEffectMediaImport,
  inferMediaKind,
  isEffectMedia,
  type MediaItem,
  type MediaProbeResult,
  probeMediaBlob,
  rejectMalformedLuts,
  toShareableMediaItem,
  withMediaType,
} from "../media";
import { cacheMediaBlob } from "../media-cache";
import { hasMediaDetails } from "../media-details.ts";
import {
  createMediaRelinker,
  type MediaRelinkCandidate,
} from "../media-relink";
import { adoptedMediaFormatNotes } from "../app/media-session-format.ts";
import { revokeObjectUrl } from "../object-url-retention.ts";
import {
  matchOfflineMedia,
  type OfflineMediaEntry,
  type RelinkReport,
} from "../relink";
import { addMediaToSourceTrack } from "../source-track-media.ts";

type ProjectUpdater = (current: ProjectState) => ProjectState;

export type MediaLibraryInputs = {
  projectMediaItems: MediaItem[];
  projectSnapshotRef: { current: ProjectState };
  hydrateProject: (updater: ProjectUpdater) => void;
  setStatus: (status: string) => void;
};

// The session's media as this tab sees it: the project's items with the
// object URLs and availability this tab resolved for them, and the calls
// that load, cache and adopt their files.
export function useMediaLibrary({
  projectMediaItems,
  projectSnapshotRef,
  hydrateProject,
  setStatus,
}: MediaLibraryInputs) {
  const [localMediaOverrides, setLocalMediaOverrides] = useState<
    Record<string, LocalMediaOverride>
  >({});
  const localMediaOverridesRef = useRef<Record<string, LocalMediaOverride>>({});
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
      setLocalMediaOverrides((current) => {
        const previous = current[mediaId];
        const nextPreviewUrl = patch.previewUrl ?? previous?.previewUrl;
        const previousPreviewUrl = previous?.previewUrl;

        if (
          previousPreviewUrl &&
          previousPreviewUrl !== nextPreviewUrl &&
          mediaObjectUrlsRef.current.get(mediaId) === previousPreviewUrl
        ) {
          revokeObjectUrl(previousPreviewUrl);
          mediaObjectUrlsRef.current.delete(mediaId);
        }

        const next = {
          ...previous,
          ...patch,
        };
        if (next.availability === "ready") {
          delete next.lastError;
        }

        if (!next.previewUrl && !next.thumbnailUrl && !next.availability) {
          const rest = { ...current };
          delete rest[mediaId];
          return rest;
        }

        return {
          ...current,
          [mediaId]: next,
        };
      });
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
        const [result] = await getHarness().analyzeMedia(
          {
            kind: "files",
            files: [new File([blob], existing.name, { type: blob.type })],
          },
          PALETTE,
          0,
        );
        if (!result) {
          return undefined;
        }

        if (
          result.previewUrl.startsWith("blob:") &&
          result.previewUrl !== previewUrl
        ) {
          revokeObjectUrl(result.previewUrl);
        }
        const analyzed: MediaItem = {
          ...result,
          id: mediaId,
          color: existing.color,
          accent: existing.accent,
          sourcePath: existing.sourcePath ?? result.sourcePath,
          // The analyzed copy of a cached blob was modified just now.
          lastModified:
            blob instanceof File ? blob.lastModified : existing.lastModified,
          previewUrl,
        };
        seedLocalMediaItems([analyzed]);
        const shareable = toShareableMediaItem(analyzed);
        hydrateProject((current) => hydrateProjectMedia(current, [shareable]));
        return shareable;
      } catch (error) {
        logClient("media:adopt:analyze:error", {
          mediaId,
          message: error instanceof Error ? error.message : String(error),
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
      options?: { analyze?: boolean; verify?: boolean },
    ): Promise<AdoptMediaResult> => {
      const existing = projectSnapshotRef.current.mediaItems.find(
        (item) => item.id === mediaId,
      );
      const blob = withMediaType(
        adoptedBlob,
        existing?.name ?? (adoptedBlob instanceof File ? adoptedBlob.name : ""),
      );

      let warning: string | undefined;
      if (options?.verify) {
        const kind =
          existing?.kind ??
          inferMediaKind(blob instanceof File ? blob.name : "");
        let probed: MediaProbeResult;
        try {
          probed = await probeMediaBlob(blob, kind);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          setLocalMediaOverride(mediaId, {
            availability: "offline",
            lastError: message,
          });
          logClient("media:adopt:verify:error", { mediaId, message });
          throw error;
        }

        if (
          existing &&
          existing.durationSeconds > 0 &&
          probed.durationSeconds > 0 &&
          Math.abs(probed.durationSeconds - existing.durationSeconds) >
            RELINK_DURATION_TOLERANCE_SECONDS
        ) {
          warning = `Duration differs from the original (${probed.durationSeconds.toFixed(1)}s vs ${existing.durationSeconds.toFixed(1)}s)`;
          logClient("media:adopt:verify:warning", { mediaId, warning });
        }
      }

      try {
        const cached = await cacheMediaBlob(mediaId, blob);
        if (cached.status === "skipped") {
          reportMediaNotCached(mediaId, blob);
        }
      } catch (error) {
        logClient("media:adopt:cache:error", {
          mediaId,
          message: error instanceof Error ? error.message : String(error),
        });
      }

      const previousPreviewUrl = mediaObjectUrlsRef.current.get(mediaId);
      const previewUrl = URL.createObjectURL(blob);
      mediaObjectUrlsRef.current.set(mediaId, previewUrl);
      setLocalMediaOverride(mediaId, { availability: "ready", previewUrl });
      if (previousPreviewUrl && previousPreviewUrl !== previewUrl) {
        revokeObjectUrl(previousPreviewUrl);
      }

      // Media saved before its file details were read gets them now.
      if (
        !existing ||
        !(
          options?.analyze ||
          existing.durationSeconds === 0 ||
          !hasMediaDetails(existing)
        )
      ) {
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
        !local?.previewUrl ||
        local.availability !== "ready" ||
        hasMediaDetails(existing) ||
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
          message: error instanceof Error ? error.message : String(error),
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
    setLocalMediaOverrides((current) => {
      let changed = false;
      const next: Record<string, LocalMediaOverride> = {};
      for (const [mediaId, override] of Object.entries(current)) {
        if (!activeIds.has(mediaId)) {
          const previewUrl = mediaObjectUrlsRef.current.get(mediaId);
          if (previewUrl) {
            revokeObjectUrl(previewUrl);
            mediaObjectUrlsRef.current.delete(mediaId);
          }
          changed = true;
          continue;
        }

        next[mediaId] = override;
      }

      return changed ? next : current;
    });
  }, [projectMediaItems]);

  // Media whose cached copy the storage dialog removed while it was loaded
  // from that copy can no longer be read, so it goes offline for relinking.
  const handleMediaStorageCleared = useCallback(
    (invalidatedIds: string[], clearedCount: number) => {
      for (const mediaId of invalidatedIds) {
        const previewUrl = mediaObjectUrlsRef.current.get(mediaId);
        if (previewUrl) {
          revokeObjectUrl(previewUrl);
          mediaObjectUrlsRef.current.delete(mediaId);
        }
      }
      if (invalidatedIds.length) {
        setLocalMediaOverrides((current) => {
          const next = { ...current };
          for (const mediaId of invalidatedIds) {
            next[mediaId] = {
              availability: "offline",
              lastError: "Its cached copy was cleared",
            };
          }
          return next;
        });
      }
      setStatus(
        `Cleared ${pluralize(clearedCount, "cached media file")}.${
          invalidatedIds.length
            ? ` ${pluralize(invalidatedIds.length, "file")} in this session went offline. ${LOCATE_OFFLINE_MEDIA_HINT}`
            : ""
        }`,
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

export type MediaLibraryCommandsInputs = {
  projectMediaItems: MediaItem[];
  projectSnapshotRef: { current: ProjectState };
  refuseReadOnlyEdit: () => boolean;
  commitProjectChange: (label: string, updater: ProjectUpdater) => void;
  seedLocalMediaItems: (items: MediaItem[]) => void;
  cacheLocalMediaItems: (items: MediaItem[]) => Promise<void>;
  setSourceTracksCollapsed: (collapsed: boolean) => void;
  offlineMedia: OfflineMediaEntry[];
  mediaItemsById: Map<string, MediaItem>;
  adoptMediaBlob: (
    mediaId: string,
    blob: Blob,
    options?: { analyze?: boolean; verify?: boolean },
  ) => Promise<AdoptMediaResult>;
  setStatus: (status: string) => void;
};

export type MediaImportResult = { imported: MediaItem[]; error?: string };

// Importing dropped media into source tracks or the Media drawer and
// relinking offline media.
// They use the offline media state useMediaStatus derives after
// useMediaLibrary, so useMediaImport calls this hook after it.
export function useMediaLibraryCommands({
  projectMediaItems,
  projectSnapshotRef,
  refuseReadOnlyEdit,
  commitProjectChange,
  seedLocalMediaItems,
  cacheLocalMediaItems,
  setSourceTracksCollapsed,
  offlineMedia,
  mediaItemsById,
  adoptMediaBlob,
  setStatus,
}: MediaLibraryCommandsInputs) {
  const [relinkingMediaIds, setRelinkingMediaIds] = useState<
    ReadonlySet<string>
  >(() => new Set());

  // Resolves to the media it imported, or what stopped it.
  const importMediaIntoSourceTrack = useCallback(
    async (
      files: File[],
      target: SourceTrackDropTarget,
    ): Promise<MediaImportResult> => {
      if (refuseReadOnlyEdit()) {
        return { imported: [], error: "This tab is read-only." };
      }

      const harness = getHarness();

      try {
        setStatus(
          `Analyzing ${pluralize(files.length, "dropped media file")}...`,
        );
        const { accepted: analyzed, message: rejected } = rejectMalformedLuts(
          await harness.analyzeMedia(
            {
              kind: "files",
              files,
            },
            PALETTE,
            projectMediaItems.length,
          ),
        );
        if (!analyzed.length) {
          setStatus(rejected ?? "No media imported.");
          return { imported: [], error: rejected ?? "No media imported." };
        }
        const sharedAnalyzed = analyzed.map((item) =>
          toShareableMediaItem(item),
        );
        // LUTs go to the Media drawer only; they make no clips.
        const clipMedia = analyzed.filter((item) => !isEffectMedia(item));

        commitProjectChange("Drop media into source tracks", (current) => {
          const placed = addMediaToSourceTrack(current, analyzed, target);
          const patch: Partial<ProjectState> = {
            mediaItems: [...current.mediaItems, ...sharedAnalyzed],
            ...placed,
          };
          if (
            !current.sessionName &&
            !current.mediaItems.length &&
            !current.sourceTracks.length &&
            !current.sourceSpans.length &&
            !current.clips.length
          ) {
            const sizedMedia = clipMedia.find(
              (item) => item.width && item.height,
            );
            if (sizedMedia?.width && sizedMedia.height) {
              patch.canvasWidth = Math.max(320, sizedMedia.width);
              patch.canvasHeight = Math.max(320, sizedMedia.height);
            }
            const fps = mediaFrameRate(clipMedia);
            if (fps) {
              patch.fps = fps;
            }
          }

          return patchProjectState(current, patch);
        });

        seedLocalMediaItems(analyzed);
        void cacheLocalMediaItems(analyzed);
        if (!clipMedia.length) {
          setStatus(
            [describeEffectMediaImport(analyzed), rejected]
              .filter(Boolean)
              .join(" "),
          );
          return { imported: analyzed };
        }
        // Reveal the dropped media, even when it landed on a collapsed header.
        setSourceTracksCollapsed(false);
        setStatus(
          `Dropped ${pluralize(clipMedia.length, "media file")} into ${
            target.kind === "track"
              ? "the selected source track"
              : "a new source track"
          }.${rejected ? ` ${rejected}` : ""}`,
        );
        return { imported: analyzed };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatus(`Dropped media import failed: ${message}`);
        return { imported: [], error: `Media import failed: ${message}` };
      }
    },
    [
      cacheLocalMediaItems,
      commitProjectChange,
      projectMediaItems.length,
      refuseReadOnlyEdit,
      seedLocalMediaItems,
      setSourceTracksCollapsed,
      setStatus,
    ],
  );

  // Files dropped on the Media drawer only link their media; they make no
  // clips.
  const importMediaIntoBin = useCallback(
    async (files: File[]) => {
      if (refuseReadOnlyEdit()) {
        return;
      }

      try {
        setStatus(
          `Analyzing ${pluralize(files.length, "dropped media file")}...`,
        );
        const { accepted: analyzed, message: rejected } = rejectMalformedLuts(
          await getHarness().analyzeMedia(
            { kind: "files", files },
            PALETTE,
            projectMediaItems.length,
          ),
        );
        if (!analyzed.length) {
          setStatus(rejected ?? "No media imported.");
          return;
        }
        const sharedAnalyzed = analyzed.map((item) =>
          toShareableMediaItem(item),
        );
        commitProjectChange("Drop media into the Media drawer", (current) =>
          patchProjectState(current, {
            mediaItems: [...current.mediaItems, ...sharedAnalyzed],
          }),
        );
        seedLocalMediaItems(analyzed);
        void cacheLocalMediaItems(analyzed);
        setStatus(
          [`Imported ${pluralize(analyzed.length, "media file")}.`, rejected]
            .filter(Boolean)
            .join(" "),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatus(`Dropped media import failed: ${message}`);
      }
    },
    [
      cacheLocalMediaItems,
      commitProjectChange,
      projectMediaItems.length,
      refuseReadOnlyEdit,
      seedLocalMediaItems,
      setStatus,
    ],
  );

  // Media dragged from the Media drawer is already in the project, so its
  // clips reuse the media items, pre-trimmed to their In/Out points.
  const placeMediaInSourceTrack = useCallback(
    (mediaIds: string[], target: SourceTrackDropTarget) => {
      if (refuseReadOnlyEdit()) {
        return;
      }

      const ids = new Set(mediaIds);
      const count = projectMediaItems.filter((item) => ids.has(item.id)).length;
      if (!count) {
        setStatus("The dragged media is no longer in this session.");
        return;
      }

      commitProjectChange("Add media to source track", (current) => {
        const byId = new Map(current.mediaItems.map((item) => [item.id, item]));
        const items = mediaIds.flatMap((id) => byId.get(id) ?? []);
        return items.length
          ? patchProjectState(
              current,
              addMediaToSourceTrack(current, items, target),
            )
          : current;
      });
      setSourceTracksCollapsed(false);
      setStatus(
        `Added ${pluralize(count, "media clip")} to ${
          target.kind === "track" ? "the source track" : "a new source track"
        }.`,
      );
    },
    [
      commitProjectChange,
      projectMediaItems,
      refuseReadOnlyEdit,
      setSourceTracksCollapsed,
      setStatus,
    ],
  );

  // Rows show a spinner from the moment a batch starts until their own file
  // has been verified and adopted, so progress is visible item by item.
  // Collects what reading each linked file found into `analyzed`.
  function createOfflineMediaRelinker(analyzed: MediaItem[]) {
    return createMediaRelinker({
      offlineMedia,
      mediaItemsById,
      adoptMediaBlob: async (mediaId, blob, options) => {
        try {
          const result = await adoptMediaBlob(mediaId, blob, options);
          if (result.analyzed) {
            analyzed.push(result.analyzed);
          }
          return result;
        } finally {
          updateRelinkingMediaIds([mediaId], false);
        }
      },
      log: logClient,
    });
  }

  function updateRelinkingMediaIds(ids: string[], relinking: boolean) {
    setRelinkingMediaIds((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (relinking) {
          next.add(id);
        } else {
          next.delete(id);
        }
      }
      return next;
    });
  }

  // Links offline media with `relink` and reports it, replacing a status
  // that still says the session's media is offline. Linked takes that set a
  // pending canvas add the note an import gives when their sizes differ.
  async function relinkAndReport(
    relink: (
      relinker: ReturnType<typeof createOfflineMediaRelinker>,
    ) => Promise<RelinkReport>,
  ) {
    const before = projectSnapshotRef.current;
    const analyzed: MediaItem[] = [];
    const report = await relink(createOfflineMediaRelinker(analyzed));
    const linked = report.outcomes.filter(
      (outcome) => outcome.status === "linked",
    ).length;
    if (!linked) {
      return report;
    }

    const notes = adoptedMediaFormatNotes(
      before,
      hydrateProjectMedia(before, analyzed),
    );
    setStatus(
      [
        `Linked ${pluralize(linked, "media file")}.`,
        report.remainingOffline > 0
          ? `${pluralize(report.remainingOffline, "media file")} still offline.`
          : "All media is online.",
        ...notes,
      ].join(" "),
    );
    return report;
  }

  async function relinkOfflineMedia(candidates: MediaRelinkCandidate[]) {
    const { matches } = matchOfflineMedia(
      offlineMedia.map((entry) => entry.item),
      candidates,
    );
    const ids = matches.map(({ item }) => item.id);
    updateRelinkingMediaIds(ids, true);
    try {
      return await relinkAndReport((relinker) =>
        relinker.relinkMedia(candidates),
      );
    } finally {
      updateRelinkingMediaIds(ids, false);
    }
  }

  async function relinkOfflineMediaItem(
    itemId: string,
    candidate: MediaRelinkCandidate,
  ) {
    updateRelinkingMediaIds([itemId], true);
    try {
      return await relinkAndReport((relinker) =>
        relinker.relinkMediaItem(itemId, candidate),
      );
    } finally {
      updateRelinkingMediaIds([itemId], false);
    }
  }

  return {
    importMediaIntoSourceTrack,
    importMediaIntoBin,
    placeMediaInSourceTrack,
    relinkingMediaIds,
    relinkOfflineMedia,
    relinkOfflineMediaItem,
  };
}
