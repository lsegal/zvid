import type { Dispatch, SetStateAction } from "react";
import type { ClipGroupMember } from "../app/clip-group-move.ts";
import type { SelectionItem } from "../app/multi-selection.ts";
import type {
  ArrangementClip,
  DragState,
  ProjectState,
  SourceSpan,
  TimelineSelection,
} from "../app/types.ts";
import {
  LANE_SELECTION_DRAG_THRESHOLD_PX,
  type LaneSelectionGesture,
} from "../lane-selection-gesture.ts";
import type { SnapFeedback } from "../mobile/snap-feedback.ts";
import type { MarqueeSelection } from "./useMarqueeSelection.ts";

export type ClipDragInputs = {
  dragState: DragState | null;
  setDragState: Dispatch<SetStateAction<DragState | null>>;
  setDragPreviewClips: Dispatch<SetStateAction<ArrangementClip[] | null>>;
  setDragPreviewSourceSpans: Dispatch<SetStateAction<SourceSpan[] | null>>;
  setPendingSelection: Dispatch<SetStateAction<TimelineSelection | null>>;
  setSelectedClipId: Dispatch<SetStateAction<string | undefined>>;
  toggleSelection: (item: SelectionItem) => void;
  applySelection: (items: readonly SelectionItem[]) => void;
  setSelectedLaneId: Dispatch<SetStateAction<string | undefined>>;
  marquee: Pick<MarqueeSelection, "show" | "hide">;
  clips: ArrangementClip[];
  sourceSpans: SourceSpan[];
  bpm: number;
  beatUnit: number;
  snapUnit: number;
  snapEnabled: boolean;
  // Locked source tracks keep selected source clips in place while the
  // layer clips selected with them move (#2128).
  sourceTracksLocked: boolean;
  quarterPx: number;
  totalQuarters: number;
  labelWidth: number;
  timelineScrollRef: { current: HTMLDivElement | null };
  playbackOriginRef: { current: number };
  isWorkspaceReadOnlyRef: { current: boolean };
  refuseReadOnlyEdit: () => void;
  setIsPlaying: Dispatch<SetStateAction<boolean>>;
  setPlayheadQ: (nextPlayheadQ: number) => void;
  jumpToClipStart: (clipId: string) => void;
  commitProjectChange: (
    label: string,
    update: (current: ProjectState) => ProjectState,
  ) => void;
};

// The preview at the pointer's last move, and the drag it belongs to.
export type LatestClipDragPreview = {
  drag: DragState;
  clips: ArrangementClip[];
  spans: SourceSpan[] | null;
};

// The lane selection gesture at the pointer's last move, and the drag it
// belongs to.
export type LatestLaneSelectionGesture = {
  drag: DragState;
  gesture: LaneSelectionGesture;
};

// Everything the pointer handlers of one drag read and set.
export type ClipDragContext = Omit<ClipDragInputs, "dragState" | "marquee"> & {
  dragState: DragState;
  minimumWindowQ: number;
  snapFeedback: SnapFeedback;
  laneMarqueeRef: { current: boolean };
  latestPreviewRef: { current: LatestClipDragPreview | null };
  latestGestureRef: { current: LatestLaneSelectionGesture | null };
  showMarquee: MarqueeSelection["show"];
  hideMarquee: MarqueeSelection["hide"];
  showPreview: (
    nextClips: ArrangementClip[] | null,
    spans?: SourceSpan[] | null,
  ) => void;
};

export type ClipMoveDrag = Extract<DragState, { kind: "move" }>;
export type ClipTrimDrag = Extract<
  DragState,
  { kind: "resize-start" | "resize-end" }
>;
export type ClipEditDrag = ClipMoveDrag | ClipTrimDrag;

// The selected source clips a move drags along, or none while the source
// tracks are locked (#2128).
export function movedSpanGroup(
  ctx: Pick<ClipDragContext, "sourceTracksLocked">,
  dragState: ClipMoveDrag,
): string[] | undefined {
  return ctx.sourceTracksLocked ? undefined : dragState.spanGroup;
}

// Every clip a move drags, the grabbed one last.
export function groupMembers(dragState: ClipMoveDrag): ClipGroupMember[] {
  return [
    ...(dragState.group ?? []),
    { sourceClipId: dragState.sourceClipId, clipId: dragState.clipId },
  ];
}

// A Ctrl/Cmd-drag of a single clip, which duplicates it.
export function isSingleDuplicate(
  dragState: DragState,
): dragState is ClipMoveDrag {
  return (
    dragState.kind === "move" && dragState.duplicateOnDrag && !dragState.group
  );
}

// Whether the pointer moved sideways past the click threshold.
export function passedClickThreshold(
  event: PointerEvent,
  pointerStartX: number,
) {
  return (
    Math.abs(event.clientX - pointerStartX) > LANE_SELECTION_DRAG_THRESHOLD_PX
  );
}
