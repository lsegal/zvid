// The handlers the MIDI input hub (see input-hub.ts) keeps on the input ports
// it binds: each passes what its port sends to the taps, and while the input
// is active, to the listeners.
import type {
  MidiInputInfo,
  MidiInputListener,
  MidiInputPort,
  MidiInputTap,
} from "./input-hub-types.ts";
import { parseMidiMessage } from "./messages.ts";

type Binding = { port: MidiInputPort; info: MidiInputInfo; active: boolean };

export function createPortBindings(
  listeners: ReadonlySet<MidiInputListener>,
  taps: ReadonlySet<MidiInputTap>,
) {
  const bound = new Map<string, Binding>();

  function disconnect(info: MidiInputInfo) {
    for (const listener of listeners) {
      listener.disconnected(info);
    }
  }

  function release(id: string, { port, info, active }: Binding) {
    port.onmidimessage = null;
    bound.delete(id);
    if (active) {
      disconnect(info);
    }
  }

  function deliver(entry: Binding, data: Uint8Array) {
    for (const tap of taps) {
      tap(entry.info, data, entry.active);
    }
    const message = entry.active && parseMidiMessage(data);
    if (!message) {
      return;
    }
    const claimant = [...listeners].find((listener) =>
      listener.claims?.(entry.info, message),
    );
    for (const listener of claimant ? [claimant] : listeners) {
      listener.message(entry.info, message);
    }
  }

  function bind(port: MidiInputPort, info: MidiInputInfo, active: boolean) {
    const added = { port, info, active };
    bound.set(info.id, added);
    port.onmidimessage = (event) => {
      if (event.data) {
        deliver(added, event.data);
      }
    };
  }

  /**
   * Binds the `monitored` inputs among the `connected` ports, delivering
   * messages from those in `wantedIds`, and lets go of the rest.
   */
  return function update(
    connected: ReadonlyMap<string, MidiInputPort>,
    monitored: readonly MidiInputInfo[],
    wantedIds: ReadonlySet<string>,
  ) {
    const boundIds = new Set(monitored.map((input) => input.id));
    for (const [id, entry] of bound) {
      if (!boundIds.has(id) || connected.get(id) !== entry.port) {
        release(id, entry);
      }
    }
    for (const info of monitored) {
      const port = connected.get(info.id);
      const entry = bound.get(info.id);
      const active = wantedIds.has(info.id);
      if (entry) {
        if (entry.active && !active) {
          disconnect(entry.info);
        }
        entry.info = info;
        entry.active = active;
      } else if (port) {
        bind(port, info, active);
      }
    }
  };
}
