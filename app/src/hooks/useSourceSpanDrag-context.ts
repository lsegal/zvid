import type { Dispatch, SetStateAction } from "react";
import type { SelectionItem } from "../app/multi-selection.ts";
import type {
  ArrangementClip,
  ProjectState,
  SourceSpan,
  SourceSpanDragState,
} from "../app/types.ts";

export type SourceSpanDragInputs = {
  sourceSpanDrag: SourceSpanDragState | null;
  setSourceSpanDrag: Dispatch<SetStateAction<SourceSpanDragState | null>>;
  setDragPreviewSourceSpans: Dispatch<SetStateAction<SourceSpan[] | null>>;
  setDragPreviewClips: Dispatch<SetStateAction<ArrangementClip[] | null>>;
  sourceSpans: SourceSpan[];
  clips: ArrangementClip[];
  // Every selected clip and source clip.
  selectionItems: readonly SelectionItem[];
  bpm: number;
  beatUnit: number;
  totalQuarters: number;
  fps: number;
  snapUnit: number;
  snapEnabled: boolean;
  sourceTracksLocked: boolean;
  quarterPx: number;
  isWorkspaceReadOnlyRef: { current: boolean };
  refuseReadOnlyEdit: () => void;
  commitProjectChange: (
    label: string,
    update: (current: ProjectState) => ProjectState,
  ) => void;
};

export type SpanDragPreview = {
  spans: SourceSpan[];
  clips: ArrangementClip[] | null;
};

// A drag in progress: the inputs it started with and what it moves.
export type SpanDragContext = {
  inputs: Omit<
    SourceSpanDragInputs,
    "sourceSpanDrag" | "selectionItems" | "sourceTracksLocked"
  >;
  drag: SourceSpanDragState;
  // The span the pointer drags, or its copy when duplicating.
  origin: SourceSpan | undefined;
  // The spans the drag previews over, with the copy when duplicating.
  dragSpans: SourceSpan[];
  // Everything selected, when the drag moves a group.
  group: readonly SelectionItem[] | undefined;
  groupClipIds: string[];
  // The preview at the pointer's last move.
  latestPreviewRef: { current: SpanDragPreview | null };
};

// Everything selected, when a move, not a copy, grabs one of several
// selected items.
function dragGroup(
  drag: SourceSpanDragState,
  selectionItems: readonly SelectionItem[],
) {
  if (drag.kind !== "move" || drag.duplicateId || selectionItems.length < 2) {
    return undefined;
  }
  return selectionItems.some(
    (item) => item.kind === "span" && item.id === drag.spanId,
  )
    ? selectionItems
    : undefined;
}

export function buildSpanDragContext(
  inputs: SpanDragContext["inputs"],
  drag: SourceSpanDragState,
  selection: {
    selectionItems: readonly SelectionItem[];
    latestPreviewRef: SpanDragContext["latestPreviewRef"];
  },
): SpanDragContext {
  const { duplicateId } = drag;
  const { sourceSpans } = inputs;
  const span = sourceSpans.find((item) => item.id === drag.spanId);
  // A copy drags as a new span over the unchanged original.
  const origin = span && duplicateId ? { ...span, id: duplicateId } : span;
  const dragSpans =
    origin && duplicateId ? [...sourceSpans, origin] : sourceSpans;
  const group = dragGroup(drag, selection.selectionItems);
  const groupClipIds = (group ?? []).flatMap((item) =>
    item.kind === "clip" ? [item.id] : [],
  );
  return {
    inputs,
    drag,
    origin,
    dragSpans,
    group,
    groupClipIds,
    latestPreviewRef: selection.latestPreviewRef,
  };
}

// Drops the drag's previews and ends it.
export function endSpanDrag(ctx: SpanDragContext) {
  ctx.inputs.setDragPreviewSourceSpans(null);
  if (ctx.groupClipIds.length) {
    ctx.inputs.setDragPreviewClips(null);
  }
  ctx.inputs.setSourceSpanDrag(null);
}
