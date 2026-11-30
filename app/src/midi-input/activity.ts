// What the MIDI activity lights show (#1693): when each input last sent
// something, and what. Messages only record a time; subscribers hear about
// them at most once an animation frame, and again each frame while a light
// is still lit, so a clock or a CC sweep costs one update a frame, not one a
// message.
import {
  type MidiInputHub,
  type MidiInputInfo,
  midiInputHub,
  midiInputLabel,
} from "./input-hub.ts";

/** How long a light stays lit after a message. */
export const MIDI_ACTIVITY_DECAY_MS = 120;

const ACTIVE_SENSING = 0xfe;

export type MidiActivityEntry = {
  at: number;
  device: string;
  summary: string;
};

export type MidiActivity = {
  record: (
    input: MidiInputInfo,
    data: ArrayLike<number>,
    active: boolean,
  ) => void;
  // The last message from `deviceId`, or from any active input without one.
  last: (deviceId?: string) => MidiActivityEntry | undefined;
  isLit: (deviceId?: string) => boolean;
  subscribe: (listener: () => void) => () => void;
};

const SYSTEM_NAMES: Record<number, string> = {
  240: "SysEx",
  241: "MIDI Time Code",
  242: "Song Position",
  243: "Song Select",
  246: "Tune Request",
  248: "Clock",
  250: "Start",
  251: "Continue",
  252: "Stop",
  254: "Active Sensing",
  255: "Reset",
};

/** A message's type, channel and numbers, as the lights' tooltips read. */
export function describeMidiData(data: ArrayLike<number>) {
  const status = data[0] ?? 0;
  if (status >= 0xf0) {
    return SYSTEM_NAMES[status] ?? "System message";
  }
  const channel = `channel ${(status & 0x0f) + 1}`;
  const first = data[1] ?? 0;
  const second = data[2] ?? 0;
  switch (status & 0xf0) {
    case 0x80:
      return `Note Off, ${channel}, note ${first}`;
    case 0x90:
      return second === 0
        ? `Note Off, ${channel}, note ${first}`
        : `Note On, ${channel}, note ${first}, velocity ${second}`;
    case 0xa0:
      return `Poly Pressure, ${channel}, note ${first}, value ${second}`;
    case 0xb0:
      return `CC ${first}, ${channel}, value ${second}`;
    case 0xc0:
      return `Program Change, ${channel}, program ${first}`;
    case 0xd0:
      return `Channel Pressure, ${channel}, value ${first}`;
    case 0xe0:
      return `Pitch Bend, ${channel}, value ${((second << 7) | first) - 8192}`;
    default:
      return "Unknown message";
  }
}

/** How long ago `at` was, for a tooltip. */
export function formatActivityAge(ms: number) {
  if (ms < 1000) {
    return "just now";
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)} s ago`;
  }
  return `${Math.floor(ms / 60_000)} min ago`;
}

export function createMidiActivity({
  now = () => performance.now(),
  requestFrame = (callback: () => void) => {
    if (globalThis.requestAnimationFrame) {
      globalThis.requestAnimationFrame(callback);
    } else {
      setTimeout(callback, 16);
    }
  },
}: {
  now?: () => number;
  requestFrame?: (callback: () => void) => void;
} = {}): MidiActivity {
  const devices = new Map<string, MidiActivityEntry>();
  const listeners = new Set<() => void>();
  let latest: MidiActivityEntry | undefined;
  let newest = Number.NEGATIVE_INFINITY;
  let scheduled = false;

  const lit = (entry: MidiActivityEntry | undefined) =>
    entry !== undefined && now() - entry.at < MIDI_ACTIVITY_DECAY_MS;

  function flush() {
    scheduled = false;
    for (const listener of listeners) {
      listener();
    }
    // Once more each frame while any light is lit, so it goes out on time.
    if (now() - newest < MIDI_ACTIVITY_DECAY_MS) {
      schedule();
    }
  }

  function schedule() {
    if (!scheduled) {
      scheduled = true;
      requestFrame(flush);
    }
  }

  return {
    record(input, data, active) {
      // A keyboard's keepalive, every 300 ms whether it's played or not.
      if (data[0] === ACTIVE_SENSING) {
        return;
      }
      const entry = {
        at: now(),
        device: midiInputLabel(input),
        summary: describeMidiData(data),
      };
      devices.set(input.id, entry);
      if (active) {
        latest = entry;
      }
      newest = entry.at;
      schedule();
    },
    last: (deviceId) =>
      deviceId === undefined ? latest : devices.get(deviceId),
    isLit: (deviceId) =>
      lit(deviceId === undefined ? latest : devices.get(deviceId)),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** An activity store fed by every message `hub` hears. */
export function connectMidiActivity(
  hub: MidiInputHub,
  activity = createMidiActivity(),
) {
  hub.tap(activity.record);
  return activity;
}

export const midiActivity = connectMidiActivity(midiInputHub);
