import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ChunkReader } from "./project-archive-chunk-reader.ts";
import { BLOCK, ProjectArchiveError } from "./project-archive-common.ts";
import { malformed, tarEntries } from "./project-archive-tar-entries.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type HeaderOptions = { type?: string; size?: string; prefix?: string };

// Builds a ustar header block with a valid checksum. `size` overrides the
// octal size field so tests can write values a real tar tool never would.
function header(name: string, bodySize: number, options: HeaderOptions = {}) {
  const block = new Uint8Array(BLOCK);
  const put = (text: string, offset: number) =>
    block.set(encoder.encode(text), offset);
  put(name, 0);
  put("0000644\0", 100);
  put("0000000\0", 108);
  put("0000000\0", 116);
  put(options.size ?? `${bodySize.toString(8).padStart(11, "0")}\0`, 124);
  put("00000000000\0", 136);
  block.fill(0x20, 148, 156);
  put(options.type ?? "0", 156);
  put("ustar\u000000", 257);
  if (options.prefix) put(options.prefix, 345);
  let sum = 0;
  for (const byte of block) sum += byte;
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

function entry(name: string, content: string, options: HeaderOptions = {}) {
  const data = encoder.encode(content);
  const padded = new Uint8Array(Math.ceil(data.length / BLOCK) * BLOCK);
  padded.set(data);
  return [header(name, data.length, options), padded];
}

function paxRecord(key: string, value: string) {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 1;
  while (`${length}${body}`.length !== length) length++;
  return `${length}${body}`;
}

function readerOf(...blocks: Uint8Array[][]) {
  const chunks = [...blocks.flat(), new Uint8Array(BLOCK * 2)];
  return new ChunkReader(
    new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk as Uint8Array<ArrayBuffer>);
        }
        controller.close();
      },
    }),
  );
}

async function collect(
  reader: ChunkReader,
  wantData: (path: string) => boolean = () => true,
) {
  const entries: { path: string; type: string; text: string }[] = [];
  for await (const { path, type, parts } of tarEntries(reader, wantData)) {
    const text = parts.map((part) => decoder.decode(part)).join("");
    entries.push({ path, type, text });
  }
  return entries;
}

describe("malformed", () => {
  it("wraps the reason in a ProjectArchiveError", () => {
    const error = malformed("oops");
    assert.ok(error instanceof ProjectArchiveError);
    assert.equal(error.message, "Malformed project archive: oops");
  });
});

describe("tarEntries", () => {
  it("yields files and directories, skipping the root and unwanted data", async () => {
    const reader = readerOf(
      entry("./", "", { type: "5" }),
      entry("media/", "", { type: "5" }),
      entry("a.mp4", "video", { prefix: "media" }),
      entry("notes.txt", "skipped"),
    );
    const entries = await collect(reader, (path) => path !== "notes.txt");
    assert.deepEqual(entries, [
      { path: "media", type: "5", text: "" },
      { path: "media/a.mp4", type: "0", text: "video" },
      { path: "notes.txt", type: "0", text: "" },
    ]);
  });

  it("names the next entry from a GNU long-name header", async () => {
    const longName = `media/${"n".repeat(150)}.mp4`;
    const reader = readerOf(
      entry("././@LongLink", `${longName}\0`, { type: "L" }),
      entry("truncated-name", "clip"),
      entry("after.txt", "plain"),
    );
    assert.deepEqual(await collect(reader), [
      { path: longName, type: "0", text: "clip" },
      { path: "after.txt", type: "0", text: "plain" },
    ]);
  });

  it("applies PAX path and size records to the next entry only", async () => {
    const pax =
      paxRecord("path", "media/from-pax.mp4") + paxRecord("size", "3");
    const reader = readerOf(
      entry("PaxHeader", pax, { type: "x" }),
      [header("ignored", 0), encoder.encode("abc".padEnd(BLOCK, "\0"))],
      entry("next.txt", "plain"),
    );
    assert.deepEqual(await collect(reader), [
      { path: "media/from-pax.mp4", type: "0", text: "abc" },
      { path: "next.txt", type: "0", text: "plain" },
    ]);
  });

  it("skips PAX global headers without applying them", async () => {
    const reader = readerOf(
      entry("pax_global_header", paxRecord("path", "global.txt"), {
        type: "g",
      }),
      entry("project.json", "{}"),
    );
    assert.deepEqual(await collect(reader), [
      { path: "project.json", type: "0", text: "{}" },
    ]);
  });

  it("rejects a header whose size field is not octal", async () => {
    const reader = readerOf([header("bad.txt", 0, { size: "12x45678901\0" })]);
    await assert.rejects(collect(reader), {
      name: "ProjectArchiveError",
      message: "Malformed project archive: bad entry size",
    });
  });

  it("rejects a PAX size record that is negative", async () => {
    const reader = readerOf(
      entry("PaxHeader", paxRecord("size", "-1"), { type: "x" }),
      [header("file.txt", 0)],
    );
    await assert.rejects(collect(reader), {
      message: "Malformed project archive: bad entry size",
    });
  });

  it("rejects entries outside the archive root", async () => {
    await assert.rejects(collect(readerOf(entry("../evil.txt", "x"))), {
      name: "ProjectArchiveError",
      message:
        'Project archive entry "../evil.txt" is outside the archive root',
    });
  });

  it("rejects entries that are not regular files or directories", async () => {
    await assert.rejects(
      collect(readerOf(entry("media/link", "", { type: "2" }))),
      { message: 'Project archive entry "media/link" is not a regular file' },
    );
  });

  it("rejects a truncated GNU long-name entry", async () => {
    const reader = new ChunkReader(
      new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(controller) {
          controller.enqueue(
            header("././@LongLink", 600, {
              type: "L",
            }) as Uint8Array<ArrayBuffer>,
          );
          controller.close();
        },
      }),
    );
    await assert.rejects(collect(reader), {
      message: "Malformed project archive: truncated entry",
    });
  });
});
