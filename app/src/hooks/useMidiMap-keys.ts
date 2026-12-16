import { patchProjectState } from "../app/session-project.ts";
import { pressKeyMapTarget } from "../key-map.ts";
import type { MidiInputInfo } from "../midi-input/input-hub.ts";
import type { MidiKeyEvent } from "../midi-input/keyboard-layout.ts";
import { mpeInputFor } from "../midi-input/mpe.ts";
import {
  assignMidiMapping,
  learnMidiMappingsMpe,
  type MidiMapKey,
  midiMappingMatches,
} from "../midi-map.ts";
import { fireMappedButtons } from "./useKeyMap.ts";
import { heldKeyId, type MidiMapLatest } from "./useMidiMap-knobs.ts";

type SetHeldPads = (
  update: (held: ReadonlySet<string>) => ReadonlySet<string>,
) => void;

// How the mappings read a key of `input`, from what its device has shown so far.
function mapKeyOf(
  mpeOwner: object,
  input: MidiInputInfo,
  { channel, pitch }: MidiKeyEvent,
): MidiMapKey {
  const mpe = mpeInputFor(mpeOwner, input.id);
  return {
    note: pitch,
    channel,
    zoneOf: mpe.zoneNameOf,
    isMpe: mpe.isActive(),
  };
}

// The buttons a key drives, leaving out any that are gone.
function targetsOf(latest: MidiMapLatest, key: MidiMapKey) {
  const { effects: current, midiMappings: mappings } = latest;
  return (mappings ?? []).flatMap((mapping) =>
    midiMappingMatches(mapping, key) &&
    pressKeyMapTarget(current, mapping.target)
      ? [mapping.target]
      : [],
  );
}

// Assigns a key to the selected button while mapping.
function assignKey(latest: MidiMapLatest, mapKey: MidiMapKey) {
  const { selected: target } = latest;
  if (!target || target.kind === "number") {
    return;
  }
  const { note, channel, isMpe } = mapKey;
  latest.commitProjectChange("Map MIDI Key", (current) =>
    patchProjectState(current, {
      midiMappings: assignMidiMapping(current.midiMappings, {
        note,
        channel,
        ...(isMpe ? { mpe: true as const } : {}),
        target,
      }),
    }),
  );
}

// A mapping made before the device was seen to be MPE saves that it is, as one
// made after does, so it matches from the first press next time.
function learnMpe(latest: MidiMapLatest, mapKey: MidiMapKey) {
  if (
    learnMidiMappingsMpe(latest.midiMappings, mapKey) === latest.midiMappings
  ) {
    return;
  }
  latest.amendProject((current) =>
    patchProjectState(current, {
      midiMappings: learnMidiMappingsMpe(current.midiMappings, mapKey),
    }),
  );
}

// Calls `remove` for each of `ids` that belongs to `input`.
function deleteForInput(
  ids: Iterable<string>,
  input: MidiInputInfo,
  remove: (id: string) => void,
) {
  for (const id of [...ids]) {
    if (id.startsWith(`${input.id}:`)) {
      remove(id);
    }
  }
}

type KeyInputs = {
  latestRef: { readonly current: MidiMapLatest };
  mpeOwner: object;
  setHeldPads: SetHeldPads;
};

// The MIDI Map's keys: claiming them, assigning them while mapping, and
// pressing the buttons they're mapped to.
export function createMidiMapKeys({
  latestRef,
  mpeOwner,
  setHeldPads,
}: KeyInputs) {
  // The keys down that this heard, with the pads each holds.
  const heldKeys = new Map<string, readonly string[]>();
  // The keys down whose press this claimed. Only their releases are claimed,
  // since a release kept from whoever heard the press leaves its note on.
  const claimedKeys = new Set<string>();

  const releaseKey = (id: string) => {
    const pads = heldKeys.get(id);
    heldKeys.delete(id);
    if (!pads?.length) {
      return;
    }
    const stillHeld = new Set([...heldKeys.values()].flat());
    setHeldPads((held) => {
      const next = new Set(held);
      for (const pad of pads.filter((item) => !stillHeld.has(item))) {
        next.delete(pad);
      }
      return next;
    });
  };

  const pressKey = (id: string, mapKey: MidiMapKey) => {
    const latest = latestRef.current;
    if (latest.active) {
      heldKeys.set(id, []);
      assignKey(latest, mapKey);
      return;
    }
    learnMpe(latest, mapKey);
    const { pads } = fireMappedButtons(
      targetsOf(latest, mapKey),
      latest.effects,
      latest.editEffects,
    );
    heldKeys.set(id, pads);
    if (pads.length) {
      setHeldPads((held) => new Set([...held, ...pads]));
    }
  };

  return {
    // Whether a key of `input` is down, other than the one `exceptId` names.
    keyHeldFor(input: MidiInputInfo, exceptId: string) {
      return [...heldKeys.keys()].some(
        (id) => id !== exceptId && id.startsWith(`${input.id}:`),
      );
    },
    claims(input: MidiInputInfo, key: MidiKeyEvent) {
      const mpe = mpeInputFor(mpeOwner, input.id);
      const id = heldKeyId(input, key);
      if (!key.down) {
        mpe.released(key.channel, key.pitch);
        return claimedKeys.delete(id);
      }
      mpe.pressed(key.channel, key.pitch);
      const claimed =
        latestRef.current.active ||
        targetsOf(latestRef.current, mapKeyOf(mpeOwner, input, key)).length > 0;
      if (claimed) {
        claimedKeys.add(id);
      } else {
        claimedKeys.delete(id);
      }
      return claimed;
    },
    message(input: MidiInputInfo, key: MidiKeyEvent) {
      const id = heldKeyId(input, key);
      releaseKey(id);
      if (key.down) {
        pressKey(id, mapKeyOf(mpeOwner, input, key));
      }
    },
    disconnected(input: MidiInputInfo) {
      deleteForInput(heldKeys.keys(), input, releaseKey);
      deleteForInput(claimedKeys, input, (id) => claimedKeys.delete(id));
    },
  };
}
