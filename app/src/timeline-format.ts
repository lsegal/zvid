// Playhead position formatting shared by the timeline toolbar and the status
// bar.

export type MeterSignature = {
  numerator: number;
  denominator: number;
};

// `72.5` seconds at 30 fps -> `01:12:15` (minutes:seconds:frames).
export function formatTimecode(seconds: number, fps = 30) {
  const minutes = Math.floor(seconds / 60);
  const remainderSeconds = Math.floor(seconds % 60);
  const frames = Math.floor(((seconds % 1) + Number.EPSILON) * fps);
  return `${minutes.toString().padStart(2, "0")}:${remainderSeconds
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
