import type { ClipClipboard } from "../app/clip-ops.ts";
import { duplicateClip } from "../app/clip-ops.ts";
import { patchProjectState } from "../app/session-project.ts";
import { getClipEndQ, getSelectionEndQ } from "../app/timeline-math.ts";
import type { ProjectState, TimelineSelection } from "../app/types.ts";
import { copyClipEffects } from "../fx-stack";
import {
  pasteClipboard,
  removeRangeFromLane,
  resolveClipOverlaps,
  withWindowTiming,
} from "../range-edit.ts";

// The project updaters of the clip edit actions, each one undo step.
type ProjectUpdater = (current: ProjectState) => ProjectState;

// Takes `selection`'s span out of its layer. A clip split around the range
// gives its right piece, `splitClipId`, a copy of its stack.
export function removeSelectionRangeUpdater(
  selection: TimelineSelection,
  splitClipId: string,
): ProjectUpdater {
  return (current) => {
    const splitClipIds = [splitClipId];
    const copies: Array<[string, string]> = [];
    const clips = removeRangeFromLane(
      current.clips,
      selection.laneId,
      selection.startQ,
      getSelectionEndQ(selection),
      current.bpm,
      (source) => {
        const id = splitClipIds.shift() ?? `window-${crypto.randomUUID()}`;
        copies.push([source.id, id]);
        return id;
      },
    );
    return patchProjectState(current, {
      clips,
      effects: copyClipEffects(current.effects, copies),
    });
  };
}

export type ClipboardPaste = {
  clipboard: ClipClipboard;
  laneId: string;
  atQ: number;
  // The pasted clips' ids, in fragment order.
  clipIds: string[];
};

// Pastes the clipboard at `atQ` on `laneId`. Each pasted clip gets the stack
// its fragment was copied with.
export function pasteClipboardUpdater({
  clipboard,
  laneId,
  atQ,
  clipIds,
}: ClipboardPaste): ProjectUpdater {
  return (current) => {
    const ids = [...clipIds];
    const { clips, pasted } = pasteClipboard(
      current.clips,
      clipboard,
      laneId,
      atQ,
      current.bpm,
      () => ids.shift() ?? `window-${crypto.randomUUID()}`,
    );
    return patchProjectState(current, {
      clips,
      effects: copyClipEffects(
        current.effects,
        pasted.map((clip, index) => [
          clipboard.fragments[index].clip.id,
          clip.id,
        ]),
        clipboard.effects,
      ),
    });
  };
}

const SPLIT_EPSILON = 0.0001;

// Splits clip `clipId` at `splitQ`; the right half is `splitClipId`. Both
// halves keep the clip's stack.
export function splitClipUpdater(
  clipId: string,
  splitQ: number,
  splitClipId: string,
): ProjectUpdater {
  return (current) => {
    const sourceClip = current.clips.find((item) => item.id === clipId);
    if (!sourceClip) {
      return current;
    }

    const sourceClipEndQ = getClipEndQ(sourceClip, current.bpm);
    const leftDurationQ = splitQ - sourceClip.startQ;
    const rightDurationQ = sourceClipEndQ - splitQ;
    if (leftDurationQ <= SPLIT_EPSILON || rightDurationQ <= SPLIT_EPSILON) {
      return current;
    }

    const leftClip = withWindowTiming(
      sourceClip,
      sourceClip.startQ,
      leftDurationQ,
      current.bpm,
    );
    const rightClip = withWindowTiming(
      {
        ...sourceClip,
        id: splitClipId,
      },
      splitQ,
      rightDurationQ,
      current.bpm,
    );

    return patchProjectState(current, {
      clips: current.clips.flatMap((item) =>
        item.id === sourceClip.id ? [leftClip, rightClip] : [item],
      ),
      effects: copyClipEffects(current.effects, [[sourceClip.id, splitClipId]]),
    });
  };
}

// Duplicates clip `clipId` as `duplicatedClipId`, with a copy of its stack.
export function duplicateClipUpdater(
  clipId: string,
  duplicatedClipId: string,
): ProjectUpdater {
  return (current) => {
    const sourceClip = current.clips.find((item) => item.id === clipId);
    if (!sourceClip) {
      return current;
    }

    const duplicatedClip = duplicateClip(
      sourceClip,
      current.bpm,
      duplicatedClipId,
    );
    return patchProjectState(current, {
      clips: resolveClipOverlaps(
        [...current.clips, duplicatedClip],
        duplicatedClip,
        current.bpm,
      ),
      effects: copyClipEffects(current.effects, [
        [sourceClip.id, duplicatedClipId],
      ]),
    });
  };
}
