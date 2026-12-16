// A chain stage's modulated knobs (see chain.ts): each knob's swing away
// from its stored value by the stage's modulator, ramped over
// PARAMETER_RAMP_SECONDS like an edit so it never clicks. Runs in the audio
// thread, so nothing allocates once a stage's swings have been made.
import {
  PARAMETER_RAMP_SECONDS,
  Ramp,
  SWING_STEP_FRAMES,
} from "./chain-ramp.ts";
import {
  type ModulatedParameter,
  modulatedValue,
  StageModulator,
} from "./modulation.ts";
import type { AudioBlockTime, AudioStage } from "./processor.ts";

type SwingHost = { sampleRate: number; maxFrames: number };

// A knob's swing away from its stored value, ramped, and the values it
// gives over the block. A swing at rest leaves the knob at its stored value.
type Swing = {
  key: string;
  ramp: Ramp;
  parameter: ModulatedParameter;
  active: boolean;
  values: Float32Array;
  value: number;
};

// Whether `parameters` modulate the knob `key`.
function modulates(
  parameters: readonly ModulatedParameter[] | undefined,
  key: string,
) {
  if (!parameters) {
    return false;
  }
  for (let index = 0; index < parameters.length; index++) {
    if (parameters[index].key === key) {
      return true;
    }
  }
  return false;
}

// Fills a moving swung knob's `values` for the block: through its taper
// every SWING_STEP_FRAMES frames and at the block's last frame, and in a
// straight line in between.
function fillMovingSwing(swing: Swing, stored: Float32Array, frames: number) {
  const { values, parameter } = swing;
  const offsets = swing.ramp.values;
  let from = modulatedValue(stored[0], offsets[0], parameter);
  values[0] = from;
  for (let start = 0; start < frames - 1; start += SWING_STEP_FRAMES) {
    const end = Math.min(start + SWING_STEP_FRAMES, frames - 1);
    const to = modulatedValue(stored[end], offsets[end], parameter);
    const step = (to - from) / (end - start);
    for (let index = start + 1; index < end; index++) {
      values[index] = from + step * (index - start);
    }
    values[end] = to;
    from = to;
  }
  swing.value = values[frames - 1];
}

function isSwinging(ramp: Ramp) {
  return ramp.changing || ramp.value !== 0;
}

export class StageSwings {
  private readonly swings = new Map<string, Swing>();
  // The swings again, as an array to walk every block.
  private readonly swingList: Swing[] = [];
  private modulator: StageModulator | null = null;
  // Swings jump to their first values in the first block after a reset,
  // as the knobs do, and ramp from then on.
  private settled = false;
  private readonly host: SwingHost;
  // The stage's stored knob values' ramps.
  private readonly ramps: ReadonlyMap<string, Ramp>;

  constructor(host: SwingHost, ramps: ReadonlyMap<string, Ramp>) {
    this.host = host;
    this.ramps = ramps;
  }

  // The swing moving the knob `key` this block, if any.
  active(key: string) {
    const swing = this.swings.get(key);
    return swing?.active ? swing : undefined;
  }

  reset() {
    this.modulator?.reset();
    this.settled = false;
  }

  // Transient's level at the end of the last block (see StageModulator), or
  // undefined when Transient doesn't modulate the stage.
  transientLevel(config: AudioStage) {
    return config.modulation?.mode === "transient"
      ? (this.modulator?.level ?? 0)
      : undefined;
  }

  // The seed of the hit behind `transientLevel` (see StageModulator).
  get transientHit() {
    return this.modulator?.hitSeed ?? 0;
  }

  // Aims each modulated knob's swing at the modulator's value for the end
  // of the block. A knob no longer modulated swings back to its stored
  // value.
  modulate(
    config: AudioStage,
    input: readonly Float32Array[],
    frames: number,
    time: AudioBlockTime,
  ) {
    const rampFrames = this.settled
      ? Math.round(PARAMETER_RAMP_SECONDS * this.host.sampleRate)
      : 0;
    this.settled = true;
    const modulation = config.modulation;
    if (!modulation) {
      this.modulator = null;
      if (!this.swings.size) {
        return;
      }
    } else {
      this.modulator ??= new StageModulator(this.host.sampleRate);
    }
    const targets = modulation
      ? this.modulator?.advance(modulation, config.id, input, frames, time)
      : undefined;
    this.addSwings(modulation?.parameters);
    for (let index = 0; index < this.swingList.length; index++) {
      const swing = this.swingList[index];
      swing.ramp.set(targets?.get(swing.key) ?? 0, rampFrames);
    }
  }

  // Points each modulated knob's swing at its parameter, making one for a
  // knob that has none.
  private addSwings(parameters: readonly ModulatedParameter[] | undefined) {
    for (let index = 0; index < (parameters?.length ?? 0); index++) {
      const parameter = (parameters as readonly ModulatedParameter[])[index];
      const swing = this.swings.get(parameter.key);
      if (swing) {
        swing.parameter = parameter;
      } else if (this.ramps.has(parameter.key)) {
        const added: Swing = {
          key: parameter.key,
          ramp: new Ramp(0, this.host.maxFrames),
          parameter,
          active: false,
          values: new Float32Array(this.host.maxFrames),
          value: 0,
        };
        this.swings.set(parameter.key, added);
        this.swingList.push(added);
      }
    }
  }

  // Fills each swung knob's values for the block from its stored value's
  // ramp and its swing's. Swings that have settled back to none rest, and
  // are dropped once their knob is no longer modulated. A moving knob goes
  // through its taper every SWING_STEP_FRAMES frames and at the block's
  // last frame, and moves in a straight line in between; a still one goes
  // through it once. Adds each moving knob to `changingKeys`.
  apply(config: AudioStage, frames: number, changingKeys: Set<string>) {
    const modulated = config.modulation?.parameters;
    for (let at = 0; at < this.swingList.length; at++) {
      const swing = this.swingList[at];
      const { key, ramp } = swing;
      const base = this.ramps.get(key);
      swing.active = Boolean(base) && isSwinging(ramp);
      if (base && swing.active) {
        this.fill(swing, base, frames, changingKeys);
      } else if (!modulates(modulated, key)) {
        this.swings.delete(key);
        this.swingList.splice(at, 1);
        at -= 1;
      }
    }
  }

  private fill(
    swing: Swing,
    base: Ramp,
    frames: number,
    changingKeys: Set<string>,
  ) {
    const { key, ramp } = swing;
    const moving = ramp.changing || changingKeys.has(key);
    const offsets = ramp.fill(frames);
    const stored = base.values;
    if (!moving) {
      swing.value = modulatedValue(stored[0], offsets[0], swing.parameter);
      swing.values.fill(swing.value, 0, frames);
      return;
    }
    changingKeys.add(key);
    fillMovingSwing(swing, stored, frames);
  }
}
