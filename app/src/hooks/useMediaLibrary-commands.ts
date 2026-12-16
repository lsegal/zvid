import { useCallback } from "react";
import { patchProjectState } from "../app/session-project.ts";
import type { ProjectState, SourceTrackDropTarget } from "../app/types.ts";
import { pluralize } from "../app/util.ts";
import { type MediaItem, toShareableMediaItem } from "../media";
import { addMediaToSourceTrack } from "../source-track-media.ts";
import {
  analyzeDroppedFiles,
  analyzingStatus,
  dropIntoSourceTrack,
  makesClips,
  sourceTrackDropStatus,
} from "./useMediaLibrary-import.ts";
import { errorText } from "./useMediaLibrary-overrides.ts";
import {
  type MediaRelinkInputs,
  useMediaRelinking,
} from "./useMediaLibrary-relink.ts";

type ProjectUpdater = (current: ProjectState) => ProjectState;

export type MediaLibraryCommandsInputs = MediaRelinkInputs & {
  projectMediaItems: MediaItem[];
  refuseReadOnlyEdit: () => boolean;
  commitProjectChange: (label: string, updater: ProjectUpdater) => void;
  seedLocalMediaItems: (items: MediaItem[]) => void;
  cacheLocalMediaItems: (items: MediaItem[]) => Promise<void>;
  setSourceTracksCollapsed: (collapsed: boolean) => void;
};

export type MediaImportResult = { imported: MediaItem[]; error?: string };

const NO_MEDIA_IMPORTED = "No media imported.";

// Importing dropped media into source tracks or the Media drawer and
// relinking offline media.
// They use the offline media state useMediaStatus derives after
// useMediaLibrary, so useMediaImport calls this hook after it.
export function useMediaLibraryCommands({
  projectMediaItems,
  refuseReadOnlyEdit,
  commitProjectChange,
  seedLocalMediaItems,
  cacheLocalMediaItems,
  setSourceTracksCollapsed,
  ...relinkInputs
}: MediaLibraryCommandsInputs) {
  const { setStatus } = relinkInputs;
  const mediaCount = projectMediaItems.length;

  // Seeds and caches media just added to the project.
  const keepImported = useCallback(
    (analyzed: MediaItem[]) => {
      seedLocalMediaItems(analyzed);
      void cacheLocalMediaItems(analyzed);
    },
    [cacheLocalMediaItems, seedLocalMediaItems],
  );

  // Resolves to the media it imported, or what stopped it.
  const importMediaIntoSourceTrack = useCallback(
    async (
      files: File[],
      target: SourceTrackDropTarget,
    ): Promise<MediaImportResult> => {
      if (refuseReadOnlyEdit()) {
        return { imported: [], error: "This tab is read-only." };
      }
      try {
        setStatus(analyzingStatus(files));
        const { accepted: analyzed, message: rejected } =
          await analyzeDroppedFiles(files, mediaCount);
        if (!analyzed.length) {
          setStatus(rejected ?? NO_MEDIA_IMPORTED);
          return { imported: [], error: rejected ?? NO_MEDIA_IMPORTED };
        }
        commitProjectChange("Drop media into source tracks", (current) =>
          dropIntoSourceTrack(current, analyzed, target),
        );
        keepImported(analyzed);
        if (analyzed.some(makesClips)) {
          // Reveal the dropped media, even when it landed on a collapsed
          // header.
          setSourceTracksCollapsed(false);
        }
        setStatus(sourceTrackDropStatus(analyzed, target, rejected));
        return { imported: analyzed };
      } catch (error) {
        const message = errorText(error);
        setStatus(`Dropped media import failed: ${message}`);
        return { imported: [], error: `Media import failed: ${message}` };
      }
    },
    [
      commitProjectChange,
      keepImported,
      mediaCount,
      refuseReadOnlyEdit,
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
        setStatus(analyzingStatus(files));
        const { accepted: analyzed, message: rejected } =
          await analyzeDroppedFiles(files, mediaCount);
        if (!analyzed.length) {
          setStatus(rejected ?? NO_MEDIA_IMPORTED);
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
        keepImported(analyzed);
        setStatus(
          [`Imported ${pluralize(analyzed.length, "media file")}.`, rejected]
            .filter(Boolean)
            .join(" "),
        );
      } catch (error) {
        setStatus(`Dropped media import failed: ${errorText(error)}`);
      }
    },
    [
      commitProjectChange,
      keepImported,
      mediaCount,
      refuseReadOnlyEdit,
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
      const destination =
        target.kind === "track" ? "the source track" : "a new source track";
      setStatus(`Added ${pluralize(count, "media clip")} to ${destination}.`);
    },
    [
      commitProjectChange,
      projectMediaItems,
      refuseReadOnlyEdit,
      setSourceTracksCollapsed,
      setStatus,
    ],
  );

  return {
    importMediaIntoSourceTrack,
    importMediaIntoBin,
    placeMediaInSourceTrack,
    ...useMediaRelinking(relinkInputs),
  };
}
