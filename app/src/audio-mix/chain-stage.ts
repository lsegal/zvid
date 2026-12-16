// One stage of an audio chain (see chain.ts): an effect's processor, its
// ramped knobs and swings, the crossfade when a switch changes, and its
// wet/dry fade when bypassed or enabled. Runs in the audio thread, so
// nothing here allocates once the stage has warmed up.
import {
  blendBuffers,
  clearBuffers,
  createBuffers,
  isSilent,
  mixWetBuffers,
  PARAMETER_RAMP_SECONDS,
  Ramp,
  SWITCH_CROSSFADE_SECONDS,
} from "./chain-ramp.ts";
import { StageSwings } from "./chain-swings.ts";
import type {
  AudioBlockTime,
  AudioEffectDsp,
  AudioEffectProcessor,
  AudioParameterBlock,
  AudioStage,
} from "./processor.ts";

export type StageHost = {
  sampleRate: number;
  channels: number;
  maxFrames: number;
};

type ProcessorSlot = {
  processor: AudioEffectProcessor;
  switches: Readonly<Record<string, string>>;
};

type RampEntry = { key: string; ramp: Ramp };

function sameSwitches(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
) {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => a[key] === b[key])
  );
}

export class ChainStage implements AudioParameterBlock {
  config: AudioStage;
  readonly dsp: AudioEffectDsp | undefined;
  private readonly ramps = new Map<string, Ramp>();
  // The ramps again, as an array to walk every block.
  private readonly rampList: RampEntry[] = [];
  private readonly swings: StageSwings;
  private readonly changingKeys = new Set<string>();
  private readonly zeros: Float32Array;
  private readonly wet: Ramp;
  private current: ProcessorSlot | null = null;
  private fading: { slot: ProcessorSlot; weight: Ramp } | null = null;
  // A processor no longer running, kept to reset and reuse for the next
  // sound rather than made afresh in the audio thread.
  private spare: ProcessorSlot | null = null;
  // The switches the processor being run reads.
  private switches: Readonly<Record<string, string>>;
  private readonly output: Float32Array[];
  private readonly faded: Float32Array[];
  // Frames since its input last made a sound.
  private silentFrames = Number.POSITIVE_INFINITY;
  drainFrames = 0;
  private readonly host: StageHost;

  constructor(
    config: AudioStage,
    dsp: AudioEffectDsp | undefined,
    host: StageHost,
  ) {
    this.host = host;
    this.config = config;
    this.dsp = dsp;
    this.switches = config.switches;
    this.zeros = new Float32Array(host.maxFrames);
    this.wet = new Ramp(config.enabled ? 1 : 0, host.maxFrames);
    this.output = createBuffers(host.channels, host.maxFrames);
    this.faded = createBuffers(host.channels, host.maxFrames);
    this.swings = new StageSwings(host, this.ramps);
    for (const [key, value] of Object.entries(config.numbers)) {
      this.addRamp(key, value);
    }
  }

  private addRamp(key: string, value: number) {
    const ramp = new Ramp(value, this.host.maxFrames);
    this.ramps.set(key, ramp);
    this.rampList.push({ key, ramp });
  }

  update(config: AudioStage) {
    const rampFrames = Math.round(
      PARAMETER_RAMP_SECONDS * this.host.sampleRate,
    );
    const fadeFrames = Math.round(
      SWITCH_CROSSFADE_SECONDS * this.host.sampleRate,
    );
    for (const [key, value] of Object.entries(config.numbers)) {
      const ramp = this.ramps.get(key);
      if (ramp) {
        ramp.set(value, rampFrames);
      } else {
        this.addRamp(key, value);
      }
    }
    if (this.current && !sameSwitches(this.config.switches, config.switches)) {
      this.fadeOutCurrent(this.current, fadeFrames);
    }
    this.wet.set(config.enabled ? 1 : 0, fadeFrames);
    this.config = config;
  }

  // Fades `current` out over `fadeFrames`, for a fresh processor at the new
  // switches to take over.
  private fadeOutCurrent(current: ProcessorSlot, fadeFrames: number) {
    if (this.fading) {
      this.release(this.fading.slot);
    }
    const weight = new Ramp(1, this.host.maxFrames);
    weight.set(0, fadeFrames);
    this.fading = { slot: current, weight };
    this.current = null;
  }

