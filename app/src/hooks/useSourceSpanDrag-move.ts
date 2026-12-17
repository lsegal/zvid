import { moveClipGroup } from "../app/clip-group-move.ts";
import { findSourceTrackIdAt } from "../app/timeline-math.ts";
import type { SourceSpan } from "../app/types.ts";
import { LANE_SELECTION_DRAG_THRESHOLD_PX } from "../lane-selection-gesture.ts";
import {
  dragSourceSpan,
  dragSourceSpanInSpans,
  moveSourceSpanGroup,
} from "../source-span-edit.ts";
import type { SpanDragContext } from "./useSourceSpanDrag-context.ts";

type SourceTrackRow = { id: string; top: number; bottom: number };

// The source track rows on screen, top to bottom.
function getSourceTrackRows(): SourceTrackRow[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-source-track-drop-target="track"][data-source-track-id]',
    ),
    (row) => {
      const bounds = row.getBoundingClientRect();
      return {
        id: row.dataset.sourceTrackId ?? "",
        top: bounds.top,
        bottom: bounds.bottom,
      };
    },
  );
}

// Whether the pointer is still within the click threshold of the press.
function withinClickThreshold(
  ctx: SpanDragContext,
  deltaX: number,
  deltaY: number,
) {
  return (
    !ctx.latestPreviewRef.current &&
    Math.abs(deltaX) <= LANE_SELECTION_DRAG_THRESHOLD_PX &&
    (ctx.drag.kind !== "move" ||
      Math.abs(deltaY) <= LANE_SELECTION_DRAG_THRESHOLD_PX)
  );
}

function snapOptions(ctx: SpanDragContext, event: PointerEvent) {
  const { bpm, fps, snapUnit, snapEnabled } = ctx.inputs;
  return { bpm, fps, snapUnit, snap: snapEnabled && !event.shiftKey };
}

// Moves every selected item by the grabbed span's snapped offset.
function previewGroupMove(
  ctx: SpanDragContext,
  origin: SourceSpan,
  move: { event: PointerEvent; rows: SourceTrackRow[]; sourceTrackId: string },
) {
  const { inputs, groupClipIds } = ctx;
  const { bpm } = inputs;
  const { event, rows, sourceTrackId } = move;
  // The others follow the grabbed span's snapped offset.
  const deltaQ =
    dragSourceSpan(
      origin,
      "move",
      (event.clientX - ctx.drag.pointerStartX) / inputs.quarterPx,
      snapOptions(ctx, event),
    ).startQ - origin.startQ;
  const trackIds = rows.map((row) => row.id);
  const trackShift = trackIds.includes(origin.sourceTrackId)
    ? trackIds.indexOf(sourceTrackId) - trackIds.indexOf(origin.sourceTrackId)
    : 0;
  const groupSpans = moveSourceSpanGroup(
    inputs.sourceSpans,
    new Set(
      (ctx.group ?? []).flatMap((item) =>
        item.kind === "span" ? [item.id] : [],
      ),
    ),
    { deltaQ, trackShift, trackIds, bpm },
  );
  const groupClips = groupClipIds.length
    ? moveClipGroup(
        inputs.clips,
        groupClipIds.map((id) => ({ clipId: id, sourceClipId: id })),
        {
          deltaQ,
          laneShift: 0,
          laneIds: [],
          totalQuarters: inputs.totalQuarters,
          beatUnit: inputs.beatUnit,
          bpm,
          duplicate: false,
        },
      )
    : null;
  ctx.latestPreviewRef.current = { spans: groupSpans, clips: groupClips };
  inputs.setDragPreviewSourceSpans(groupSpans);
  if (groupClips) {
    inputs.setDragPreviewClips(groupClips);
  }
}

// Previews the move or trim at the pointer, once past the click threshold.
export function handleSpanDragMove(ctx: SpanDragContext, event: PointerEvent) {
  const { drag, origin, inputs } = ctx;
  if (event.pointerId !== drag.pointerId || !origin) {
    return;
  }

  const deltaX = event.clientX - drag.pointerStartX;
  if (withinClickThreshold(ctx, deltaX, event.clientY - drag.pointerStartY)) {
    return;
  }

  // A read-only tab never previews a move or trim; the drag ends and
  // asks to take over.
  if (inputs.isWorkspaceReadOnlyRef.current) {
    inputs.setSourceSpanDrag(null);
    inputs.refuseReadOnlyEdit();
    return;
  }

  const rows = getSourceTrackRows();
  const sourceTrackId =
    drag.kind === "move"
      ? findSourceTrackIdAt(rows, event.clientY, origin.sourceTrackId)
      : origin.sourceTrackId;
  if (ctx.group) {
    previewGroupMove(ctx, origin, { event, rows, sourceTrackId });
    return;
  }
  const spans = dragSourceSpanInSpans(
    ctx.dragSpans,
    origin,
    drag.kind,
    deltaX / inputs.quarterPx,
    sourceTrackId,
    snapOptions(ctx, event),
  );
  ctx.latestPreviewRef.current = { spans, clips: null };
  inputs.setDragPreviewSourceSpans(spans);
}
