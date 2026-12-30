// Cutting, copying, deleting and pasting a span of the arrangement, and the
// clip timing and overlap rules they share with moving and splitting clips.
//
// A clip plays its source at the song time plus its source offset, and a
// warped clip maps that same linear position through its warp markers. So a
// piece of a clip keeps its source offset wherever the piece starts, and a
// clip moved to a new start changes its offset to keep playing the same
// source: warped or not, both play exactly what the original did.

import { holdRetimeAnchor } from "./retime-anchor.ts";

// Edges closer than this count as touching, not overlapping.
const EPSILON = 0.0001;

/** The clip fields range edits read and change. */
export type RangeClip = {
  id: string;
  laneId: string;
  startQ: number;
  durationSeconds: number;
  trimStartSeconds: number;
  sourceOffsetSeconds: number;
  retimeAnchorOffsetSeconds?: number;
};

/** A piece of copied content, `offsetQ` quarters after the copy's start. */
export type ClipboardFragment<Clip extends RangeClip> = {
  clip: Clip;
  offsetQ: number;
};

/**
 * What Cut or Copy put on the clipboard: the pieces of one layer's content
 * in a span `durationQ` quarters long, in timeline order. A copied clip is
 * one fragment at offset 0.
 */
export type ClipboardContent<Clip extends RangeClip> = {
  fragments: ClipboardFragment<Clip>[];
  durationQ: number;
};

function quartersToSeconds(quarters: number, bpm: number) {
  return (quarters * 60) / bpm;
}

function getClipEndQ(clip: TimedClip, bpm: number) {
  return clip.startQ + (clip.durationSeconds * bpm) / 60;
}

/**
 * `clip` shown from `startQ` for `durationQ` quarters, optionally on another
 * layer, playing the same source position at each point in time, retimed or
 * not. For trims and cuts; `slideClipWindow` moves a clip.
 */
export function withWindowTiming<Clip extends RangeClip>(
  clip: Clip,
  startQ: number,
  durationQ: number,
  bpm: number,
  laneId = clip.laneId,
): Clip {
  return {
    ...holdRetimeAnchor(clip, startQ, bpm),
    laneId,
    startQ,
    durationSeconds: quartersToSeconds(durationQ, bpm),
    trimStartSeconds: quartersToSeconds(startQ, bpm) + clip.sourceOffsetSeconds,
  };
}

/**
 * `clip` moved to `startQ` on layer `laneId`, showing the source at its new
 * position. Its Retime anchor moves with it.
 */
export function slideClipWindow<Clip extends RangeClip>(
  clip: Clip,
  startQ: number,
  bpm: number,
  laneId: string,
): Clip {
  return {
    ...clip,
    laneId,
    startQ,
    trimStartSeconds: quartersToSeconds(startQ, bpm) + clip.sourceOffsetSeconds,
  };
}

/** The timing fields overlap resolution reads, whatever holds the clip. */
export type TimedClip = {
  id: string;
  startQ: number;
  durationSeconds: number;
};

/** How overlap resolution groups and trims one kind of clip. */
export type OverlapContainer<Clip extends TimedClip> = {
  /** The layer, source track or other row the clip sits in. */
  containerOf: (clip: Clip) => string;
  /** `clip` cut down to `[startQ, startQ + durationQ)`, content in place. */
  retime: (clip: Clip, startQ: number, durationQ: number) => Clip;
  /**
   * When set, a clip the active one lands inside keeps both its uncovered
   * sides, the right one as the copy of the clip this returns (with its own
   * id), the way a recorded take punches in. Without it, it keeps only the
   * longer side.
   */
  splitOff?: (clip: Clip) => Clip;
};

// What a split-off piece's id adds to the id of the clip it came from.
const SPLIT_OFF_ID = /~split\d*$/;

/**
 * The id the right piece of clip `id` takes when a clip lands inside it:
 * `id` with `~split` added, numbered past any id in `taken`. It is the same
 * for the same clips, so a drag preview keeps it from move to move, and
 * `splitOffParentId` reads the clip it came from back out of it.
 */
