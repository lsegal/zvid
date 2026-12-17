import { patchProjectState } from "../app/session-project.ts";
import { getClipDurationQ } from "../app/timeline-math.ts";
import type { SourceSpan } from "../app/types.ts";
import { getNextLaneNumber } from "../app/util.ts";
import { type CopyToLayerTarget, copyClipToLayer } from "../clip-menu.ts";
import { addDefaultGain } from "../default-gain.ts";
import { ensureLayerLayouts, sourceClipEffectTrackId } from "../fx-stack";
import { createLaneId } from "../lanes";
import { resolveClipOverlaps } from "../range-edit.ts";
import type { ClipActionsInputs } from "./useClipActions.ts";

export type SourceSpanCopyInputs = Pick<
  ClipActionsInputs,
  | "addSourceSpanToArrangement"
  | "bpm"
  | "clipClipboardRef"
  | "clips"
  | "commitProjectChange"
  | "createSourceSpanClip"
  | "effects"
  | "lanes"
  | "multi"
  | "setPendingSelection"
  | "setSelectedClipId"
  | "setStatus"
>;

// Copying source clips, to the clipboard or onto a layer.
export function createSourceSpanCopyActions({
  addSourceSpanToArrangement,
  bpm,
  clipClipboardRef,
  clips,
  commitProjectChange,
  createSourceSpanClip,
  effects,
  lanes,
  multi,
  setPendingSelection,
  setSelectedClipId,
  setStatus,
}: SourceSpanCopyInputs) {
  // A copied source clip pastes only into a source track, as the source clip
  // with its stack.
  function copySourceSpan(span: SourceSpan) {
    if (multi.covers({ kind: "span", id: span.id })) {
      multi.copy();
      return;
    }
    const stackId = sourceClipEffectTrackId(span.id);
    clipClipboardRef.current = {
      fragments: [],
      durationQ: getClipDurationQ(span, bpm),
      sourceSpan: { ...span },
      effects: effects.filter((effect) => effect.trackId === stackId),
    };
    setStatus(`Copied ${span.label}.`);
  }

  function copySourceSpanToLayer(span: SourceSpan, target: CopyToLayerTarget) {
    if (target.kind === "auto") {
      addSourceSpanToArrangement(span);
      return;
    }

    const clip = createSourceSpanClip(span, "");
    if (!clip) {
      return;
    }

    const result = copyClipToLayer(
      target,
      lanes,
      clips,
      clip,
      () => ({
        id: createLaneId(lanes),
        name: `Layer ${getNextLaneNumber(lanes)}`,
        colorIndex: -1,
      }),
      (nextClips, placed) => resolveClipOverlaps(nextClips, placed, bpm),
    );
    if (!result) {
      setStatus("That layer no longer exists.");
      return;
    }

    const committed = commitProjectChange("Copy clip to layer", (current) =>
      patchProjectState(current, {
        lanes: result.lanes,
        clips: result.clips,
        effects: addDefaultGain(
          result.createdLane
            ? ensureLayerLayouts(current.effects, [result.lane.id])
            : current.effects,
          { clips: [result.clip] },
          current.mediaItems,
        ),
      }),
    );
    if (!committed) {
      return;
    }
    setPendingSelection(null);
    setSelectedClipId(result.clip.id);
    setStatus(`Copied ${clip.label} to ${result.lane.name}.`);
  }

  return { copySourceSpan, copySourceSpanToLayer };
}
