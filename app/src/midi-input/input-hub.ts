// The app's connection to the MIDI ports. MIDI starts off: Web MIDI is asked
// for when it's turned on, and while it's on the hub keeps a handler on each
// chosen input as devices come and go. The desktop app's webviews without Web
// MIDI read the ports natively instead (native-access.ts). Without either, or
// without permission, it never has any inputs, and its state says why.
import {
  loadDeviceMappings,
  type MidiDeviceMapping,
  matchDeviceMapping,
} from "./device-mappings.ts";
import { createPortBindings } from "./input-hub-ports.ts";
import type {
  MidiAccessLike,
  MidiAccessStatus,
  MidiInputHub,
  MidiInputInfo,
  MidiInputListener,
  MidiInputPort,
  MidiInputState,
  MidiInputTap,
} from "./input-hub-types.ts";
import { requestDesktopAccess } from "./native-access.ts";
import {
  browserStorage,
  type MidiDeviceChoice,
  type PrefsStorage,
  readMidiInputPreferences,
  writeMidiInputPreferences,
} from "./preferences.ts";

export type {
  MidiAccessLike,
  MidiAccessStatus,
  MidiInputHub,
  MidiInputInfo,
  MidiInputListener,
  MidiInputPort,
  MidiInputState,
  MidiInputTap,
} from "./input-hub-types.ts";

const NO_INPUTS: readonly MidiInputInfo[] = [];

/** How the UI names an input: what it was recognized as, or its port name. */
export function midiInputLabel({ name, mapping }: MidiInputInfo) {
  return mapping ? `${mapping.manufacturer} ${mapping.model}` : name;
}

/** The connected input `device` refers to: by name, then id among the same. */
export function findChosenInput(
  inputs: readonly MidiInputInfo[],
  device: MidiDeviceChoice,
) {
  const named = inputs.filter((input) => input.name === device.name);
  return named.find((input) => input.id === device.id) ?? named[0];
}

// The inputs to take notes from: none while off or while nothing listens.
function wantedInputs(
  { enabled, device }: MidiInputState,
  listening: boolean,
  inputs: readonly MidiInputInfo[],
) {
  if (!enabled || !listening) {
    return NO_INPUTS;
  }
  if (!device) {
    return inputs;
  }
  const chosen = findChosenInput(inputs, device);
  return chosen ? [chosen] : NO_INPUTS;
}

export function createMidiInputHub({
  requestAccess = requestPlatformAccess,
  loadMappings = loadDeviceMappings,
  storage = browserStorage(),
}: {
  requestAccess?: () => Promise<MidiAccessLike | undefined>;
  loadMappings?: () => Promise<MidiDeviceMapping[]>;
  storage?: PrefsStorage;
} = {}): MidiInputHub {
  const listeners = new Set<MidiInputListener>();
  const taps = new Set<MidiInputTap>();
  const stateListeners = new Set<() => void>();
  const updateBindings = createPortBindings(listeners, taps);
  let monitors = 0;
  let access: MidiAccessLike | undefined;
  let mappings: readonly MidiDeviceMapping[] = [];
  let state: MidiInputState = {
    ...readMidiInputPreferences(storage),
    access: "idle",
    inputs: NO_INPUTS,
  };

  function publish(next: Partial<MidiInputState>) {
    state = { ...state, ...next };
    for (const listener of stateListeners) {
      listener();
    }
  }

  function infoOf(port: MidiInputPort): MidiInputInfo {
    const name = port.name ?? "MIDI input";
    const mapping = matchDeviceMapping(name, mappings);
    return { id: port.id, name, ...(mapping ? { mapping } : {}) };
  }

  // Binds the wanted inputs and lets go of the rest, which lets the browser
  // close the ports while nothing plays them.
  function sync() {
    if (!access) {
      return;
    }
    const connected = new Map(
      [...access.inputs.values()]
        .filter((port) => port.state === "connected")
        .map((port) => [port.id, port]),
    );
    const inputs = [...connected.values()].map(infoOf);
    const wanted = wantedInputs(state, listeners.size > 0, inputs);
    const wantedIds = new Set(wanted.map((input) => input.id));
    const monitored = monitors && state.enabled ? inputs : wanted;
    updateBindings(connected, monitored, wantedIds);
    publish({ inputs });
  }

  async function start() {
    publish({ access: "requesting" });
    try {
      access = await requestAccess();
    } catch (error) {
      publish({ access: refusedStatus(error) });
      return;
    }
    if (!access) {
      publish({ access: "unavailable" });
      return;
    }
    access.onstatechange = sync;
    publish({ access: "ready" });
    sync();
    try {
      mappings = await loadMappings();
    } catch {
      // Every device still plays through the standard layout.
      return;
    }
    sync();
  }

  function savePreferences() {
    const { enabled, device } = state;
    writeMidiInputPreferences(storage, { enabled, device });
  }

  return {
    listen(listener) {
      listeners.add(listener);
      if (state.enabled && state.access === "idle") {
        void start();
      } else {
        sync();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          sync();
        }
      };
    },
    tap(tap) {
      taps.add(tap);
      return () => {
        taps.delete(tap);
      };
    },
    monitor() {
      monitors += 1;
      if (state.enabled && state.access === "idle") {
        void start();
      } else {
        sync();
      }
      let held = true;
      return () => {
        if (held) {
          held = false;
          monitors -= 1;
          sync();
        }
      };
    },
    subscribe(listener) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    getState: () => state,
    setEnabled(enabled) {
      if (enabled === state.enabled) {
        return;
      }
      publish({ enabled });
      savePreferences();
      // Turning it back on retries a refused request, as the permission may
      // have been granted since.
      if (
        enabled &&
        state.access !== "ready" &&
        state.access !== "requesting"
      ) {
        void start();
      } else {
        sync();
      }
    },
    chooseDevice(device) {
      publish({ device });
      savePreferences();
      sync();
    },
  };
}

function requestPlatformAccess() {
  const request = globalThis.navigator?.requestMIDIAccess;
  return request
    ? (request.call(navigator) as unknown as Promise<MidiAccessLike>)
    : requestDesktopAccess();
}

export const midiInputHub = createMidiInputHub();

// Why a request for MIDI access failed: refused, or not to be had at all.
function refusedStatus(error: unknown): MidiAccessStatus {
  const name = (error as { name?: string } | undefined)?.name;
  return name === "NotAllowedError" || name === "SecurityError"
    ? "denied"
    : "unavailable";
}