export function splitOffClipId(id: string, taken: ReadonlySet<string>) {
  let splitId = `${id}~split`;
  for (let number = 2; taken.has(splitId); number += 1) {
    splitId = `${id}~split${number}`;
  }
  return splitId;
}

/** The id of the clip `id` was split off from, or null when it was not. */
export function splitOffParentId(id: string) {
  return SPLIT_OFF_ID.test(id) ? id.replace(SPLIT_OFF_ID, "") : null;
}

/**
 * Places `activeClip` and trims the clips it overlaps on its layer: each
 * keeps what it does not cover, and is removed when it has none. A clip it
 * lands inside is split around it (#2432), its right piece taking the id
 * `splitOffClipId` gives it.
 */
export function resolveClipOverlaps<Clip extends RangeClip>(
  clips: Clip[],
  activeClip: Clip,
  bpm: number,
) {
  let taken: Set<string> | undefined;
  return resolveContainerOverlaps(clips, activeClip, bpm, {
    containerOf: (clip) => clip.laneId,
    retime: (clip, startQ, durationQ) =>
      withWindowTiming(clip, startQ, durationQ, bpm),
    splitOff: (clip) => {
      taken ??= new Set(clips.map((item) => item.id));
      const id = splitOffClipId(clip.id, taken);
      taken.add(id);
      return { ...clip, id };
    },
  });
}

/**
 * Adds `placed` to `clips` one at a time, each trimming the clips it overlaps
 * on its layer as `resolveClipOverlaps` does. A later clip trims an earlier
 * one too, so `placed` should not overlap itself.
 */
export function placeClips<Clip extends RangeClip>(
  clips: readonly Clip[],
  placed: readonly Clip[],
  bpm: number,
) {
  let nextClips = [...clips];
  for (const clip of placed) {
    nextClips = resolveClipOverlaps([...nextClips, clip], clip, bpm);
  }
  return nextClips;
}

/**
 * Places `activeClip` and trims the clips it overlaps in its container: each
 * keeps its longer uncovered side (both with `splitOff`, as
 * `resolveClipOverlaps` does on a layer), and is removed when it has none.
 * Other containers are unchanged.
 */
export function resolveContainerOverlaps<Clip extends TimedClip>(
  clips: Clip[],
  activeClip: Clip,
  bpm: number,
  { containerOf, retime, splitOff }: OverlapContainer<Clip>,
) {
  const activeEndQ = getClipEndQ(activeClip, bpm);
  const activeContainer = containerOf(activeClip);

  return clips.flatMap<Clip>((clip) => {
    if (clip.id === activeClip.id) {
      return [activeClip];
    }

    if (containerOf(clip) !== activeContainer) {
      return [clip];
    }

    const clipEndQ = getClipEndQ(clip, bpm);
    const overlapStartQ = Math.max(activeClip.startQ, clip.startQ);
    const overlapEndQ = Math.min(activeEndQ, clipEndQ);
    if (overlapEndQ - overlapStartQ <= EPSILON) {
      return [clip];
    }

    const leftDurationQ = Math.max(0, activeClip.startQ - clip.startQ);
    const rightDurationQ = Math.max(0, clipEndQ - activeEndQ);

    if (leftDurationQ <= EPSILON && rightDurationQ <= EPSILON) {
      return [];
    }

    if (splitOff && leftDurationQ > EPSILON && rightDurationQ > EPSILON) {
      return [
        retime(clip, clip.startQ, leftDurationQ),
        retime(splitOff(clip), activeEndQ, rightDurationQ),
      ];
    }

    if (leftDurationQ >= rightDurationQ && leftDurationQ > EPSILON) {
      return [retime(clip, clip.startQ, leftDurationQ)];
    }

    if (rightDurationQ > EPSILON) {
      return [retime(clip, activeEndQ, rightDurationQ)];
    }

    return [];
  });
}

/**
 * The part of `clip` inside `[startQ, endQ)`, or `null` when it has none.
 * The part keeps its source offset, so it plays what the clip played there.
 */
export function sliceClipToRange<Clip extends RangeClip>(
  clip: Clip,
  startQ: number,
  endQ: number,
  bpm: number,
): Clip | null {
  const sliceStartQ = Math.max(clip.startQ, startQ);
  const sliceEndQ = Math.min(getClipEndQ(clip, bpm), endQ);
  if (sliceEndQ - sliceStartQ <= EPSILON) {
    return null;
  }

  return withWindowTiming(clip, sliceStartQ, sliceEndQ - sliceStartQ, bpm);
}

