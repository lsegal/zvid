// Where a clip's Retime scales its media time around (see
// fx/effects/retime/retime.ts). That is the clip's start until a split or a
// trim gives what is left of it a new start: the anchor then stays where it
// was in the song, so the remaining frames don't change. The clip keeps it
// relative to its start, so it follows the clip when it moves, is copied or
// is pasted. Layer clips and source clips (spans) both have one.
import { RETIME_EFFECT_NAME } from "./fx/effects/retime/retime.ts";

// Anchors closer than this to the clip's start are at it.
const EPSILON_SECONDS = 1e-6;

/** The clip fields its Retime anchor is kept in. */
export type RetimeAnchored = {
  startQ: number;
  /**
   * The Retime anchor minus the clip's start, in seconds: negative once the
   * start was trimmed later. Missing while the anchor is the clip's start.
   */
  retimeAnchorOffsetSeconds?: number;
};

// `clip` with its anchor `seconds` after its start.
function withAnchorOffset<Clip extends RetimeAnchored>(
  clip: Clip,
  seconds: number,
): Clip {
  if (Math.abs(seconds) >= EPSILON_SECONDS) {
    return { ...clip, retimeAnchorOffsetSeconds: seconds };
  }
  if (clip.retimeAnchorOffsetSeconds === undefined) {
    return clip;
  }
  const { retimeAnchorOffsetSeconds: _offset, ...rest } = clip;
  return rest as Clip;
}

/**
 * `clip` with the anchor offset it needs once its start is trimmed to
 * `startQ`, so its anchor stays where it is in the song. Its start is left
 * for the caller to set.
 */
export function holdRetimeAnchor<Clip extends RetimeAnchored>(
  clip: Clip,
  startQ: number,
  bpm: number,
): Clip {
  return withAnchorOffset(
    clip,
    (clip.retimeAnchorOffsetSeconds ?? 0) + ((clip.startQ - startQ) * 60) / bpm,
  );
}

/**
 * `clips` without the anchors of those whose stack, `trackIdOf` their id,
 * has no Retime, so one added to a trimmed clip later starts from the frame
 * the clip now starts on. Returns `clips` itself when none change.
 */
export function pruneRetimeAnchors<
  Clip extends RetimeAnchored & { id: string },
>(
  clips: Clip[],
  effects: readonly { trackId: string; effectName: string }[],
  trackIdOf: (id: string) => string,
): Clip[] {
  if (!clips.some((clip) => clip.retimeAnchorOffsetSeconds !== undefined)) {
    return clips;
  }
  const retimed = new Set(
    effects
      .filter((effect) => effect.effectName === RETIME_EFFECT_NAME)
      .map((effect) => effect.trackId),
  );
  let changed = false;
  const next = clips.map((clip) => {
    if (
      clip.retimeAnchorOffsetSeconds === undefined ||
      retimed.has(trackIdOf(clip.id))
    ) {
      return clip;
    }
    changed = true;
    return withAnchorOffset(clip, 0);
  });
  return changed ? next : clips;
}

/**
 * The session file field for `clip`'s anchor: its song position, which
 * rounding the clip's start to a frame doesn't move. Empty while the anchor
 * is the clip's start.
 */
export function savedRetimeAnchor(clip: RetimeAnchored, bpm: number) {
  return clip.retimeAnchorOffsetSeconds === undefined
    ? {}
    : {
        retimeAnchorSeconds:
          (clip.startQ * 60) / bpm + clip.retimeAnchorOffsetSeconds,
      };
}

/**
 * The anchor field of a clip opened at `startSeconds` from a session file,
 * which is unchecked JSON: anything but a number reads as no anchor.
 */
export function readRetimeAnchor(
  { retimeAnchorSeconds }: { retimeAnchorSeconds?: unknown },
  startSeconds: number,
): Pick<RetimeAnchored, "retimeAnchorOffsetSeconds"> {
  if (
    typeof retimeAnchorSeconds !== "number" ||
    !Number.isFinite(retimeAnchorSeconds)
  ) {
    return {};
  }
  const offset = retimeAnchorSeconds - startSeconds;
  return Math.abs(offset) < EPSILON_SECONDS
    ? {}
    : { retimeAnchorOffsetSeconds: offset };
}
