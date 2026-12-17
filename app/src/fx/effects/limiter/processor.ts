// The Limiter as a chain stage. Gain drives the input; one detector across
// all channels (the loudest one) sets each frame's required gain from the
// Ceiling, so every channel gets the same gain and the stereo image holds.
// The driven signal comes out delayed by the lookahead, which the chain
// compensates as this stage's latency.
//
// Ceiling, Release and Gain ramp like any number parameter. A Lookahead
// change moves the delay, so it crossfades from the old delay and gain
// computer to a new one, primed from the shared history.
import { SWITCH_CROSSFADE_SECONDS } from "../../../audio-mix/chain.ts";
import type { AudioEffectDsp } from "../../../audio-mix/processor.ts";
import {
  CEILING_KEY,
  dbToAmplitude,
  GAIN_KEY,
  LIMITER_EFFECT_NAME,
  LOOKAHEAD_DEFAULT_MS,
  LOOKAHEAD_KEY,
  lookaheadFrames,
  RELEASE_KEY,
  releaseCoefficient,
} from "./limiter.ts";
import { LimiterDelay } from "./limiter-delay.ts";

export const processor: AudioEffectDsp = {
  effectName: LIMITER_EFFECT_NAME,
  createProcessor(sampleRate, channels) {
    const fadeFrames = Math.max(
      1,
      Math.round(SWITCH_CROSSFADE_SECONDS * sampleRate),
    );
    const delay = new LimiterDelay(sampleRate, channels, fadeFrames);

    return {
      process(input, output, frames, params) {
        const ceilings = params.changing(CEILING_KEY)
          ? params.number(CEILING_KEY)
          : null;
        const releases = params.changing(RELEASE_KEY)
          ? params.number(RELEASE_KEY)
          : null;
        const gains = params.changing(GAIN_KEY)
          ? params.number(GAIN_KEY)
          : null;
        const ceiling = dbToAmplitude(params.value(CEILING_KEY));
        const release = releaseCoefficient(
          params.value(RELEASE_KEY),
          sampleRate,
        );
        const drive = dbToAmplitude(params.value(GAIN_KEY));
        delay.begin(
          lookaheadFrames(params.value(LOOKAHEAD_KEY), sampleRate),
          release,
        );

        for (let index = 0; index < frames; index++) {
          const amount = gains ? dbToAmplitude(gains[index]) : drive;
          const peak = delay.drive(input, index, amount);
          const limit = ceilings ? dbToAmplitude(ceilings[index]) : ceiling;
          const need = peak > limit ? limit / peak : 1;
          const pole = releases
            ? releaseCoefficient(releases[index], sampleRate)
            : release;
          delay.emit(output, index, need, pole);
        }
      },
      // Back to silence, as created. The gain computers are primed afresh
      // on the next block.
      reset() {
        delay.reset();
      },
    };
  },
  latencyFrames: (settings, sampleRate) =>
    lookaheadFrames(
      settings.numbers[LOOKAHEAD_KEY] ?? LOOKAHEAD_DEFAULT_MS,
      sampleRate,
    ),
};
