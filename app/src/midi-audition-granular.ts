// A granular instrument's audition voice (see midi-audition.ts).
import type { AuditionStack } from "./audio-mix/audition-chain.ts";
import {
  GRANULAR_VOICE_LEVEL,
  granularGrains,
  granularLoop,
  mixGrains,
} from "./audio-mix/granular.ts";
import {
  type MidiModulation,
  type MidiModulator,
  modulatedParams,
} from "./audio-mix/midi-modulation.ts";
import {
  bendRate,
  TIMBRE_CENTER,
  timbreCutoff,
} from "./audio-mix/note-expression.ts";
import { GRANULAR_KEYS } from "./fx/effects/granular/granular.ts";
import {
  AUDITION_HOLD_SECONDS,
  AUDITION_LEVEL,
  type AuditionVoice,
  auditionContext,
  auditionModulator,
  auditionOutput,
  expressionGain,
  followModulation,
  glide,
} from "./midi-audition-context.ts";
import { holdEnvelope } from "./midi-audition-envelope.ts";
import type {
  ExpressionSample,
  GranularParams,
  MidiNote,
} from "./midi-clip.ts";

// How often a held grain cloud is mixed anew for knobs that move its grains,
// in ms.
const CLOUD_REMIX_MS = 250;
// How long a fixed grain cloud takes to give way to a looping one.
const CLOUD_CROSSFADE_SECONDS = 0.03;

