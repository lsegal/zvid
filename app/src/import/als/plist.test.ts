import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { plistDataValue } from "./plist.ts";

type PlistObject =
  | { ascii: string }
  | { utf16: string }
  | { data: number[] }
  | { int: number }
  | { dict: [number, number][] };

/** Encodes a type nibble and length, using the 0x0f extended form past 14. */
function header(type: number, length: number): number[] {
  if (length < 0x0f) return [(type << 4) | length];
  return [(type << 4) | 0x0f, 0x11, length >> 8, length & 0xff];
}

function encode(object: PlistObject): number[] {
  if ("ascii" in object) {
    return [
      ...header(0x5, object.ascii.length),
      ...[...object.ascii].map((char) => char.charCodeAt(0)),
    ];
  }
  if ("utf16" in object) {
    return [
      ...header(0x6, object.utf16.length),
      ...[...object.utf16].flatMap((char) => {
        const code = char.charCodeAt(0);
        return [code >> 8, code & 0xff];
      }),
    ];
  }
  if ("data" in object) {
    return [...header(0x4, object.data.length), ...object.data];
  }
  if ("int" in object) return [0x10, object.int];
  return [
    ...header(0xd, object.dict.length),
    ...object.dict.map(([key]) => key),
    ...object.dict.map(([, value]) => value),
  ];
}

/** Builds a `bplist00` file with one-byte refs and two-byte offsets. */
function binaryPlist(objects: PlistObject[], topObject = 0): Uint8Array {
  const bytes = [..."bplist00"].map((char) => char.charCodeAt(0));
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(bytes.length);
    bytes.push(...encode(object));
  }
  const offsetTable = bytes.length;
  for (const offset of offsets) bytes.push(offset >> 8, offset & 0xff);
  const trailer = new Uint8Array(32);
  trailer[6] = 2;
  trailer[7] = 1;
  trailer[15] = objects.length;
  trailer[23] = topObject;
  trailer[30] = offsetTable >> 8;
  trailer[31] = offsetTable & 0xff;
  return Uint8Array.from([...bytes, ...trailer]);
}

function xmlPlist(body: string): Uint8Array {
  return new TextEncoder().encode(
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${body}</dict></plist>`,
  );
}

describe("plistDataValue (XML)", () => {
  it("decodes the base64 data after the key, ignoring whitespace", () => {
    const bytes = xmlPlist(
      "<key>other</key><data>AA==</data><key>jucePluginState</key><data>\n  AQID\n  BA==\n</data>",
    );
    assert.deepEqual(
      plistDataValue(bytes, "jucePluginState"),
      Uint8Array.from([1, 2, 3, 4]),
    );
  });

  it("returns null when the key is missing", () => {
    assert.equal(
      plistDataValue(xmlPlist("<key>other</key><data>AA==</data>"), "state"),
      null,
    );
  });

  it("returns null when the key's value is not data", () => {
    assert.equal(
      plistDataValue(xmlPlist("<key>state</key><string>x</string>"), "state"),
      null,
    );
  });

  it("returns null when the key is the last entry", () => {
    assert.equal(plistDataValue(xmlPlist("<key>state</key>"), "state"), null);
  });
});

describe("plistDataValue (binary)", () => {
  it("returns the data for an ASCII key", () => {
    const bytes = binaryPlist([
      { dict: [[1, 3]] },
      { ascii: "state" },
      { utf16: "unused" },
      { data: [9, 8, 7] },
    ]);
    assert.deepEqual(
      plistDataValue(bytes, "state"),
      Uint8Array.from([9, 8, 7]),
    );
  });

  it("matches UTF-16 keys and skips keys that are not strings", () => {
    const bytes = binaryPlist([
      {
        dict: [
          [1, 4],
          [2, 5],
          [3, 6],
        ],
      },
      { int: 7 },
      { utf16: "other" },
      { utf16: "Zustandé" },
      { data: [1] },
      { data: [2] },
      { data: [3, 4] },
    ]);
    assert.deepEqual(
      plistDataValue(bytes, "Zustandé"),
      Uint8Array.from([3, 4]),
    );
    assert.deepEqual(plistDataValue(bytes, "other"), Uint8Array.from([2]));
  });

  it("reads lengths of 15 or more from the extended length header", () => {
    const data = Array.from({ length: 300 }, (_, i) => i & 0xff);
    const bytes = binaryPlist([
      { dict: [[1, 2]] },
      { ascii: "a-long-state-key-name" },
      { data },
    ]);
    assert.deepEqual(
      plistDataValue(bytes, "a-long-state-key-name"),
      Uint8Array.from(data),
    );
  });

  it("returns a copy rather than a view into the file", () => {
    const bytes = binaryPlist([
      { dict: [[1, 2]] },
      { ascii: "state" },
      { data: [5] },
    ]);
    const value = plistDataValue(bytes, "state");
    assert.ok(value);
    value[0] = 0;
    assert.deepEqual(plistDataValue(bytes, "state"), Uint8Array.from([5]));
  });

  it("returns null when no key matches", () => {
    const bytes = binaryPlist([
      { dict: [[1, 2]] },
      { utf16: "other" },
      { data: [1] },
    ]);
    assert.equal(plistDataValue(bytes, "state"), null);
  });

  it("returns null when the key's value is not data", () => {
    const bytes = binaryPlist([
      { dict: [[1, 2]] },
      { ascii: "state" },
      { ascii: "text" },
    ]);
    assert.equal(plistDataValue(bytes, "state"), null);
  });

  it("returns null when the top object is not a dict", () => {
    const bytes = binaryPlist([{ data: [1] }]);
    assert.equal(plistDataValue(bytes, "state"), null);
  });

  it("returns null when the file is too short for a trailer", () => {
    const bytes = new TextEncoder().encode("bplist00".padEnd(39, "\0"));
    assert.equal(plistDataValue(bytes, "state"), null);
  });
});
