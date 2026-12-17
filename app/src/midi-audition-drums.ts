// A Drum Rack pad's audition voice (see midi-audition.ts).
import type { AuditionStack } from "./audio-mix/audition-chain.ts";
import { DRUM_VOICE_LEVEL, loadDrumSample } from "./audio-mix/drum-rack.ts";
import { bendRate } from "./audio-mix/note-expression.ts";
import {
  type AuditionVoice,
  auditionContext,
  auditionOutput,
  expressionGain,
  FULL_VELOCITY,
  glide,
} from "./midi-audition-context.ts";
import type { DrumRackParams, ExpressionSample } from "./midi-clip.ts";

// A drum pad's voice, which starts playing once its sample has loaded.
type DrumPadVoice = AuditionVoice & {
  sample: () => ExpressionSample | undefined;
  attach: (apply: (sample: ExpressionSample) => void) => void;
};

export function drumPadVoice(
  initial: ExpressionSample | undefined,
): DrumPadVoice {
  let current = initial;
  let applied: ((sample: ExpressionSample) => void) | undefined;
  return {
    sample: () => current,
    hold() {},
    release() {},
    attach(apply) {
      applied = apply;
    },
    update(sample) {
      current = sample;
      applied?.(sample);
    },
  };
}

/**
 * Plays `pad`'s sample through a Drum Rack playing `params`, at the level of a
 * hit at `velocity`, once it has loaded. Resolves to whether it played: false
 * for a silent pad or a sample that can't be read.
 */
export async function auditionDrumPad(
  pad: number,
  params: DrumRackParams,
  voice?: DrumPadVoice,
  stack?: AuditionStack,
  velocity = FULL_VELOCITY,
) {
  const url = params.samples[pad];
  if (!url) {
    return false;
  }
  const context = auditionContext.acquire();
  const { output, ended } = auditionOutput(context, stack);
  const sample = await loadDrumSample(url, context.sampleRate);
  if (!sample) {
    auditionContext.release();
    return false;
  }
  const buffer = context.createBuffer(1, sample.length, context.sampleRate);
  buffer.copyToChannel(sample, 0);
  const source = context.createBufferSource();
  source.buffer = buffer;
  const expression = voice?.sample();
  source.playbackRate.value = bendRate(expression?.bend ?? 0);
  const level = (DRUM_VOICE_LEVEL * velocity) / FULL_VELOCITY;
  const gain = context.createGain();
  gain.gain.value = level * expressionGain(expression, velocity);
  source.connect(gain).connect(output);
  voice?.attach((sample) => {
    glide(source.playbackRate, bendRate(sample.bend), context);
    glide(gain.gain, level * expressionGain(sample, velocity), context);
  });
  source.onended = () => {
    source.disconnect();
    gain.disconnect();
    ended();
  };
  source.start();
  return true;
}