/**
 * Removes the content in `[startQ, endQ)` on layer `laneId`: clips inside it
 * are removed, clips over one edge are trimmed to the part outside it, and a
 * clip over both edges is split in two around the gap, its right piece taking
 * the id `createId` returns for it. Other layers are unchanged, and nothing
 * moves to close the gap.
 */
export function removeRangeFromLane<Clip extends RangeClip>(
  clips: readonly Clip[],
  laneId: string,
  startQ: number,
  endQ: number,
  bpm: number,
  createId: (source: Clip) => string,
): Clip[] {
  return clips.flatMap<Clip>((clip) => {
    if (clip.laneId !== laneId) {
      return [clip];
    }

    const clipEndQ = getClipEndQ(clip, bpm);
    if (Math.min(clipEndQ, endQ) - Math.max(clip.startQ, startQ) <= EPSILON) {
      return [clip];
    }

    const leftDurationQ = startQ - clip.startQ;
    const rightDurationQ = clipEndQ - endQ;
    const hasLeft = leftDurationQ > EPSILON;
    const hasRight = rightDurationQ > EPSILON;
    return [
      ...(hasLeft
        ? [withWindowTiming(clip, clip.startQ, leftDurationQ, bpm)]
        : []),
      ...(hasRight
        ? [
            withWindowTiming(
              hasLeft ? { ...clip, id: createId(clip) } : clip,
              endQ,
              rightDurationQ,
              bpm,
            ),
          ]
        : []),
    ];
  });
}

/**
 * The content in `[startQ, endQ)` on layer `laneId`, each clip trimmed to the
 * range and placed relative to its start. It has no fragments when the range
 * is empty.
 */
export function copyRange<Clip extends RangeClip>(
  clips: readonly Clip[],
  laneId: string,
  startQ: number,
  endQ: number,
  bpm: number,
): ClipboardContent<Clip> {
  const fragments = clips
    .filter((clip) => clip.laneId === laneId)
    .flatMap((clip) => {
      const slice = sliceClipToRange(clip, startQ, endQ, bpm);
      return slice ? [{ clip: slice, offsetQ: slice.startQ - startQ }] : [];
    })
    .toSorted((a, b) => a.offsetQ - b.offsetQ);
  return { fragments, durationQ: Math.max(0, endQ - startQ) };
}

/** A whole clip as clipboard content: one fragment at offset 0. */
export function copyClip<Clip extends RangeClip>(
  clip: Clip,
  bpm: number,
): ClipboardContent<Clip> {
  return {
    fragments: [{ clip: { ...clip }, offsetQ: 0 }],
    durationQ: getClipEndQ(clip, bpm) - clip.startQ,
  };
}

/**
 * `clip` moved to start at `startQ` on layer `laneId` with id `id`, still
 * playing the same source from its start.
 */
export function placeClipAt<Clip extends RangeClip>(
  clip: Clip,
  laneId: string,
  startQ: number,
  bpm: number,
  id: string,
): Clip {
  return {
    ...clip,
    id,
    laneId,
    startQ,
    sourceOffsetSeconds: clip.trimStartSeconds - quartersToSeconds(startQ, bpm),
  };
}

/**
 * Pastes `content` on layer `laneId` from `pasteQ`, keeping its fragments'
 * spacing. Each pasted clip overwrites what it covers there, as a clip moved
 * onto others does. Returns the new clips and the pasted ones, in order.
 */
export function pasteClipboard<Clip extends RangeClip>(
  clips: readonly Clip[],
  content: ClipboardContent<Clip>,
  laneId: string,
  pasteQ: number,
  bpm: number,
  createId: () => string,
) {
  const pasted = content.fragments.map((fragment) =>
    placeClipAt(
      fragment.clip,
      laneId,
      pasteQ + fragment.offsetQ,
      bpm,
      createId(),
    ),
  );
  return { clips: placeClips(clips, pasted, bpm), pasted };
}
