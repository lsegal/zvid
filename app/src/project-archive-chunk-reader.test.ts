import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ChunkReader,
  parsePax,
  readOctal,
  readString,
  totalLength,
  validChecksum,
} from "./project-archive-chunk-reader.ts";
import { BLOCK, ProjectArchiveError } from "./project-archive-common.ts";

const encoder = new TextEncoder();

function streamOf(...chunks: number[][]) {
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
      controller.close();
    },
  });
}

function paxRecord(key: string, value: string) {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 1;
  while (`${length}${body}`.length !== length) length++;
  return `${length}${body}`;
}

describe("totalLength", () => {
  it("sums the byte lengths of every part", () => {
    assert.equal(totalLength([]), 0);
    assert.equal(
      totalLength([new Uint8Array(3), new Uint8Array(0), new Uint8Array(5)]),
      8,
    );
  });
});

describe("ChunkReader", () => {
  it("returns a single chunk slice without copying", async () => {
    const reader = new ChunkReader(streamOf([1, 2, 3, 4]));
    const bytes = await reader.read(2);
    assert.deepEqual([...bytes], [1, 2]);
    assert.deepEqual([...(await reader.read(2))], [3, 4]);
  });

  it("joins bytes that span several stream chunks", async () => {
    const reader = new ChunkReader(streamOf([1, 2], [3], [], [4, 5, 6]));
    const bytes = await reader.read(5);
    assert.ok(bytes instanceof Uint8Array);
    assert.deepEqual([...bytes], [1, 2, 3, 4, 5]);
    assert.deepEqual([...(await reader.read(10))], [6]);
  });

  it("returns fewer bytes when the stream ends early", async () => {
    const reader = new ChunkReader(streamOf([1], [2]));
    assert.deepEqual([...(await reader.read(4))], [1, 2]);
    assert.equal((await reader.read(4)).length, 0);
  });

  it("returns no bytes for a zero-length read", async () => {
    const reader = new ChunkReader(streamOf([1, 2]));
    assert.equal((await reader.read(0)).length, 0);
    assert.deepEqual([...(await reader.read(2))], [1, 2]);
  });

  it("reports how many bytes skip consumed", async () => {
    const reader = new ChunkReader(streamOf([1, 2, 3], [4, 5]));
    assert.equal(await reader.skip(4), 4);
    assert.deepEqual([...(await reader.read(1))], [5]);
    assert.equal(await reader.skip(3), 0);
  });

  it("cancels the stream and swallows cancel errors", async () => {
    let reason: unknown = "not cancelled";
    const reader = new ChunkReader(
      new ReadableStream({
        cancel(r) {
          reason = r;
        },
      }),
    );
    await reader.cancel();
    assert.equal(reason, undefined);

    const failing = new ChunkReader(
      new ReadableStream({
        cancel() {
          throw new Error("cancel failed");
        },
      }),
    );
    await assert.doesNotReject(failing.cancel());
  });
});

describe("readString", () => {
  it("stops at the first NUL byte", () => {
    const block = encoder.encode("xxname\0junk");
    assert.equal(readString(block, 2, 9), "name");
  });

  it("reads the whole field when it has no NUL byte", () => {
    const block = encoder.encode("abcdef");
    assert.equal(readString(block, 1, 3), "bcd");
  });
});

describe("readOctal", () => {
  it("parses trimmed octal digits", () => {
    assert.equal(readOctal(encoder.encode(" 0755 \0"), 0, 7), 0o755);
  });

  it("treats an empty field as zero", () => {
    assert.equal(readOctal(new Uint8Array(8), 0, 8), 0);
  });

  it("returns NaN for non-octal text", () => {
    assert.ok(Number.isNaN(readOctal(encoder.encode("0789"), 0, 4)));
  });
});

describe("validChecksum", () => {
  function headerWithChecksum(fill: (block: Uint8Array) => void) {
    const block = new Uint8Array(BLOCK);
    fill(block);
    let sum = 0;
    for (let i = 0; i < BLOCK; i++)
      sum += i >= 148 && i < 156 ? 0x20 : block[i];
    block.set(encoder.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
    return block;
  }

  it("accepts a header whose checksum matches", () => {
    const block = headerWithChecksum((b) => b.set(encoder.encode("file"), 0));
    assert.equal(validChecksum(block), true);
  });

  it("rejects a header whose bytes changed after checksumming", () => {
    const block = headerWithChecksum((b) => b.set(encoder.encode("file"), 0));
    block[0] = "g".charCodeAt(0);
    assert.equal(validChecksum(block), false);
  });
});

describe("parsePax", () => {
  it("parses length-prefixed key=value records", () => {
    const data = encoder.encode(
      paxRecord("path", "media/clip.mp4") + paxRecord("size", "12345"),
    );
    assert.deepEqual(
      [...parsePax(data)],
      [
        ["path", "media/clip.mp4"],
        ["size", "12345"],
      ],
    );
  });

  it("keeps everything after the first equals sign in the value", () => {
    const data = encoder.encode(paxRecord("comment", "a=b"));
    assert.equal(parsePax(data).get("comment"), "a=b");
  });

  it("ignores records without a key", () => {
    const data = encoder.encode(paxRecord("", "x") + paxRecord("k", "v"));
    assert.deepEqual([...parsePax(data)], [["k", "v"]]);
  });

  it("returns no records for empty data", () => {
    assert.equal(parsePax(new Uint8Array(0)).size, 0);
  });

  for (const [name, text] of [
    ["has no space separator", "12path=x\n"],
    ["has a non-numeric length", "ab path=x\n"],
    ["has a fractional length", "1.5 path=x\n"],
    ["has a zero length", "0 path=x\n"],
    ["has a negative length", "-5 path=x\n"],
  ]) {
    it(`throws when a record ${name}`, () => {
      assert.throws(
        () => parsePax(encoder.encode(text)),
        (error: unknown) =>
          error instanceof ProjectArchiveError &&
          error.message === "Malformed project archive: bad PAX header",
      );
    });
  }
});
