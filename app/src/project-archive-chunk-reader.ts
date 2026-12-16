import {
  BLOCK,
  type Bytes,
  ProjectArchiveError,
} from "./project-archive-common.ts";

const decoder = new TextDecoder();

export function totalLength(parts: Bytes[]) {
  return parts.reduce((n, p) => n + p.length, 0);
}

// Pulls exact byte counts off a stream of arbitrarily sized chunks.
export class ChunkReader {
  #reader: ReadableStreamDefaultReader<Bytes>;
  #chunk: Bytes = new Uint8Array(0);

  constructor(stream: ReadableStream<Bytes>) {
    this.#reader = stream.getReader();
  }

  // Returns chunks totaling `size` bytes, or fewer if the stream ends first.
  async readParts(size: number): Promise<Bytes[]> {
    const parts: Bytes[] = [];
    let remaining = size;
    while (remaining > 0) {
      if (this.#chunk.length === 0) {
        const { done, value } = await this.#reader.read();
        if (done) break;
        this.#chunk = value;
        continue;
      }
      const take = Math.min(remaining, this.#chunk.length);
      parts.push(this.#chunk.subarray(0, take));
      this.#chunk = this.#chunk.subarray(take);
      remaining -= take;
    }
    return parts;
  }

  async read(size: number): Promise<Bytes> {
    const parts = await this.readParts(size);
    if (parts.length === 1) return parts[0];
    const bytes = new Uint8Array(totalLength(parts));
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.length;
    }
    return bytes;
  }

  async skip(size: number) {
    return totalLength(await this.readParts(size));
  }

  async cancel() {
    await this.#reader.cancel().catch(() => {});
  }
}

export function readString(block: Uint8Array, offset: number, size: number) {
  const field = block.subarray(offset, offset + size);
  const end = field.indexOf(0);
  return decoder.decode(end === -1 ? field : field.subarray(0, end));
}

export function readOctal(block: Uint8Array, offset: number, size: number) {
  const text = readString(block, offset, size).trim();
  if (!/^[0-7]*$/.test(text)) return Number.NaN;
  return text === "" ? 0 : Number.parseInt(text, 8);
}

export function validChecksum(block: Uint8Array) {
  const expected = readOctal(block, 148, 8);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : block[i];
  return sum === expected;
}

export function parsePax(data: Uint8Array) {
  const records = new Map<string, string>();
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    const length = Number(decoder.decode(data.subarray(offset, space)));
    if (space === -1 || !Number.isInteger(length) || length <= 0) {
      throw new ProjectArchiveError(
        "Malformed project archive: bad PAX header",
      );
    }
    const record = decoder.decode(
      data.subarray(space + 1, offset + length - 1),
    );
    const equals = record.indexOf("=");
    if (equals > 0)
      records.set(record.slice(0, equals), record.slice(equals + 1));
    offset += length;
  }
  return records;
}
