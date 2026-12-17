// The shared context and chains audition voices play on, the Modulation they
// follow, and the expression helpers they share (see midi-audition.ts).
import { audioDiagnostics } from "./audio-mix/audio-diagnostics.ts";
import {
  AuditionChains,
  type AuditionStack,
  auditionTailSeconds,
} from "./audio-mix/audition-chain.ts";
import {
  createModulator,
  type MidiModulation,
  type MidiModulator,
} from "./audio-mix/midi-modulation.ts";
import { pressureLevel } from "./audio-mix/note-expression.ts";
import { DEFAULT_TIME_SIGNATURE } from "./audio-mix/processor.ts";
import type { ReactiveOnset } from "./fx-animation-impulse.ts";
import type { ExpressionSample } from "./midi-clip.ts";
import { SharedAudioContext } from "./recording/shared-audio-context.ts";

// How long an audition holds its note before releasing it.
export const AUDITION_HOLD_SECONDS = 0.35;
// An audition's peak level, a little under a full-velocity note's in the mix.
export const AUDITION_LEVEL = 0.2;
export const FULL_VELOCITY = 127;

export const auditionContext = new SharedAudioContext(() => {
  const context = new AudioContext();
  audioDiagnostics.addContext("note audition", context);
  return context;
});

const auditionChains = new AuditionChains((context) => {
  if (auditionContext.userCount) {
    void context.resume().catch(() => {});
  }
});

/** Where audition chains load the chain worklet from. */
export function setAuditionWorkletUrl(url: string) {
  auditionChains.workletUrl = url;
}

/** Has the chains of tracks auditioned so far follow an edit to their stacks. */
export function updateAuditionChains(
  resolve: (trackId: string, spanId?: string) => AuditionStack | undefined,
) {
  auditionChains.update(resolve);
}

// How often a sounding voice follows its instrument's Modulation, in ms.
const MODULATION_TICK_MS = 20;
// How long the Reactive hits of an instrument are kept, in seconds.
const AUDITION_ONSET_SECONDS = 5;
// The tempo an audition without a chain, so without a session, follows.
const DEFAULT_AUDITION_TEMPO = {
  bpm: 120,
  signature: DEFAULT_TIME_SIGNATURE,
};

// The keys played lately on each modulated instrument, by its effect: each new
// one moves every voice of the instrument still sounding, as hits do in a clip.
const auditionOnsets = new Map<string, ReactiveOnset[]>();

// The Reactive hits of `modulation`, with a key struck now at session second
// `time`. A time before the last hit means the playhead has been moved back.
function strikeAuditionOnset(modulation: MidiModulation, time: number) {
  const recent = (auditionOnsets.get(modulation.seed) ?? []).filter(
    (onset) => onset.time <= time && time - onset.time < AUDITION_ONSET_SECONDS,
  );
  recent.push({ time, strength: 1 });
  auditionOnsets.set(modulation.seed, recent);
}

// What moves the knobs of a voice in `context`, its seconds on the context's
// clock: `modulation` on `stack`'s chain's clock, so the instrument's LFOs run
// on under a paused key with the chain's. Strikes a Reactive hit at `start`.
export function auditionModulator(
  modulation: MidiModulation | undefined,
  stack: AuditionStack | undefined,
  start: number,
): MidiModulator | undefined {
  if (!modulation) {
    return undefined;
  }
  const sessionTime = (seconds: number) =>
    stack ? auditionChains.timelineSeconds(stack, seconds) : seconds;
  if (modulation.mode === "transient") {
    strikeAuditionOnset(modulation, sessionTime(start));
  }
  return createModulator(
    modulation,
    () => stack?.tempo ?? DEFAULT_AUDITION_TEMPO,
    sessionTime,
    () => auditionOnsets.get(modulation.seed) ?? [],
  );
}

// Calls `follow` until the returned function is called.
export function followModulation(follow: () => void) {
  const timer = setInterval(follow, MODULATION_TICK_MS);
  return () => clearInterval(timer);
}

// Where a voice in `context` plays to, and what it calls when it has ended,
// which lets the context go once anything of it left in the chain has too.
export function auditionOutput(context: AudioContext, stack?: AuditionStack) {
  if (!stack) {
    return {
      output: context.destination as AudioNode,
      ended: () => auditionContext.release(),
    };
  }
  return {
    output: auditionChains.input(context, stack),
    ended() {
      const tail = auditionTailSeconds(stack);
      if (tail > 0) {
        setTimeout(() => auditionContext.release(), tail * 1000);
      } else {
        auditionContext.release();
      }
    },
  };
}

/**
 * An audition still sounding, which expression can go on changing. `hold` keeps
 * a voice in its fixed time sounding until it is released, and does nothing on
 * one past that time or held already. `release` ends a held voice through its
 * instrument's release, once; a voice that isn't held ends by itself, and
 * ignores it.
 */
export type AuditionVoice = {
  update: (sample: ExpressionSample) => void;
  hold: () => void;
  release: () => void;
};

// How quickly a live change of expression takes effect, so it never clicks.
const EXPRESSION_GLIDE_SECONDS = 0.01;

export function glide(
  param: AudioParam,
  value: number,
  context: BaseAudioContext,
) {
  param.setTargetAtTime(value, context.currentTime, EXPRESSION_GLIDE_SECONDS);
}

export function expressionGain(
  sample: ExpressionSample | undefined,
  velocity: number,
) {
  return sample?.pressure === undefined
    ? 1
    : pressureLevel(sample.pressure, velocity);
}
