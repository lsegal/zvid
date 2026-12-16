// A session stores clip positions in whole frames. Beats rarely land on frame
// boundaries (one beat at 128 BPM and 30 fps is 14.0625 frames), so a clip
// rounds its start and its end, not its length: back-to-back clips stay back
// to back. A clip off the frame grid also keeps its exact position in the
// zvid-only `startBeats` and `durationBeats`, so it reopens on its beat. Those
// are read only while they still round to the stored frames; a session the
// Layers app edited falls back on the frames.

export type ClipTimeFields = {
  /** zvid-only: the exact start, in quarter notes, when off the frame grid. */
  startBeats?: number;
  /** zvid-only: the exact length, in quarter notes, when off the frame grid. */
  durationBeats?: number;
};

export type SavedClipTime = ClipTimeFields & {
  frameStart: number;
  frameEnd: number;
};

// Positions within this many frames of a frame boundary count as on the grid.
const FRAME_EPSILON = 1e-6;

const quartersToFrames = (quarters: number, bpm: number, fps: number) =>
  (quarters * 60 * fps) / bpm;

const offGrid = (frames: number) =>
  Math.abs(frames - Math.round(frames)) > FRAME_EPSILON;

const isFiniteBeats = (beats: number | undefined): beats is number =>
  typeof beats === "number" && Number.isFinite(beats);

function frameEndFor(frameStart: number, endFrames: number) {
  return Math.max(frameStart + 1, Math.round(endFrames));
}

/** The frames a clip at `startQ` lasting `durationSeconds` is saved at. */
export function saveClipTime(
  startQ: number,
  durationSeconds: number,
  bpm: number,
  fps: number,
): SavedClipTime {
  const startFrames = quartersToFrames(startQ, bpm, fps);
  const endFrames = startFrames + durationSeconds * fps;
  const frameStart = Math.round(startFrames);
  const frameEnd = frameEndFor(frameStart, endFrames);
  const exact =
    durationSeconds > 0 && (offGrid(startFrames) || offGrid(endFrames));
  return {
    frameStart,
    frameEnd,
    ...(exact
      ? { startBeats: startQ, durationBeats: (durationSeconds * bpm) / 60 }
      : {}),
  };
}

/**
 * The start, in quarter notes, and length, in seconds, of a saved clip: its
 * exact beats when they still match its frames, otherwise its frames.
 */
export function readClipTime(
  clip: SavedClipTime,
  bpm: number,
  fps: number,
): { startQ: number; durationSeconds: number } {
  const { startBeats, durationBeats, frameStart, frameEnd } = clip;
  if (
    isFiniteBeats(startBeats) &&
    isFiniteBeats(durationBeats) &&
    durationBeats > 0
  ) {
    const startFrames = quartersToFrames(startBeats, bpm, fps);
    const endFrames = startFrames + quartersToFrames(durationBeats, bpm, fps);
    if (
      Math.round(startFrames) === frameStart &&
      frameEndFor(frameStart, endFrames) === frameEnd
    ) {
      return {
        startQ: startBeats,
        durationSeconds: (durationBeats * 60) / bpm,
      };
    }
  }
  return {
    startQ: ((frameStart / fps) * bpm) / 60,
    durationSeconds: Math.max(1, frameEnd - frameStart) / fps,
  };
}
