// What each channel of an MPE device has said (see mpe.ts): its expression,
// the notes held on it and the registered parameter it has selected.
import type { RpnSelection } from "./mpe-rpn.ts";
import {
  type ChannelExpression,
  type Zone,
  type Zones,
  zoneOf,
} from "./mpe-zones.ts";

export type ChannelState = ChannelExpression & {
  notes: Set<number>;
  rpn: RpnSelection;
};

// Forgets what a channel has said, its bend back at rest.
export function resetExpression(state: ChannelExpression) {
  state.bend = 0;
  delete state.pressure;
  delete state.timbre;
}

export function createChannelStates(zones: Zones) {
  const channels = new Map<number, ChannelState>();
  return {
    stateOf(channel: number) {
      let state = channels.get(channel);
      if (!state) {
        state = { bend: 0, notes: new Set(), rpn: {} };
        channels.set(channel, state);
      }
      return state;
    },
    // Clears what a zone's members said of `name`, which its manager just
    // spoke over.
    clearMembers(target: Zone, name: "pressure" | "timbre") {
      for (const [channel, state] of channels) {
        if (channel !== target.manager && zoneOf(zones, channel) === target) {
          delete state[name];
        }
      }
    },
    /** Forgets what every channel has said, as when the zones change. */
    resetAll() {
      for (const state of channels.values()) {
        resetExpression(state);
      }
    },
    /** Forgets every held note too. */
    releaseAll() {
      for (const state of channels.values()) {
        state.notes.clear();
        resetExpression(state);
      }
    },
  };
}
