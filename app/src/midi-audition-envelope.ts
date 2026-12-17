// Schedules a synth envelope on an audition voice's gain, fixed or held until
// the voice is released (see midi-audition.ts).
import { type EnvelopePoint, synthEnvelope } from "./audio-mix/synth.ts";
import type { SynthParams } from "./midi-clip.ts";

type EnvelopeParams = Pick<
  SynthParams,
  "attack" | "decay" | "sustain" | "release"
>;

export function scheduleEnvelope(
  param: AudioParam,
  [first, ...rest]: readonly EnvelopePoint[],
) {
  param.setValueAtTime(first.level, first.seconds);
  for (const point of rest) {
    param.linearRampToValueAtTime(point.level, point.seconds);
  }
}

// Where an envelope held from `start` has reached at `seconds`.
function envelopeAt(
  params: EnvelopeParams,
  peak: number,
  start: number,
  seconds: number,
) {
  return synthEnvelope(params, peak, start, seconds).slice(-2)[0];
}

// Plays an envelope on `param` as far as its sustain, from where it has reached
// at `from` on, replacing what was scheduled, or rising from silence to there
// over `fadeIn`. Returns what releases it, from the level it has reached, which
// answers when it will be silent.
export function holdEnvelope(
  param: AudioParam,
  params: EnvelopeParams,
  start: number,
  peak: number,
  from = start,
  fadeIn = 0,
) {
  const joined = from + fadeIn;
  const later = synthEnvelope(
    params,
    peak,
    start,
    Number.POSITIVE_INFINITY,
  ).filter(({ seconds }) => seconds > joined && Number.isFinite(seconds));
  const points = [envelopeAt(params, peak, start, joined), ...later];
  param.cancelScheduledValues(from);
  scheduleEnvelope(
    param,
    fadeIn ? [{ seconds: from, level: 0 }, ...points] : points,
  );
  return (now: number) => {
    const off = Math.max(now, joined);
    const [released, silent] = synthEnvelope(params, peak, start, off).slice(
      -2,
    );
    param.cancelScheduledValues(off);
    param.setValueAtTime(released.level, off);
    param.linearRampToValueAtTime(silent.level, silent.seconds);
    return silent.seconds;
  };
}
