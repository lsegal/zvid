// Runs an ordered chain of audio effects (a clip's stack, a track's bus or
// the Global master) block by block. The preview's chain worklet and the
// offline render both process through this class, so preview and export
// run identical DSP; only their hosts differ.
//
// Per block the chain:
//   1. ramps its input gain (a clip without Gain is gated silent);
//   2. runs each stage in order: number parameters ramp over
//      PARAMETER_RAMP_SECONDS, a switch change crossfades from a processor
//      at the old value to a fresh one at the new value, and bypassing or
//      enabling a stage crossfades between its dry input and its output,
//      all over SWITCH_CROSSFADE_SECONDS;
//   3. delays the result by its latency compensation.
// A stage with Modulation moves its modulated knobs from their stored values
// by the modulator's swing at the end of each block (see modulation.ts),
// ramped over PARAMETER_RAMP_SECONDS like an edit, so they never click.
// A stage whose input has been silent for longer than its tail and latency
// is idle: it is skipped and its processor reset, so it starts afresh.
//
// The chain runs in the audio thread, so nothing here allocates once a
// chain has warmed up: a processor that stops is kept and reset for its
// stage's next sound rather than made anew, and per-block state lives in
// buffers and objects made up front.
import {
  BLOCK_FRAMES,
  clearBuffers,
  copyBuffers,
  createBuffers,
  isSilent,
  Ramp,
  SWITCH_CROSSFADE_SECONDS,
  scaleBuffer,
} from "./chain-ramp.ts";
import { ChainStage } from "./chain-stage.ts";
import {
  type AudioBlockTime,
  type AudioProcessorRegistry,
  type AudioStage,
  type AudioTempo,
  copyFrames,
  DEFAULT_TIME_SIGNATURE,
} from "./processor.ts";

export {
  BLOCK_FRAMES,
  createBuffers,
  isSilent,
  PARAMETER_RAMP_SECONDS,
  Ramp,
  SWING_STEP_FRAMES,
  SWITCH_CROSSFADE_SECONDS,
} from "./chain-ramp.ts";

function enabledStages(stages: readonly AudioStage[]) {
  return stages.filter((stage) => stage.enabled);
}

// The frames an enabled chain of `stages` delays its input by.
export function chainLatencyFrames(
  registry: AudioProcessorRegistry,
  stages: readonly AudioStage[],
  sampleRate: number,
) {
  let frames = 0;
  for (const stage of enabledStages(stages)) {
    const latency =
      registry.get(stage.effectName)?.latencyFrames?.(stage, sampleRate) ?? 0;
    frames += Math.max(0, Math.round(latency));
  }
  return frames;
}

// How long `stages` keep sounding once their input falls silent.
export function chainTailSeconds(
  registry: AudioProcessorRegistry,
  stages: readonly AudioStage[],
  tempo: AudioTempo,
) {
  let seconds = 0;
  for (const stage of enabledStages(stages)) {
    const tail = registry.get(stage.effectName)?.tailSeconds?.(stage, tempo);
    seconds += tail !== undefined && tail > 0 ? tail : 0;
  }
  return seconds;
}

export type AudioChainSettings = {
  stages: readonly AudioStage[];
  // 1 to pass the input, 0 to gate it silent; ramped like a parameter.
  inputGain: number;
  // Frames of latency compensation after the stages.
  delayFrames: number;
};

export class AudioChain {
  private stages: ChainStage[] = [];
  private readonly inputGain: Ramp;
  private readonly gated: Float32Array[];
  private delay: { frames: number; lines: Float32Array[]; at: number } = {
    frames: 0,
    lines: [],
    at: 0,
  };
  private configured = false;
  // Frames since its input last made a sound.
  private silentFrames = Number.POSITIVE_INFINITY;
  // Whether the last block was skipped as idle.
  private idle = false;
  // The block's time, updated in place for each block.
  private readonly time: AudioBlockTime = {
    bpm: 120,
    signature: DEFAULT_TIME_SIGNATURE,
    sampleRate: 0,
    timeSeconds: 0,
  };
  private drain = 0;
  private readonly registry: AudioProcessorRegistry;
  readonly sampleRate: number;
  readonly channels: number;
  readonly maxFrames: number;

  constructor(
    registry: AudioProcessorRegistry,
    sampleRate: number,
    channels: number,
    maxFrames = BLOCK_FRAMES,
  ) {
    this.registry = registry;
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.maxFrames = maxFrames;
    this.inputGain = new Ramp(1, maxFrames);
    this.gated = createBuffers(channels, maxFrames);
    this.time.sampleRate = sampleRate;
  }

