// Plays a MIDI clip's notes through its Granular effect. Each note is a
// cloud of grains: short, Hann-windowed reads of a built-in source sound,
// played back faster or slower for the note's pitch and started `density`
// times a second from the note's start through its release. The source and
// the grains' random strays are seeded, so a clip renders the same samples
// every time, in the preview and in export alike. The grains are mixed here,
// in a worker where one can start, and the mix goes through the lowpass filter the Synth's voices do (see
// synth.ts).
import { GRANULAR_KEYS } from "../fx/effects/granular/granular.ts";
import {
  expressionValueAt,
  type GranularParams,
  type MidiNote,
} from "../midi-clip.ts";
import type { GranularWorkerMessage } from "./granular.worker.ts";
import { type Grain, mixGrains } from "./granular-mix.ts";
import { seededRandom } from "./granular-source.ts";
import {
  controlCurve,
  type MidiModulator,
  modulatedParams,
} from "./midi-modulation.ts";
import type { DecodedAudio } from "./mix.ts";
import {
  bendRate,
  pressureLevel,
  scheduleVoiceCurve,
  TIMBRE_CENTER,
} from "./note-expression.ts";

export { type Grain, mixGrains } from "./granular-mix.ts";
export {
  GRANULAR_SOURCE_PITCH,
  granularSource,
  seededRandom,
} from "./granular-source.ts";

// A cloud's peak level at full velocity, leaving headroom for chords.
export const GRANULAR_VOICE_LEVEL = 0.25;
// The shortest attack and release, so a cloud never clicks on or off.
const MIN_RAMP_SECONDS = 0.002;
// The shortest a looped cloud lasts before it repeats.
const LOOP_SECONDS = 1;

// `at` folded back into 0 to `length`, as a read bouncing off each end.
function mirror(at: number, length: number) {
  const folded = Math.abs(at) % (2 * length);
  return folded > length ? 2 * length - folded : folded;
}

// A note's seed, from what it plays, so the same note always strays alike.
function noteSeed(note: MidiNote, index: number) {
  return (
    Math.imul(note.pitch + 1, 0x9e3779b1) ^
    Math.imul(Math.round(note.start * 960) + 1, 0x85ebca6b) ^
    Math.imul(index + 1, 0xc2b2ae35)
  );
}

/**
 * The grains `notes` play through `params` at `bpm`, in seconds from the
 * clip's content start, leaving out grains that start at or after
 * `endSeconds`, where the clip's audio ends. Each note's cloud fades in over
 * the attack, holds until the note ends and fades out over the release. A
 * note's expression sets each of its grains as it starts: bend its rate,
 * pressure its level, and timbre where it reads, the source being brighter
 * further along. With `modulator`, a note's cloud takes its Attack and Release
 * from where the knobs are as it starts, and each grain the rest as it starts.
 */
export function granularGrains(
  notes: readonly MidiNote[],
  baseParams: GranularParams,
  bpm: number,
  endSeconds = Number.POSITIVE_INFINITY,
  modulator?: MidiModulator,
): Grain[] {
  const secondsPerQuarter = 60 / bpm;
  const paramsAt = (seconds: number) => {
    if (!modulator) {
      return baseParams;
    }
    const moved = modulatedParams(
      baseParams,
      GRANULAR_KEYS,
      modulator,
      seconds,
    );
    return { ...moved, transpose: Math.round(moved.transpose) };
  };
  return notes.flatMap((note, index) => {
    const start = note.start * secondsPerQuarter;
    if (start >= endSeconds || note.length <= 0) {
      return [];
    }
    const struck = paramsAt(start);
    const attack = Math.max(MIN_RAMP_SECONDS, struck.attack);
    const release = Math.max(MIN_RAMP_SECONDS, struck.release);
    const off = start + note.length * secondsPerQuarter;
    const cloudEnd = Math.min(endSeconds, off + release);
    const offLevel = Math.min(1, (off - start) / attack);
    const random = seededRandom(noteSeed(note, index));
    const { bend, pressure, timbre } = note.expression ?? {};
    const grains: Grain[] = [];
    // Unmodulated, grains land on exact multiples of a steady interval.
    let at = start;
    for (let step = 0; at < cloudEnd; step++) {
      const params = paramsAt(at);
      const interval = 1 / params.density;
      // Overlapping grains add up, so denser clouds play each one quieter.
      const overlap = Math.max(1, params.density * params.grainSize);
      const peak =
        (GRANULAR_VOICE_LEVEL * note.velocity) / 127 / Math.sqrt(overlap);
      const rate = 2 ** ((note.pitch + params.transpose - 60) / 12);
      const jitter = (random() - 0.5) * params.spray * interval;
      const stray = (random() - 0.5) * params.spray;
      const startSeconds = Math.max(start, at + jitter);
      // A grain's level is the cloud's at its middle, where it peaks.
      const middle = startSeconds + params.grainSize / 2;
      const envelope =
        middle < off
          ? Math.min(1, (middle - start) / attack)
          : offLevel * (1 - (middle - off) / release);
      at = modulator ? at + interval : start + (step + 1) * interval;
      if (startSeconds >= cloudEnd || envelope <= 0) {
        continue;
      }
      const atQ = (middle - start) / secondsPerQuarter;
      const brightness = timbre
        ? expressionValueAt(timbre, atQ) - TIMBRE_CENTER
        : 0;
      grains.push({
        startSeconds,
        durationSeconds: params.grainSize,
        offset: mirror(params.position + stray + brightness, 1),
        rate: bend ? rate * bendRate(expressionValueAt(bend, atQ)) : rate,
        level:
          peak *
          envelope *
          (pressure
            ? pressureLevel(expressionValueAt(pressure, atQ), note.velocity)
            : 1),
      });
    }
    return grains;
  });
}

