// Reads one data value from the top-level dict of an XML or binary property
// list, as ZVID Capture's AU state is saved.

import { child, parseXml } from "./xml.ts";

/** The `<data>` value of `key` in a top-level XML or binary plist dict. */
export function plistDataValue(
  bytes: Uint8Array,
  key: string,
): Uint8Array | null {
  const text = new TextDecoder().decode(bytes.subarray(0, 8));
  if (text === "bplist00") return binaryPlistDataValue(bytes, key);

  const dict = child(parseXml(new TextDecoder().decode(bytes)), "dict");
  const entries = dict?.children ?? [];
  const index = entries.findIndex(
    (entry) => entry.name === "key" && entry.text === key,
  );
  const value = entries[index + 1];
  if (index < 0 || value?.name !== "data") return null;
  const binary = atob(value.text.replace(/\s+/g, ""));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Reads one data value from a `bplist00` file's top-level dict. */
function binaryPlistDataValue(
  bytes: Uint8Array,
  key: string,
): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint = (offset: number, size: number) => {
    let value = 0;
    for (let i = 0; i < size; i++) value = value * 256 + bytes[offset + i];
    return value;
  };
  const trailer = bytes.length - 32;
  if (trailer < 8) return null;
  const offsetSize = view.getUint8(trailer + 6);
  const refSize = view.getUint8(trailer + 7);
  const topObject = uint(trailer + 16, 8);
  const offsetTable = uint(trailer + 24, 8);
  const objectOffset = (ref: number) =>
    uint(offsetTable + ref * offsetSize, offsetSize);

  // Returns the object's type nibble and where its length-prefixed body starts.
  const header = (offset: number) => {
    const marker = bytes[offset];
    let length = marker & 0x0f;
    let start = offset + 1;
    if (length === 0x0f) {
      const size = 2 ** (bytes[start] & 0x0f);
      length = uint(start + 1, size);
      start += 1 + size;
    }
    return { type: marker >> 4, length, start };
  };
  const object = (ref: number) => header(objectOffset(ref));
  const string = (ref: number) => {
    const { type, length, start } = object(ref);
    if (type === 0x5) {
      return new TextDecoder("latin1").decode(
        bytes.subarray(start, start + length),
      );
    }
    if (type === 0x6) {
      let value = "";
      for (let i = 0; i < length; i++) {
        value += String.fromCharCode(view.getUint16(start + i * 2));
      }
      return value;
    }
    return null;
  };

  const dict = object(topObject);
  if (dict.type !== 0xd) return null;
  for (let i = 0; i < dict.length; i++) {
    if (string(uint(dict.start + i * refSize, refSize)) !== key) continue;
    const value = object(
      uint(dict.start + (dict.length + i) * refSize, refSize),
    );
    return value.type === 0x4
      ? bytes.slice(value.start, value.start + value.length)
      : null;
  }
  return null;
}