  // Applies new settings. The first call sets every value at once; later
  // ones ramp and crossfade to them.
  configure(settings: AudioChainSettings, tempo: AudioTempo) {
    const host = {
      sampleRate: this.sampleRate,
      channels: this.channels,
      maxFrames: this.maxFrames,
    };
    const byId = new Map(this.stages.map((stage) => [stage.config.id, stage]));
    this.stages = settings.stages.map((config) => {
      const existing = byId.get(config.id);
      if (existing && existing.config.effectName === config.effectName) {
        existing.update(config);
        return existing;
      }
      return new ChainStage(config, this.registry.get(config.effectName), host);
    });
    for (const stage of this.stages) {
      // A bypassed stage still drains while it fades out.
      const tail = stage.dsp?.tailSeconds?.(stage.config, tempo) ?? 0;
      const latency =
        stage.dsp?.latencyFrames?.(stage.config, this.sampleRate) ?? 0;
      stage.drainFrames =
        Math.ceil(Math.max(0, tail) * this.sampleRate) +
        Math.max(0, Math.round(latency));
    }
    this.time.bpm = tempo.bpm;
    this.time.signature = tempo.signature;
    if (this.configured) {
      this.inputGain.set(
        settings.inputGain,
        Math.round(SWITCH_CROSSFADE_SECONDS * this.sampleRate),
      );
    } else {
      this.inputGain.jump(settings.inputGain);
    }
    this.configured = true;
    const delayFrames = Math.max(0, Math.round(settings.delayFrames));
    if (delayFrames !== this.delay.frames) {
      this.delay = {
        frames: delayFrames,
        lines: createBuffers(this.channels, delayFrames),
        at: 0,
      };
    }
    this.drain =
      this.stages.reduce((total, stage) => total + stage.drainFrames, 0) +
      delayFrames;
  }

  // The frames the chain keeps sounding for after its input falls silent:
  // its stages' tails and latency, and its compensation delay.
  get tailFrames() {
    return this.drain;
  }

  // Calls `visit` with the id of each stage Transient modulates, its level
  // at the end of the last block, 0 while the chain idles, and its hit's
  // seed.
  forEachTransient(visit: (id: string, level: number, hit: number) => void) {
    for (const stage of this.stages) {
      const level = stage.transientLevel;
      if (level !== undefined) {
        visit(stage.config.id, this.idle ? 0 : level, stage.transientHit);
      }
    }
  }

  // Drops every processor's state and the delay line, as after a seek.
  reset() {
    for (const stage of this.stages) {
      stage.reset();
    }
    this.inputGain.jump(this.inputGain.target);
    for (const line of this.delay.lines) {
      line.fill(0);
    }
    this.delay.at = 0;
    this.silentFrames = Number.POSITIVE_INFINITY;
  }

  // Processes `frames` frames of `input` into `output`; `time` gives the
  // timeline second of the block's first frame.
  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    frames: number,
    timeSeconds: number,
  ) {
    const silentInput = isSilent(input, frames);
    this.silentFrames = silentInput ? this.silentFrames + frames : 0;
    this.idle = silentInput && this.silentFrames - frames >= this.drain;
    if (this.idle) {
      // Idle: nothing left ringing, so nothing to run.
      this.inputGain.fill(frames);
      clearBuffers(output, frames);
      return;
    }

    const gainChanging = this.inputGain.changing;
    const gain = this.inputGain.fill(frames);
    for (let channel = 0; channel < this.channels; channel++) {
      const from = input[channel];
      const to = this.gated[channel];
      if (!gainChanging && this.inputGain.value === 1) {
        copyFrames(from, to, frames);
      } else {
        scaleBuffer(from, to, gain, frames);
      }
    }

    const time = this.time;
    time.timeSeconds = timeSeconds;
    let signal: readonly Float32Array[] = this.gated;
    for (let index = 0; index < this.stages.length; index++) {
      signal = this.stages[index].process(signal, frames, time);
    }

    if (!this.delay.frames) {
      copyBuffers(signal, output, frames);
      return;
    }
    const { lines, frames: length } = this.delay;
    let at = this.delay.at;
    for (let index = 0; index < frames; index++) {
      for (let channel = 0; channel < this.channels; channel++) {
        const line = lines[channel];
        output[channel][index] = line[at];
        line[at] = signal[channel][index];
      }
      at = at + 1 === length ? 0 : at + 1;
    }
    this.delay.at = at;
  }
}
