import {
  BLOCK,
  type Bytes,
  isMediaPath,
  MAX_USTAR_SIZE,
  normalizeArchivePath,
  PROJECT_ARCHIVE_MEDIA_DIR,
  PROJECT_ARCHIVE_SESSION_PATH,
  ProjectArchiveError,
  type ProjectArchiveMediaInput,
} from "./project-archive-common.ts";
import type { ProjectSession } from "./session.ts";

// Writes the `.zvd` project archive: a gzip-compressed ustar stream. Names
// that do not fit a ustar header (long or non-ASCII) are carried in PAX
// extended headers.

const encoder = new TextEncoder();

function writeString(
  block: Uint8Array,
  offset: number,
  size: number,
  text: string,
) {
  block.set(encoder.encode(text).subarray(0, size), offset);
}

function writeOctal(
  block: Uint8Array,
  offset: number,
  size: number,
  value: number,
) {
  writeString(
    block,
    offset,
    size,
    `${value.toString(8).padStart(size - 1, "0")}\0`,
  );
}

function tarHeader(name: string, size: number, type: string, mtime: number) {
  const block = new Uint8Array(BLOCK);
  writeString(block, 0, 100, name);
  writeOctal(block, 100, 8, 0o644);
  writeOctal(block, 108, 8, 0);
  writeOctal(block, 116, 8, 0);
  writeOctal(block, 124, 12, Math.min(size, MAX_USTAR_SIZE));
  writeOctal(block, 136, 12, mtime);
  block.fill(0x20, 148, 156);
  writeString(block, 156, 1, type);
  writeString(block, 257, 8, "ustar\u000000");
  let sum = 0;
  for (const byte of block) sum += byte;
  writeString(block, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return block;
}

// A PAX record is `<length> <key>=<value>\n`, where the length counts itself.
function paxRecord(key: string, value: string) {
  const body = ` ${key}=${value}\n`;
  const bodyLength = encoder.encode(body).length;
  const digits = String(bodyLength).length;
  let length = bodyLength + digits;
  if (String(length).length > digits) length++;
  return `${length}${body}`;
}

function padding(size: number) {
  const remainder = size % BLOCK;
  return remainder === 0 ? null : new Uint8Array(BLOCK - remainder);
}

function* entryHeaders(path: string, size: number, mtime: number) {
  const needsPaxPath =
    encoder.encode(path).length > 99 || !/^[\x20-\x7e]*$/.test(path);
  const records =
    (needsPaxPath ? paxRecord("path", path) : "") +
    (size > MAX_USTAR_SIZE ? paxRecord("size", String(size)) : "");
  if (records) {
    const data = encoder.encode(records);
    yield tarHeader("PaxHeader", data.length, "x", mtime);
    yield data;
    const pad = padding(data.length);
    if (pad) yield pad;
  }
  const ustarName = needsPaxPath ? path.replace(/[^\x20-\x7e]/g, "_") : path;
  yield tarHeader(ustarName, size, "0", mtime);
}

type ArchiveEntry = { path: string; blob: Blob };

async function* tarChunks(entries: ArchiveEntry[]) {
  const mtime = Math.floor(Date.now() / 1000);
  for (const { path, blob } of entries) {
    yield* entryHeaders(path, blob.size, mtime);
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield value;
    }
    const pad = padding(blob.size);
    if (pad) yield pad;
  }
  yield new Uint8Array(BLOCK * 2);
}

function iteratorStream(chunks: AsyncGenerator<Bytes>) {
  return new ReadableStream<Bytes>({
    async pull(controller) {
      const { done, value } = await chunks.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
}

function mediaEntries(media: ProjectArchiveMediaInput[]): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  const seen = new Set<string>();
  for (const item of media) {
    const path = normalizeArchivePath(item.path);
    if (!path || !isMediaPath(path)) {
      throw new ProjectArchiveError(
        `Media path "${item.path}" must be inside ${PROJECT_ARCHIVE_MEDIA_DIR}`,
      );
    }
    if (seen.has(path)) {
      throw new ProjectArchiveError(`Duplicate media path "${path}"`);
    }
    seen.add(path);
    entries.push({ path, blob: item.blob });
  }
  return entries;
}

export async function writeProjectArchive({
  project,
  media,
}: {
  project: ProjectSession;
  media: ProjectArchiveMediaInput[];
}): Promise<Blob> {
  const entries: ArchiveEntry[] = [
    {
      path: PROJECT_ARCHIVE_SESSION_PATH,
      blob: new Blob([JSON.stringify(project)], { type: "application/json" }),
    },
    ...mediaEntries(media),
  ];
  const stream = iteratorStream(tarChunks(entries)).pipeThrough(
    new CompressionStream("gzip"),
  );
  const blob = await new Response(stream).blob();
  return new Blob([blob], { type: "application/gzip" });
}
