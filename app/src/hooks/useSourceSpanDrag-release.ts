import { patchProjectState } from "../app/session-project.ts";
import type { ProjectState, SourceSpan } from "../app/types.ts";
import { carryMovedClipInstruments } from "../midi-effects.ts";
import { duplicateSourceSpan } from "../source-clip-edits.ts";
import { syncClipsToSourceSpans } from "../source-track-content.ts";
import {
  endSpanDrag,
  type SpanDragContext,
  type SpanDragPreview,
} from "./useSourceSpanDrag-context.ts";

// Swallows the click that follows this pointer release, if any, so a
// Ctrl/Cmd-drag doesn't also Ctrl/Cmd-click the span it started on.
function swallowNextClick() {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  window.setTimeout(() => {
    window.removeEventListener("click", swallow, { capture: true });
  });
}

// Places the previewed spans, and the clips they moved, if any. Clips not
// moved keep their place; only what their windows hold changes.
function applyMovedSpans(
  current: ProjectState,
  preview: SpanDragPreview,
  bpm: number,
) {
  const spans: SourceSpan[] = preview.spans;
  return patchProjectState(current, {
    sourceSpans: spans,
    clips: syncClipsToSourceSpans(
      preview.clips ?? current.clips,
      current.sourceSpans,
      spans,
      bpm,
    ),
    effects: carryMovedClipInstruments(
      current.effects,
      current.sourceSpans,
      spans,
    ),
  });
}

function commitDuplicate(
  ctx: SpanDragContext,
  duplicateId: string,
  preview: SpanDragPreview,
) {
  const copy = preview.spans.find((item) => item.id === duplicateId);
  if (copy) {
    const placement = {
      startQ: copy.startQ,
      sourceTrackId: copy.sourceTrackId,
    };
    ctx.inputs.commitProjectChange("Duplicate source clip", (current) => {
      const patch = duplicateSourceSpan(
        current,
        ctx.drag.spanId,
        duplicateId,
        placement,
      );
      return patch ? patchProjectState(current, patch) : current;
    });
  }
  swallowNextClick();
}

function moveLabel(ctx: SpanDragContext) {
  if (ctx.group) {
    return `Move ${ctx.group.length} clips`;
  }
  return ctx.drag.kind === "move" ? "Move source clip" : "Trim source clip";
}

// Commits the previewed move, trim or copy as one undo step.
export function handleSpanDragUp(ctx: SpanDragContext, event: PointerEvent) {
  if (event.pointerId !== ctx.drag.pointerId) {
    return;
  }

  const preview = ctx.latestPreviewRef.current;
  const { duplicateId } = ctx.drag;
  if (duplicateId && preview) {
    commitDuplicate(ctx, duplicateId, preview);
  } else if (preview) {
    const { bpm } = ctx.inputs;
    // Only a group move previews the layer clips it carries.
    const moved = {
      spans: preview.spans,
      clips: ctx.group ? preview.clips : null,
    };
    ctx.inputs.commitProjectChange(moveLabel(ctx), (current) =>
      applyMovedSpans(current, moved, bpm),
    );
    // The group stays selected.
    if (ctx.group) {
      swallowNextClick();
    }
  }

  endSpanDrag(ctx);
}

export function handleSpanDragCancel(
  ctx: SpanDragContext,
  event: PointerEvent,
) {
  if (event.pointerId !== ctx.drag.pointerId) {
    return;
  }
  endSpanDrag(ctx);
}
