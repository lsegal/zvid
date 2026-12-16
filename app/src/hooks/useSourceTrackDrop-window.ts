import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
} from "react";
import { getDropStartQ, getTimelinePointerX } from "../app/timeline-math.ts";
import type { SourceTrackDropTarget } from "../app/types.ts";
import {
  getDraggedMediaFiles,
  getSourceTrackDragState,
  getSourceTrackDropTarget,
  hasDraggedFileData,
} from "../app/util.ts";
import { endMediaDrag, getDraggedMediaIds, isMediaDrag } from "../media-drag";
import {
  isMediaBinDropTarget,
  isMediaDrawerSpringTarget,
} from "../media-drawer-drop.ts";
import { isSameDropTarget } from "./useSourceTrackDrop-preview.ts";

export type SourceTrackWindowDropInputs = {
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
  importMediaIntoBin: (files: File[]) => Promise<unknown>;
  setStatus: (status: string) => void;
  showMediaView: () => void;
  setIsMediaBinDropTarget: (isDropTarget: boolean) => void;
  setSourceTrackDragTarget: Dispatch<
    SetStateAction<SourceTrackDropTarget | null>
  >;
  setIsSourceTrackFileDragActive: (active: boolean) => void;
  // The pending clear a drag outside the app scheduled.
  hideTimeoutRef: { current: number | null };
  clearSourceTrackDragState: () => void;
  scheduleSourceTrackDragClear: () => void;
  ensureSourceTrackDragPreview: (files: File[]) => void;
  showMediaDragPreview: (mediaIds: string[]) => void;
  showPendingSourceTrackDragPreview: (fileCount: number) => void;
};

type WindowDropContext = SourceTrackWindowDropInputs & {
  appShell: HTMLDivElement;
};

function isWithinAppShell(appShell: HTMLElement, event: DragEvent) {
  const bounds = appShell.getBoundingClientRect();
  return (
    event.clientX >= bounds.left &&
    event.clientX <= bounds.right &&
    event.clientY >= bounds.top &&
    event.clientY <= bounds.bottom
  );
}

// The snapped timeline position under the pointer; Shift skips snapping as
// it does when moving a clip.
function getPointerDropTarget(ctx: WindowDropContext, event: DragEvent) {
  const timelineScroll = ctx.timelineScrollRef.current;
  const startQ = timelineScroll
    ? getDropStartQ(
        getTimelinePointerX(timelineScroll, event.clientX),
        timelineScroll.scrollLeft,
        ctx.labelWidth,
        ctx.quarterPx,
        ctx.snapUnit,
        ctx.snapEnabled && !event.shiftKey,
      )
    : undefined;
  return getSourceTrackDropTarget(event.target, startQ);
}

function showDropTarget(
  ctx: WindowDropContext,
  target: SourceTrackDropTarget | null,
) {
  ctx.setSourceTrackDragTarget((current) =>
    isSameDropTarget(current, target) ? current : target,
  );
  ctx.setIsSourceTrackFileDragActive(true);
}

// Media from the Media drawer only goes on source tracks: over the Audio
// row or the layers it has no drop target.
function handleWindowDrag(ctx: WindowDropContext, event: DragEvent) {
  const mediaDrag = isMediaDrag(event.dataTransfer);
  if (!mediaDrag && !hasDraggedFileData(event.dataTransfer)) {
    return;
  }

  if (!isWithinAppShell(ctx.appShell, event)) {
    ctx.scheduleSourceTrackDragClear();
    return;
  }

  // Keep the browser from opening files dropped anywhere in the app, and
  // let drop fire on every source track drop target.
  event.preventDefault();
  event.stopPropagation();
  const target = getPointerDropTarget(ctx, event);
  const dragState = mediaDrag
    ? null
    : getSourceTrackDragState(event.dataTransfer);
  const accepted = mediaDrag || dragState?.kind === "accept";
  if (
    accepted &&
    isMediaDrawerSpringTarget(
      event.target,
      event.clientX,
      event.clientY,
      ctx.timelineScrollRef.current?.getBoundingClientRect(),
    )
  ) {
    ctx.showMediaView();
  }
  // Media from the drawer is already in it.
  const binTarget =
    !mediaDrag && accepted && isMediaBinDropTarget(event.target);
  ctx.setIsMediaBinDropTarget(binTarget);
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = target || binTarget ? "copy" : "none";
  }

  if (ctx.hideTimeoutRef.current !== null) {
    window.clearTimeout(ctx.hideTimeoutRef.current);
    ctx.hideTimeoutRef.current = null;
  }

  if (mediaDrag) {
    showDropTarget(ctx, target);
    ctx.showMediaDragPreview(getDraggedMediaIds(event.dataTransfer));
    return;
  }

  if (dragState?.kind !== "accept") {
    ctx.setSourceTrackDragTarget(null);
    ctx.setIsSourceTrackFileDragActive(false);
    return;
  }

  showDropTarget(ctx, target);
  const files = getDraggedMediaFiles(event.dataTransfer);
  if (files.length) {
    ctx.ensureSourceTrackDragPreview(files);
  } else {
    ctx.showPendingSourceTrackDragPreview(dragState.fileCount);
  }
}

// Media files dropped on the Media drawer go into the session without clips.
function dropOnMediaBin(ctx: WindowDropContext, event: DragEvent) {
  const files = getDraggedMediaFiles(event.dataTransfer);
  if (files.length) {
    void ctx.importMediaIntoBin(files);
  } else {
    ctx.setStatus(
      "Only audio, video and image files can be dropped on the Media drawer.",
    );
  }
}

