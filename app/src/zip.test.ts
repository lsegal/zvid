import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readZip } from "./zip.ts";
import { writeZip } from "./zip-test-utils.ts";

const END_SIZE = 22;

/** A one-file archive and its fields' offsets, for corrupting. */
async function archive(file: { data: string; deflate?: boolean }) {
  const bytes = await writeZip([{ name: "a.txt", ...file }]);
  const view = new DataView(bytes.buffer);
  const end = bytes.byteLength - END_SIZE;
  const central = view.getUint32(end + 16, true);
  return { bytes, view, end, central };
}

const decode = (bytes?: Uint8Array) => new TextDecoder().decode(bytes);

describe("readZip", () => {
  it("reads an archive inside a larger buffer", async () => {
    const zip = await writeZip([{ name: "a.txt", data: "hello" }]);
    const padded = new Uint8Array(zip.byteLength + 8);
    padded.set(zip, 4);
    const read = readZip(padded.subarray(4, 4 + zip.byteLength));
    assert.deepEqual(read?.names, ["a.txt"]);
    assert.equal(decode(await read?.read("a.txt")), "hello");
  });

  it("rejects a central directory that runs past the end record", async () => {
    const { bytes, view, end } = await archive({ data: "hello" });
    view.setUint32(end + 12, end, true);
    assert.equal(readZip(bytes), undefined);
  });

  it("rejects a central entry without its signature", async () => {
    const { bytes, view, central } = await archive({ data: "hello" });
    view.setUint32(central, 0, true);
    assert.equal(readZip(bytes), undefined);
  });

  it("rejects more entries than the central directory holds", async () => {
    const { bytes, view, end } = await archive({ data: "hello" });
    view.setUint16(end + 10, 2, true);
    assert.equal(readZip(bytes), undefined);
  });

  it("reads nothing for an entry whose local header is missing", async () => {
    const { bytes, view } = await archive({ data: "hello" });
    view.setUint32(0, 0, true);
    const read = readZip(bytes);
    assert.deepEqual(read?.names, ["a.txt"]);
    assert.equal(await read?.read("a.txt"), undefined);
  });

  it("reads nothing for an entry whose data is cut short", async () => {
    const { bytes, view, central } = await archive({ data: "hello" });
    view.setUint32(central + 20, bytes.byteLength, true);
    const read = readZip(bytes);
    assert.deepEqual(read?.names, ["a.txt"]);
    assert.equal(await read?.read("a.txt"), undefined);
  });

  it("reads nothing for an unsupported compression method", async () => {
    const { bytes, view, central } = await archive({ data: "hello" });
    // 12 is bzip2.
    view.setUint16(central + 10, 12, true);
    const read = readZip(bytes);
    assert.equal(await read?.read("a.txt"), undefined);
  });

  it("reads nothing for deflated data of the wrong size", async () => {
    const { bytes, view, central } = await archive({
      data: "hello ".repeat(20),
      deflate: true,
    });
    view.setUint32(central + 24, 1, true);
    const read = readZip(bytes);
    assert.equal(await read?.read("a.txt"), undefined);
  });

  it("reads nothing for corrupt deflated data", async () => {
    const { bytes, view, central } = await archive({
      data: "hello",
      deflate: true,
    });
    // An invalid deflate block type (0b11) in the first byte.
    const start = 30 + view.getUint16(26, true);
    bytes[start] = 0xff;
    assert.equal(view.getUint16(central + 10, true), 8);
    const read = readZip(bytes);
    assert.equal(await read?.read("a.txt"), undefined);
  });
});