// A grain cloud held as long as a synth audition's note, at about its level,
// or looped under an envelope of its own until it is released. A fixed cloud
// that starts holding fades into a loop, since it can't go on past its end.
export function auditionGranular(
  pitch: number,
  baseParams: GranularParams,
  expression: ExpressionSample | undefined,
  hold: boolean,
  stack: AuditionStack | undefined,
  modulation: MidiModulation | undefined,
  velocity: number,
): AuditionVoice {
  const context = auditionContext.acquire();
  const { output, ended } = auditionOutput(context, stack);
  const { sampleRate } = context;
  const start = context.currentTime + 0.01;
  const modulator = auditionModulator(modulation, stack, start);
  const paramsAt = (seconds: number) =>
    modulator
      ? modulatedGranularParams(baseParams, modulator, seconds)
      : baseParams;
  const params = paramsAt(start);
  // At 60 bpm a quarter note lasts a second.
  const note: MidiNote = {
    pitch,
    start: 0,
    length: AUDITION_HOLD_SECONDS,
    velocity: (velocity * AUDITION_LEVEL) / GRANULAR_VOICE_LEVEL,
    // The cloud is mixed before it plays, so its reads stay where they start;
    // the source's rate and gain below can still follow the bend and pressure,
    // and the filter how far the slide has moved since.
    ...(expression?.timbre === undefined
      ? {}
      : { expression: { timbre: [{ at: 0, value: expression.timbre }] } }),
  };
  const filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = params.cutoff;
  filter.Q.value = params.resonance;
  const pressure = context.createGain();
  pressure.gain.value = expressionGain(expression, velocity);
  filter.connect(pressure).connect(output);
  let sounding = 0;
  let stopFollowing: (() => void) | undefined;
  const playCloud = (
    samples: Float32Array<ArrayBuffer>,
    from: number,
    rate: number,
    loop: boolean,
  ) => {
    const buffer = context.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;
    source.playbackRate.value = rate;
    const envelope = context.createGain();
    source.connect(envelope).connect(filter);
    sounding++;
    source.onended = () => {
      source.disconnect();
      envelope.disconnect();
      sounding--;
      if (!sounding) {
        stopFollowing?.();
        filter.disconnect();
        pressure.disconnect();
        ended();
      }
    };
    source.start(from);
    return { source, envelope };
  };
  let release = () => {};
  let released = false;
  const holdCloud = (
    samples: Float32Array<ArrayBuffer>,
    from: number,
    rate: number,
    fadeIn: number,
  ) => {
    const { source, envelope } = playCloud(samples, from, rate, true);
    const releaseCloud = holdEnvelope(
      envelope.gain,
      { attack: params.attack, decay: 0, sustain: 1, release: params.release },
      start,
      1,
      from,
      fadeIn,
    );
    release = () => source.stop(releaseCloud(context.currentTime));
    return { source, envelope };
  };
  const rate = bendRate(expression?.bend ?? 0);
  const fixed = hold
    ? undefined
    : playCloud(
        mixGranularAudition(note, baseParams, sampleRate, modulator, start),
        start,
        rate,
        false,
      );
  const loopAt = (seconds: number) =>
    granularLoop(note, paramsAt(seconds), sampleRate);
  let cloud = fixed ?? holdCloud(loopAt(start), start, rate, 0);
  let fixedUntil = fixed ? start + AUDITION_HOLD_SECONDS : 0;
  const pressedTimbre = expression?.timbre ?? TIMBRE_CENTER;
  // Where the Cutoff is now, and how far the player's slide has moved it.
  let liveCutoff = params.cutoff;
  let slid = TIMBRE_CENTER;
  const applyCutoff = () =>
    glide(filter.frequency, timbreCutoff(liveCutoff, slid), context);
  // Gives way to a loop mixed from the knobs as they are now.
  const joinLoop = (from: number) => {
    const joined = from + CLOUD_CROSSFADE_SECONDS;
    const samples = loopAt(from);
    const { source, envelope } = cloud;
    envelope.gain.cancelScheduledValues(from);
    envelope.gain.setValueAtTime(envelope.gain.value, from);
    envelope.gain.linearRampToValueAtTime(0, joined);
    source.stop(joined);
    cloud = holdCloud(
      samples,
      from,
      source.playbackRate.value,
      CLOUD_CROSSFADE_SECONDS,
    );
  };
  const movesGrains =
    modulator &&
    Object.values(GRANULAR_KEYS).some(
      (key) =>
        modulator.moves(key) &&
        key !== GRANULAR_KEYS.cutoff &&
        key !== GRANULAR_KEYS.resonance,
    );
  if (modulator) {
    let nextMix = start + CLOUD_REMIX_MS / 1000;
    stopFollowing = followModulation(() => {
      const now = context.currentTime;
      const live = paramsAt(now);
      liveCutoff = live.cutoff;
      if (modulator.moves(GRANULAR_KEYS.cutoff)) {
        applyCutoff();
      }
      if (modulator.moves(GRANULAR_KEYS.resonance)) {
        glide(filter.Q, live.resonance, context);
      }
      if (movesGrains && !fixedUntil && !released && now >= nextMix) {
        nextMix = now + CLOUD_REMIX_MS / 1000;
        joinLoop(now + 0.01);
      }
    });
  }
  return {
    hold() {
      if (!fixed || context.currentTime >= fixedUntil) {
        return;
      }
      fixedUntil = 0;
      joinLoop(Math.max(context.currentTime + 0.01, start));
    },
    release() {
      released = true;
      release();
    },
    update(sample) {
      glide(cloud.source.playbackRate, bendRate(sample.bend), context);
      glide(pressure.gain, expressionGain(sample, velocity), context);
      if (sample.timbre !== undefined) {
        slid = TIMBRE_CENTER + sample.timbre - pressedTimbre;
        applyCutoff();
      }
    },
  };
}

function modulatedGranularParams(
  params: GranularParams,
  modulator: MidiModulator,
  seconds: number,
): GranularParams {
  const moved = modulatedParams(params, GRANULAR_KEYS, modulator, seconds);
  return { ...moved, transpose: Math.round(moved.transpose) };
}

function mixGranularAudition(
  note: MidiNote,
  params: GranularParams,
  sampleRate: number,
  modulator: MidiModulator | undefined,
  start: number,
) {
  const grains = granularGrains(
    [note],
    params,
    60,
    Number.POSITIVE_INFINITY,
    // The cloud is mixed ahead, from `start` on the voice's clock.
    modulator && {
      moves: modulator.moves,
      value: (key, base, seconds) =>
        modulator.value(key, base, start + seconds),
    },
  );
  // A modulated Release or Grain Size can outlast the knobs as they are set.
  const seconds = grains.reduce(
    (end, grain) => Math.max(end, grain.startSeconds + grain.durationSeconds),
    AUDITION_HOLD_SECONDS + params.release + params.grainSize,
  );
  return mixGrains(grains, sampleRate, Math.ceil(seconds * sampleRate));
}
