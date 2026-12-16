import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { SOURCE_TRACK_DRAG_CLEAR_DELAY_MS } from "../app/constants.ts";
import type { SourceTrackDropTarget } from "../app/types.ts";
import type { MediaItem } from "../media";
import type { MediaDrawerState } from "./useMediaDrawer.ts";
import {
  describeSourceTrackDragOverflow,
  describeSourceTrackDragPreview,
  releasePreviewThumbnail,
} from "./useSourceTrackDrop-preview.ts";
import { useSourceTrackDragPreviewState } from "./useSourceTrackDrop-preview-state.ts";
import { useSourceTrackWindowDrop } from "./useSourceTrackDrop-window.ts";

export type SourceTrackDropInputs = {
  mediaItems: MediaItem[];
  // Sizes the preview of a dropped image, whose clip is a bar long.
  bpm: number;
  appShellRef: RefObject<HTMLDivElement | null>;
  timelineScrollRef: RefObject<HTMLDivElement | null>;
  labelWidth: number;
  quarterPx: number;
  snapUnit: number;
  snapEnabled: boolean;
  importMediaIntoSourceTrack: (
    files: File[],
    target: SourceTrackDropTarget,
  ) => Promise<unknown>;
  placeMediaInSourceTrack: (
    mediaIds: string[],
    target: SourceTrackDropTarget,
  ) => void;
  // Media files dropped on the Media drawer go into the session without
  // clips.
  importMediaIntoBin: (files: File[]) => Promise<unknown>;
  mediaDrawer: Pick<MediaDrawerState, "showMediaView" | "setIsDropTarget">;
  setStatus: (status: string) => void;
};

// Dragging media files, or media from the Media drawer, over the source
// tracks: the track under the pointer, the snapped timeline position under it
// where the media will start, the preview card of the dragged media, and
// importing or placing it on drop. One window-level listener serves every
// source track drop target, and the Media drawer, which a drag left of the
// timeline springs open and which takes media files without making clips.
export function useSourceTrackDrop({
  mediaItems,
  bpm,
  mediaDrawer,
  ...dropInputs
}: SourceTrackDropInputs) {
  const { showMediaView, setIsDropTarget: setIsMediaBinDropTarget } =
    mediaDrawer;
  // Media is dragged over the app, whether or not over a drop target.
  const [isSourceTrackFileDragActive, setIsSourceTrackFileDragActive] =
    useState(false);
  const [sourceTrackDragTarget, setSourceTrackDragTarget] =
    useState<SourceTrackDropTarget | null>(null);
  const sourceTrackDragHideTimeoutRef = useRef<number | null>(null);
  const {
    sourceTrackDragPreview,
    sourceTrackDragPreviewRef,
    sourceTrackDragThumbnails,
    clearSourceTrackDragPreview,
    ensureSourceTrackDragPreview,
    showMediaDragPreview,
    showPendingSourceTrackDragPreview,
  } = useSourceTrackDragPreviewState(mediaItems, bpm);

  const sourceTrackDragPreviewDetail = describeSourceTrackDragPreview(
    sourceTrackDragPreview,
  );
  const sourceTrackDragPreviewOverflow = describeSourceTrackDragOverflow(
    sourceTrackDragPreview,
  );
  const isNewSourceTrackDropTarget =
    sourceTrackDragTarget?.kind === "new-track";

  const clearSourceTrackDragState = useCallback(() => {
    if (sourceTrackDragHideTimeoutRef.current !== null) {
      window.clearTimeout(sourceTrackDragHideTimeoutRef.current);
      sourceTrackDragHideTimeoutRef.current = null;
    }

    setSourceTrackDragTarget(null);
    setIsSourceTrackFileDragActive(false);
    setIsMediaBinDropTarget(false);
    clearSourceTrackDragPreview();
  }, [clearSourceTrackDragPreview, setIsMediaBinDropTarget]);

  const scheduleSourceTrackDragClear = useCallback(() => {
    if (sourceTrackDragHideTimeoutRef.current !== null) {
      window.clearTimeout(sourceTrackDragHideTimeoutRef.current);
    }

    sourceTrackDragHideTimeoutRef.current = window.setTimeout(() => {
      sourceTrackDragHideTimeoutRef.current = null;
      clearSourceTrackDragState();
    }, SOURCE_TRACK_DRAG_CLEAR_DELAY_MS);
  }, [clearSourceTrackDragState]);

  useSourceTrackWindowDrop({
    ...dropInputs,
    showMediaView,
    setIsMediaBinDropTarget,
    setSourceTrackDragTarget,
    setIsSourceTrackFileDragActive,
    hideTimeoutRef: sourceTrackDragHideTimeoutRef,
    clearSourceTrackDragState,
    scheduleSourceTrackDragClear,
    ensureSourceTrackDragPreview,
    showMediaDragPreview,
    showPendingSourceTrackDragPreview,
  });

  useEffect(
    () => () => {
      if (sourceTrackDragHideTimeoutRef.current !== null) {
        window.clearTimeout(sourceTrackDragHideTimeoutRef.current);
      }

      releasePreviewThumbnail(sourceTrackDragPreviewRef.current);
    },
    [sourceTrackDragPreviewRef],
  );

  // Memoized so the source track rows that take it don't re-render with
  // the app.
  return useMemo(
    () => ({
      sourceTrackDragTarget,
      sourceTrackDragPreview,
      isSourceTrackFileDragActive,
      sourceTrackDragPreviewDetail,
      sourceTrackDragPreviewOverflow,
      sourceTrackDragThumbnails,
      isNewSourceTrackDropTarget,
      clearSourceTrackDragState,
    }),
    [
      clearSourceTrackDragState,
      isNewSourceTrackDropTarget,
      isSourceTrackFileDragActive,
      sourceTrackDragPreview,
      sourceTrackDragPreviewDetail,
      sourceTrackDragPreviewOverflow,
      sourceTrackDragTarget,
      sourceTrackDragThumbnails,
    ],
  );
}