function dropOnSourceTrack(
  ctx: WindowDropContext,
  event: DragEvent,
  mediaDrag: boolean,
) {
  const target = getPointerDropTarget(ctx, event);
  if (!target) {
    return;
  }

  if (mediaDrag) {
    const mediaIds = getDraggedMediaIds(event.dataTransfer);
    endMediaDrag();
    if (mediaIds.length) {
      ctx.placeMediaInSourceTrack(mediaIds, target);
    }
    return;
  }

  const files = getDraggedMediaFiles(event.dataTransfer);
  if (!files.length) {
    ctx.setStatus(
      "Only audio and video files can be dropped on source tracks.",
    );
    return;
  }

  void ctx.importMediaIntoSourceTrack(files, target);
}

function handleWindowDrop(ctx: WindowDropContext, event: DragEvent) {
  const mediaDrag = isMediaDrag(event.dataTransfer);
  if (!mediaDrag && !hasDraggedFileData(event.dataTransfer)) {
    return;
  }

  if (!isWithinAppShell(ctx.appShell, event)) {
    ctx.clearSourceTrackDragState();
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  ctx.clearSourceTrackDragState();
  if (!mediaDrag && isMediaBinDropTarget(event.target)) {
    dropOnMediaBin(ctx, event);
    return;
  }
  dropOnSourceTrack(ctx, event, mediaDrag);
}

function handleWindowDragLeave(ctx: WindowDropContext, event: DragEvent) {
  if (
    !hasDraggedFileData(event.dataTransfer) &&
    !isMediaDrag(event.dataTransfer)
  ) {
    return;
  }

  const leavingWindow =
    event.clientX <= 0 ||
    event.clientY <= 0 ||
    event.clientX >= window.innerWidth ||
    event.clientY >= window.innerHeight;
  if (leavingWindow) {
    event.stopPropagation();
    ctx.scheduleSourceTrackDragClear();
  }
}

// A Media drawer drag that ends without a drop here (Escape, or a drop
// outside the app) only tells its source.
function handleWindowDragEnd(ctx: WindowDropContext, event: DragEvent) {
  if (isMediaDrag(event.dataTransfer)) {
    endMediaDrag();
    ctx.clearSourceTrackDragState();
  }
}

// One window-level listener, capturing, serves every source track drop
// target and the Media drawer.
export function useSourceTrackWindowDrop({
  appShellRef,
  timelineScrollRef,
  labelWidth,
  quarterPx,
  snapUnit,
  snapEnabled,
  importMediaIntoSourceTrack,
  placeMediaInSourceTrack,
  importMediaIntoBin,
  setStatus,
  showMediaView,
  setIsMediaBinDropTarget,
  setSourceTrackDragTarget,
  setIsSourceTrackFileDragActive,
  hideTimeoutRef,
  clearSourceTrackDragState,
  scheduleSourceTrackDragClear,
  ensureSourceTrackDragPreview,
  showMediaDragPreview,
  showPendingSourceTrackDragPreview,
}: SourceTrackWindowDropInputs) {
  useEffect(() => {
    const appShell = appShellRef.current;
    if (!appShell) {
      return;
    }

    const ctx: WindowDropContext = {
      appShell,
      appShellRef,
      timelineScrollRef,
      labelWidth,
      quarterPx,
      snapUnit,
      snapEnabled,
      importMediaIntoSourceTrack,
      placeMediaInSourceTrack,
      importMediaIntoBin,
      setStatus,
      showMediaView,
      setIsMediaBinDropTarget,
      setSourceTrackDragTarget,
      setIsSourceTrackFileDragActive,
      hideTimeoutRef,
      clearSourceTrackDragState,
      scheduleSourceTrackDragClear,
      ensureSourceTrackDragPreview,
      showMediaDragPreview,
      showPendingSourceTrackDragPreview,
    };
    const onDrag = (event: DragEvent) => handleWindowDrag(ctx, event);
    const onDragLeave = (event: DragEvent) => handleWindowDragLeave(ctx, event);
    const onDrop = (event: DragEvent) => handleWindowDrop(ctx, event);
    const onDragEnd = (event: DragEvent) => handleWindowDragEnd(ctx, event);

    window.addEventListener("dragenter", onDrag, true);
    window.addEventListener("dragover", onDrag, true);
    window.addEventListener("dragleave", onDragLeave, true);
    window.addEventListener("drop", onDrop, true);
    window.addEventListener("dragend", onDragEnd, true);

    return () => {
      window.removeEventListener("dragenter", onDrag, true);
      window.removeEventListener("dragover", onDrag, true);
      window.removeEventListener("dragleave", onDragLeave, true);
      window.removeEventListener("drop", onDrop, true);
      window.removeEventListener("dragend", onDragEnd, true);
    };
  }, [
    appShellRef,
    clearSourceTrackDragState,
    ensureSourceTrackDragPreview,
    hideTimeoutRef,
    importMediaIntoBin,
    importMediaIntoSourceTrack,
    labelWidth,
    placeMediaInSourceTrack,
    quarterPx,
    scheduleSourceTrackDragClear,
    setIsMediaBinDropTarget,
    setIsSourceTrackFileDragActive,
    setSourceTrackDragTarget,
    setStatus,
    showMediaDragPreview,
    showMediaView,
    showPendingSourceTrackDragPreview,
    snapEnabled,
    snapUnit,
    timelineScrollRef,
  ]);
}
