import assert from "node:assert/strict";
import { test } from "node:test";
import { mappingProblems } from "./device-mapping-problems.ts";
import type {
  MidiControlEntry,
  MidiDeviceMapping,
} from "./device-mapping-schema.ts";

function device(
  fields: Partial<MidiDeviceMapping> = {},
  ...controls: Partial<MidiControlEntry>[]
): MidiDeviceMapping {
  return {
    id: "test-device",
    manufacturer: "Acme",
    model: "Keys",
    portNames: ["acme keys"],
    source: {
      url: "https://example.com/manual",
      title: "Manual",
      verification: "documented",
    },
    controls: controls.length
      ? (controls as MidiControlEntry[])
      : [{ name: "Knob", kind: "knob", type: "cc", channel: 1, number: 1 }],
    ...fields,
  };
}

const knob = { kind: "knob", type: "cc", channel: 1, number: 1 } as const;

test("a valid mapping has no problems", () => {
  assert.deepEqual(mappingProblems(device()), []);
});

test("a mapping needs a port name", () => {
  assert.deepEqual(mappingProblems(device({ portNames: [] })), [
    "test-device: needs a port name",
  ]);
  const noPorts = device();
  delete (noPorts as Partial<MidiDeviceMapping>).portNames;
  assert.deepEqual(mappingProblems(noPorts), [
    "test-device: needs a port name",
  ]);
});

test("a mapping needs controls", () => {
  assert.deepEqual(mappingProblems(device({ controls: [] })), [
    "test-device: needs controls",
  ]);
  const noControls = device();
  delete (noControls as Partial<MidiDeviceMapping>).controls;
  assert.deepEqual(mappingProblems(noControls), [
    "test-device: needs controls",
  ]);
});

test("every control needs a name", () => {
  assert.deepEqual(mappingProblems(device({}, { ...knob, name: "" })), [
    "test-device: control without a name",
  ]);
});

test("a control's message type must be known", () => {
  assert.deepEqual(
    mappingProblems(
      device(
        {},
        {
          name: "Thing",
          kind: "button",
          type: "aftertouch" as MidiControlEntry["type"],
          channel: 1,
        },
      ),
    ),
    ["test-device: Thing: unknown type aftertouch"],
  );
});

test("a run's count must be a positive whole number", () => {
  for (const count of [0, -1, 1.5]) {
    assert.deepEqual(
      mappingProblems(device({}, { ...knob, name: "Knob {n}", count })),
      ["test-device: Knob {n}: bad count"],
      `count ${count}`,
    );
  }
});

test("only a cc control can be relative", () => {
  assert.deepEqual(
    mappingProblems(
      device(
        {},
        {
          name: "Pad",
          kind: "pad",
          type: "note",
          channel: 1,
          number: 36,
          relative: "twos-complement",
        },
      ),
    ),
    ["test-device: Pad: only a cc control can be relative"],
  );
  assert.deepEqual(
    mappingProblems(
      device(
        {},
        {
          ...knob,
          name: "Encoder",
          kind: "encoder",
          relative: "sign-magnitude",
        },
      ),
    ),
    [],
  );
});

test("a numbered control's run must stay within 0 to 127", () => {
  assert.deepEqual(
    mappingProblems(
      device({}, { ...knob, name: "Knob {n}", number: 120, count: 8 }),
    ),
    [],
  );
  assert.deepEqual(
    mappingProblems(
      device({}, { ...knob, name: "Knob {n}", number: 121, count: 8 }),
    ),
    ["test-device: Knob {n}: number out of 0 to 127"],
  );
  assert.deepEqual(
    mappingProblems(device({}, { ...knob, name: "Knob", number: undefined })),
    [
      "test-device: Knob: only note and cc messages have a number",
      "test-device: Knob: number out of 0 to 127",
    ],
  );
});

test("the same message on another channel is not a duplicate", () => {
  assert.deepEqual(
    mappingProblems(
      device(
        {},
        { ...knob, name: "A" },
        { ...knob, name: "B", channel: 2 },
        { ...knob, name: "C", type: "note" },
      ),
    ),
    [],
  );
  assert.deepEqual(
    mappingProblems(device({}, { ...knob, name: "A" }, { ...knob, name: "B" })),
    ["test-device: B: another control sends cc:1:1"],
  );
});
