// A synth instrument's audition voice (see midi-audition.ts).
import type { AuditionStack } from "./audio-mix/audition-chain.ts";
import type { MidiModulation } from "./audio-mix/midi-modulation.ts";
import { timbreCutoff } from "./audio-mix/note-expression.ts";
import {
  modulatedSynthParams,
  noteFrequency,
  synthEnvelope,
} from "./audio-mix/synth.ts";
import {
  CUTOFF_KEY,
  DETUNE_KEY,
  RESONANCE_KEY,
} from "./fx/effects/synth/synth.ts";
import {
  AUDITION_HOLD_SECONDS,
  AUDITION_LEVEL,
  type AuditionVoice,
  auditionContext,
  auditionModulator,
  auditionOutput,
  expressionGain,
  FULL_VELOCITY,
  followModulation,
  glide,
} from "./midi-audition-context.ts";
import { holdEnvelope, scheduleEnvelope } from "./midi-audition-envelope.ts";
import type { ExpressionSample, SynthParams } from "./midi-clip.ts";

// How far off a voice that has started holding moves the stop it had scheduled,
// which can only be replaced. Its release replaces it again.
const UNTIL_RELEASED_SECONDS = 1e8;

export function auditionSynth(
  pitch: number,
  baseParams: SynthParams,
  expression: ExpressionSample | undefined,
  hold: boolean,
  stack: AuditionStack | undefined,
  modulation: MidiModulation | undefined,
  velocity: number,
): AuditionVoice {
  const context = auditionContext.acquire();
  const { output, ended } = auditionOutput(context, stack);
  const start = context.currentTime + 0.01;
  const level = (AUDITION_LEVEL * velocity) / FULL_VELOCITY;
  const modulator = auditionModulator(modulation, stack, start);
  // A note takes its Octave and envelope from where the knobs are as it starts.
  const params = modulator
    ? modulatedSynthParams(baseParams, modulator, start)
    : baseParams;
  const oscillator = context.createOscillator();
  oscillator.type = params.wave;
  oscillator.frequency.value = noteFrequency(pitch, params.octave);
  oscillator.detune.value = params.detune + (expression?.bend ?? 0) * 100;
  const filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value =
    expression?.timbre === undefined
      ? params.cutoff
      : timbreCutoff(params.cutoff, expression.timbre);
  filter.Q.value = params.resonance;
  const pressure = context.createGain();
  pressure.gain.value = expressionGain(expression, velocity);
  const gain = context.createGain();
  gain.gain.value = 0;
  oscillator.connect(filter).connect(gain).connect(pressure).connect(output);
  // Where the knobs and the player's expression are now, Detune, Cutoff and
  // Resonance going on moving as the note sounds.
  let live = params;
  let latest = expression;
  const applyDetune = () =>
    glide(oscillator.detune, live.detune + (latest?.bend ?? 0) * 100, context);
  const applyCutoff = () =>
    glide(
      filter.frequency,
      latest?.timbre === undefined
        ? live.cutoff
        : timbreCutoff(live.cutoff, latest.timbre),
      context,
    );
  const stopFollowing = modulator
    ? followModulation(() => {
        live = modulatedSynthParams(baseParams, modulator, context.currentTime);
        if (modulator.moves(DETUNE_KEY)) {
          applyDetune();
        }
        if (modulator.moves(CUTOFF_KEY)) {
          applyCutoff();
        }
        if (modulator.moves(RESONANCE_KEY)) {
          glide(filter.Q, live.resonance, context);
        }
      })
    : undefined;
  oscillator.onended = () => {
    stopFollowing?.();
    oscillator.disconnect();
    filter.disconnect();
    gain.disconnect();
    pressure.disconnect();
    ended();
  };
  oscillator.start(start);
  let release = () => {};
  const holdFrom = (from: number) => {
    const releaseGain = holdEnvelope(gain.gain, params, start, level, from);
    release = () => oscillator.stop(releaseGain(context.currentTime));
  };
  let fixedUntil = 0;
  if (hold) {
    holdFrom(start);
  } else {
    fixedUntil = start + AUDITION_HOLD_SECONDS;
    const envelope = synthEnvelope(params, level, start, fixedUntil);
    scheduleEnvelope(gain.gain, envelope);
    oscillator.stop(envelope[envelope.length - 1].seconds);
  }
  return {
    hold() {
      const now = context.currentTime;
      if (now < fixedUntil) {
        fixedUntil = 0;
        oscillator.stop(now + UNTIL_RELEASED_SECONDS);
        holdFrom(Math.max(now, start));
      }
    },
    release: () => release(),
    update(sample) {
      latest = sample;
      applyDetune();
      glide(pressure.gain, expressionGain(sample, velocity), context);
      if (sample.timbre !== undefined) {
        applyCutoff();
      }
    },
  };
}