/**
 * A cloud of `note`'s grains at its full level, mixed so that it can loop: a
 * whole number of grain starts, at least LOOP_SECONDS of them, with the grains
 * still sounding at its end carried on around at its start. It has no attack or
 * release, which are for whatever plays it, and ignores the note's length.
 */
export function granularLoop(
  note: MidiNote,
  params: GranularParams,
  sampleRate: number,
): Float32Array<ArrayBuffer> {
  const seconds = Math.ceil(LOOP_SECONDS * params.density) / params.density;
  const held = { ...note, start: 0, length: seconds + params.grainSize };
  const grains = granularGrains([held], params, 60, seconds);
  const length = Math.round(seconds * sampleRate);
  const tail = Math.ceil(params.grainSize * sampleRate) + 1;
  const mixed = mixGrains(grains, sampleRate, length + tail);
  const loop = mixed.slice(0, length);
  for (let index = length; index < mixed.length; index++) {
    loop[index % length] += mixed[index];
  }
  return loop;
}

/**
 * `grains` mixed as mixGrains does, in a worker of their own, so the main
 * thread stays free however long they take, or here, where workers are
 * unavailable or the worker fails. Each mix gets its own worker, so a mix
 * started while another is still running, as when a knob is turned, does
 * not wait for it.
 */
export function mixGrainsOffThread(
  grains: Grain[],
  sampleRate: number,
  length: number,
): Promise<Float32Array<ArrayBuffer>> {
  const inline = () => mixGrains(grains, sampleRate, length);
  let worker: Worker;
  try {
    worker = new Worker(new URL("./granular.worker.ts", import.meta.url), {
      type: "module",
    });
  } catch {
    return Promise.resolve(inline());
  }
  return new Promise((resolve) => {
    worker.onmessage = (event: MessageEvent<Float32Array<ArrayBuffer>>) => {
      worker.terminate();
      resolve(event.data);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      worker.terminate();
      resolve(inline());
    };
    worker.postMessage({
      grains,
      sampleRate,
      length,
    } satisfies GranularWorkerMessage);
  });
}

/**
 * `samples` at `sampleRate` through `params`' lowpass filter, its knobs moving
 * as `modulator` has them.
 */
export async function filterGranular(
  samples: Float32Array<ArrayBuffer>,
  params: Pick<GranularParams, "cutoff" | "resonance">,
  sampleRate: number,
  modulator?: MidiModulator,
): Promise<Float32Array> {
  const context = new OfflineAudioContext(1, samples.length, sampleRate);
  const buffer = context.createBuffer(1, samples.length, sampleRate);
  buffer.copyToChannel(samples, 0);
  const source = context.createBufferSource();
  source.buffer = buffer;
  const filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = params.cutoff;
  filter.Q.value = params.resonance;
  const seconds = samples.length / sampleRate;
  const sweep = (param: AudioParam, key: string, base: number) => {
    if (modulator?.moves(key)) {
      scheduleVoiceCurve(
        param,
        controlCurve(0, seconds, (at) => modulator.value(key, base, at)),
      );
    }
  };
  sweep(filter.frequency, GRANULAR_KEYS.cutoff, params.cutoff);
  sweep(filter.Q, GRANULAR_KEYS.resonance, params.resonance);
  source.connect(filter).connect(context.destination);
  source.start(0);
  const rendered = await context.startRendering();
  return rendered.getChannelData(0).slice();
}

/**
 * `notes` played through `params` at `bpm` and `sampleRate`, from the
 * clip's content start to `durationSeconds`, as decoded media.
 */
export async function renderGranularClip(
  notes: readonly MidiNote[],
  params: GranularParams,
  durationSeconds: number,
  bpm: number,
  sampleRate: number,
  modulator?: MidiModulator,
): Promise<DecodedAudio> {
  const length = Math.max(1, Math.ceil(durationSeconds * sampleRate));
  const grains = granularGrains(notes, params, bpm, durationSeconds, modulator);
  const mixed = await mixGrainsOffThread(grains, sampleRate, length);
  return {
    sampleRate,
    channels: [await filterGranular(mixed, params, sampleRate, modulator)],
  };
}
