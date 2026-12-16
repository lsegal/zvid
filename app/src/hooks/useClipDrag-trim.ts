import {
  resolveClipOverlapPreview,
  snapQuarterValue,
} from "../app/timeline-math.ts";
import { clamp } from "../app/util.ts";
import type { ClipDragContext, ClipTrimDrag } from "./useClipDrag-context.ts";

// Previews a clip trimmed at its start or its end, never shorter than the
// smallest window.
export function previewClipTrim(
  ctx: ClipDragContext,
  drag: ClipTrimDrag,
  event: PointerEvent,
  shouldSnap: boolean,
) {
  const { minimumWindowQ, snapUnit } = ctx;
  const deltaQuarters = (event.clientX - drag.pointerStartX) / ctx.quarterPx;

  if (drag.kind === "resize-start") {
    const fixedEndQ = drag.originStartQ + drag.originDurationQ;
    const nextStartQ = clamp(
      snapQuarterValue(drag.originStartQ + deltaQuarters, snapUnit, shouldSnap),
      0,
      fixedEndQ - minimumWindowQ,
    );
    ctx.snapFeedback.update(event.pointerType, shouldSnap, nextStartQ);
    const nextDurationQ = Math.max(minimumWindowQ, fixedEndQ - nextStartQ);
    ctx.showPreview(
      resolveClipOverlapPreview(
        ctx.clips,
        drag.clipId,
        nextStartQ,
        nextDurationQ,
        ctx.bpm,
      ),
    );
    return;
  }

  const rawEndQ = drag.originStartQ + drag.originDurationQ + deltaQuarters;
  const nextEndQ = snapQuarterValue(rawEndQ, snapUnit, shouldSnap);
  ctx.snapFeedback.update(event.pointerType, shouldSnap, nextEndQ);
  const nextDurationQ = Math.max(minimumWindowQ, nextEndQ - drag.originStartQ);
  ctx.showPreview(
    resolveClipOverlapPreview(
      ctx.clips,
      drag.clipId,
      drag.originStartQ,
      nextDurationQ,
      ctx.bpm,
    ),
  );
}