  // Keeps `slot`'s processor to reuse, unless one is already kept.
  private release(slot: ProcessorSlot) {
    this.spare ??= slot;
  }

  // Stops the running processors, keeping one to reuse.
  private stop() {
    if (this.current) {
      this.release(this.current);
      this.current = null;
    }
    if (this.fading) {
      this.release(this.fading.slot);
      this.fading = null;
    }
  }

  // A processor at the stage's switches, as it was when made: the kept one
  // reset, or a new one when none is kept.
  private start(dsp: AudioEffectDsp): ProcessorSlot {
    const spare = this.spare;
    if (spare) {
      this.spare = null;
      spare.processor.reset();
      spare.switches = this.config.switches;
      return spare;
    }
    return {
      processor: dsp.createProcessor(this.host.sampleRate, this.host.channels),
      switches: this.config.switches,
    };
  }

  reset() {
    this.stop();
    this.silentFrames = Number.POSITIVE_INFINITY;
    this.wet.jump(this.wet.target);
    for (const ramp of this.ramps.values()) {
      ramp.jump(ramp.target);
    }
    this.swings.reset();
  }

  number(key: string) {
    const swing = this.swings.active(key);
    return swing ? swing.values : (this.ramps.get(key)?.values ?? this.zeros);
  }

  value(key: string) {
    const swing = this.swings.active(key);
    return swing ? swing.value : (this.ramps.get(key)?.value ?? 0);
  }

  changing(key: string) {
    return this.changingKeys.has(key);
  }

  switch(key: string) {
    return this.switches[key] ?? "";
  }

  // Transient's level at the end of the last block (see StageModulator), or
  // undefined when Transient doesn't modulate the stage.
  get transientLevel() {
    return this.swings.transientLevel(this.config);
  }

  // The seed of the hit behind `transientLevel` (see StageModulator).
  get transientHit() {
    return this.swings.transientHit;
  }

  // Advances every ramp by the block; number() then reads the block.
  private advanceRamps(frames: number) {
    this.changingKeys.clear();
    for (let index = 0; index < this.rampList.length; index++) {
      const { key, ramp } = this.rampList[index];
      if (ramp.changing) {
        this.changingKeys.add(key);
      }
      ramp.fill(frames);
    }
  }

  // Processes `input` into this stage's output buffers and returns them.
  process(
    input: readonly Float32Array[],
    frames: number,
    time: AudioBlockTime,
  ): readonly Float32Array[] {
    if (!this.dsp) {
      return input;
    }
    const silent = isSilent(input, frames);
    this.silentFrames = silent ? this.silentFrames + frames : 0;
    this.swings.modulate(this.config, input, frames, time);
    this.advanceRamps(frames);
    this.swings.apply(this.config, frames, this.changingKeys);
    const wetChanging = this.wet.changing;
    const wet = this.wet.fill(frames);

    if (silent && this.silentFrames - frames >= this.drainFrames) {
      this.stop();
      this.wet.jump(this.wet.target);
      clearBuffers(this.output, frames);
      return this.output;
    }
    if (!wetChanging && this.wet.value === 0) {
      this.stop();
      return input;
    }

    this.current ??= this.start(this.dsp);
    this.run(this.current, input, this.output, frames, time);
    this.runFading(input, frames, time);

    if (wetChanging || this.wet.value !== 1) {
      mixWetBuffers(this.output, input, wet, frames);
    }
    return this.output;
  }

  // Runs the processor fading out after a switch change, if any, and
  // crossfades the output from it.
  private runFading(
    input: readonly Float32Array[],
    frames: number,
    time: AudioBlockTime,
  ) {
    if (!this.fading) {
      return;
    }
    const { slot, weight } = this.fading;
    this.run(slot, input, this.faded, frames, time);
    blendBuffers(this.output, this.faded, weight.fill(frames), frames);
    if (!weight.changing) {
      this.release(slot);
      this.fading = null;
    }
  }

  private run(
    slot: ProcessorSlot,
    input: readonly Float32Array[],
    output: Float32Array[],
    frames: number,
    time: AudioBlockTime,
  ) {
    this.switches = slot.switches;
    slot.processor.process(input, output, frames, this, time);
  }
}
