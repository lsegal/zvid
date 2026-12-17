// Playhead position formatting shared by the timeline toolbar and the status
// bar.

export type MeterSignature = {
  numerator: number;
  denominator: number;
};

// Fraction of a frame a time may fall short by and still count as it.
// Seconds converted from quarter notes carry float error well past
// `Number.EPSILON`, so frame 98 at 24 fps can arrive as 97.999999999.
const FRAME_EPSILON = 1e-6;

// The frame a time falls in at `fps`, counted from 0.
export function timecodeFrame(seconds: number, fps: number) {
  return Math.max(0, Math.floor(seconds * Math.max(1, fps) + FRAME_EPSILON));
}

// The first frame that starts at or after wall-clock second `second`. At
// whole rates that is `second * fps`; at NTSC rates (29.97) it rounds up.
function firstFrameOfSecond(second: number, fps: number) {
  return Math.ceil(second * fps - FRAME_EPSILON);
}

/**
 * Splits frame `frame` into the wall-clock second it falls in and its frame
 * within that second, the labels `mm:ss:ff` shows. The inverse of
 * `timecodeLabelFrame`.
 */
export function timecodeLabel(frame: number, fps: number) {
  const rate = Math.max(1, fps);
  const second = Math.floor((frame + FRAME_EPSILON) / rate);
  return { second, frames: frame - firstFrameOfSecond(second, rate) };
}

/** The frame labelled `second` and `frames`, as `timecodeLabel` splits it. */
export function timecodeLabelFrame(
  second: number,
  frames: number,
  fps: number,
) {
  return firstFrameOfSecond(second, Math.max(1, fps)) + frames;
}

// `72.5` seconds at 30 fps -> `01:12:15` (minutes:seconds:frames).
export function formatTimecode(seconds: number, fps = 30) {
  const { second, frames } = timecodeLabel(timecodeFrame(seconds, fps), fps);
  const minutes = Math.floor(second / 60);
  return `${minutes.toString().padStart(2, "0")}:${(second % 60)
    .toString()
    .padStart(2, "0")}:${frames.toString().padStart(2, "0")}`;
}

// Fraction of a sixteenth a position may fall short by and still count as it.
const POSITION_EPSILON = 1e-6;

// Quarter notes -> `bar.beat.sixteenth`, all 1-based.
export function formatMusicalPosition(
  quarters: number,
  signature: MeterSignature,
) {
  // Count whole sixteenths first so float error in signatures like 4/5
  // (a beat of 0.8 quarters) can't land an exact beat a hair under it.
  const sixteenthsPerBar = signature.numerator * 4;
  const sixteenths = Math.floor(
    Math.max(0, quarters) * signature.denominator + POSITION_EPSILON,
  );
  const bar = Math.floor(sixteenths / sixteenthsPerBar);
  const barOffset = sixteenths - bar * sixteenthsPerBar;
  const beat = Math.floor(barOffset / 4);
  const subdivision = barOffset - beat * 4;
  return `${bar + 1}.${beat + 1}.${subdivision + 1}`;
}
