// MIDI Polyphonic Expression, as one device plays it: each note gets a member
// channel of its own within a lower or upper zone, so a channel's pitch bend,
// pressure and CC 74 (slide, or timbre) are that note's alone, and the zone's
// manager channel speaks for every note in the zone.
//
// A device says it plays MPE with an MPE Configuration Message, but usually
// when it starts up, before the app is listening. So a device that hasn't
// sent one counts as MPE, in the specification's default zone, once it has
// played on two member channels. A keyboard on one channel, or keys on the
// first channel with pads on the tenth, never does, and its wheel and pressure
// keep doing nothing.
import type { ExpressionSample } from "../midi-clip.ts";
import type { MidiMessage } from "./messages.ts";
import { createChannelStates, resetExpression } from "./mpe-channels.ts";
import {
  CC_DATA_LSB,
  CC_DATA_MSB,
  CC_RPN_LSB,
  CC_RPN_MSB,
  receiveRpnData,
} from "./mpe-rpn.ts";
import { defaultZones, zoneOf, zoneSample } from "./mpe-zones.ts";

const CC_TIMBRE = 74;
/** Where a pitch bend rests: a wheel springs back to it. */
export const BEND_CENTER = 8192;

export type MpeInput = {
  /** Reads a bend, pressure, CC 74 or configuration message. */
  receive: (message: MidiMessage) => void;
  pressed: (channel: number, pitch: number) => void;
  released: (channel: number, pitch: number) => void;
  /** Whether the device has been shown to play MPE. */
  isActive: () => boolean;
  /** The zone `channel` belongs to, or undefined outside every zone. */
  zoneNameOf: (channel: number) => "lower" | "upper" | undefined;
  /** A channel's expression now, or undefined outside every zone. */
  sampleOf: (channel: number) => ExpressionSample | undefined;
  /** Forgets every held note, keeping the zones, as when a device goes away. */
  releaseAll: () => void;
};

function normalizedBend(value: number) {
  const offset = value - BEND_CENTER;
  // Fourteen bits reach one step further down than up.
  return offset / (offset < 0 ? BEND_CENTER : BEND_CENTER - 1);
}

export function createMpeInput(): MpeInput {
  const zones = defaultZones();
  const channels = createChannelStates(zones);
  const { stateOf } = channels;
  const playedMembers = new Set<number>();

  function receiveData(channel: number, controller: number, value: number) {
    const { rpn } = stateOf(channel);
    if (receiveRpnData(zones, rpn, channel, { controller, value })) {
      channels.resetAll();
    }
  }

  function receiveCc(channel: number, controller: number, value: number) {
    if (controller === CC_RPN_MSB) {
      stateOf(channel).rpn.msb = value;
    } else if (controller === CC_RPN_LSB) {
      stateOf(channel).rpn.lsb = value;
    } else if (controller === CC_DATA_MSB || controller === CC_DATA_LSB) {
      receiveData(channel, controller, value);
    } else if (controller === CC_TIMBRE) {
      setExpression(channel, "timbre", value / 127);
    }
  }

  // A zone's pressure and timbre are whichever of its manager's or a note's
  // channel spoke last. Bends add up, as a wheel moves notes already sliding.
  function setExpression(
    channel: number,
    name: "bend" | "pressure" | "timbre",
    value: number,
  ) {
    const target = zoneOf(zones, channel);
    if (!target) {
      return;
    }
    if (channel === target.manager) {
      target.managerExpression[name] = value;
      if (name !== "bend") {
        channels.clearMembers(target, name);
      }
    } else {
      stateOf(channel)[name] = value;
    }
  }

  return {
    receive(message) {
      if (message.type === "pitchbend") {
        setExpression(message.channel, "bend", normalizedBend(message.value));
      } else if (message.type === "pressure") {
        setExpression(message.channel, "pressure", message.value / 127);
      } else if (message.type === "cc") {
        receiveCc(message.channel, message.controller, message.value);
      }
    },
    pressed(channel, pitch) {
      stateOf(channel).notes.add(pitch);
      const target = zoneOf(zones, channel);
      if (target && channel !== target.manager) {
        playedMembers.add(channel);
      }
    },
    released(channel, pitch) {
      const state = stateOf(channel);
      state.notes.delete(pitch);
      if (!state.notes.size) {
        // The next note on the channel starts from what's sent before it.
        resetExpression(state);
      }
    },
    isActive() {
      return zones.configured
        ? Boolean(zones.lower || zones.upper)
        : playedMembers.size >= 2;
    },
    zoneNameOf(channel) {
      const target = zoneOf(zones, channel);
      if (!target) {
        return undefined;
      }
      return target === zones.lower ? "lower" : "upper";
    },
    sampleOf(channel) {
      const target = zoneOf(zones, channel);
      if (!target) {
        return undefined;
      }
      return zoneSample(
        target,
        channel === target.manager ? undefined : stateOf(channel),
      );
    },
    releaseAll() {
      channels.releaseAll();
      for (const target of [zones.lower, zones.upper]) {
        if (target) {
          target.managerExpression = { bend: 0 };
        }
      }
    },
  };
}

const inputsByOwner = new WeakMap<object, Map<string, MpeInput>>();

/**
 * The MPE state of input `id` of `owner`, a MIDI hub: a device's zones outlive
 * the piano roll that heard them, since it won't send them again.
 */
export function mpeInputFor(owner: object, id: string) {
  let inputs = inputsByOwner.get(owner);
  if (!inputs) {
    inputs = new Map();
    inputsByOwner.set(owner, inputs);
  }
  let input = inputs.get(id);
  if (!input) {
    input = createMpeInput();
    inputs.set(id, input);
  }
  return input;
}
