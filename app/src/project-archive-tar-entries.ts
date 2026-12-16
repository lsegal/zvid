import {
  type ChunkReader,
  parsePax,
  readOctal,
  readString,
  totalLength,
  validChecksum,
} from "./project-archive-chunk-reader.ts";
import {
  BLOCK,
  type Bytes,
  normalizeArchivePath,
  ProjectArchiveError,
} from "./project-archive-common.ts";

// Walks the entries of an uncompressed tar (ustar) stream, following PAX and
// GNU long-name extended headers.

type TarEntry = { path: string; type: string; parts: Bytes[] };
type ExtendedState = { pax: Map<string, string>; longName: string | null };
type EntryLayout = { type: string; size: number; padded: number };

export function malformed(reason: string) {
  return new ProjectArchiveError(`Malformed project archive: ${reason}`);
}

// Returns the next header block, or null at the end-of-archive marker.
async function readHeaderBlock(reader: ChunkReader): Promise<Bytes | null> {
  const block = await reader.read(BLOCK);
  if (block.length === 0) throw malformed("missing end of archive");
  if (block.length < BLOCK) throw malformed("truncated header");
  if (block.every((byte) => byte === 0)) return null;
  if (!validChecksum(block)) throw malformed("bad header checksum");
  return block;
}

function entryLayout(block: Bytes, pax: Map<string, string>): EntryLayout {
  const type = readString(block, 156, 1) || "0";
  const paxSize = pax.get("size");
  const size =
    paxSize !== undefined ? Number(paxSize) : readOctal(block, 124, 12);
  if (!Number.isSafeInteger(size) || size < 0) {
    throw malformed("bad entry size");
  }
  return { type, size, padded: Math.ceil(size / BLOCK) * BLOCK };
}

// Reads a PAX (`x`) or GNU long-name (`L`) entry into `state`.
async function readExtended(
  reader: ChunkReader,
  { type, size, padded }: EntryLayout,
  state: ExtendedState,
) {
  const data = await reader.read(size);
  if (data.length < size) throw malformed("truncated entry");
  await reader.skip(padded - size);
  if (type === "x") state.pax = parsePax(data);
  else state.longName = readString(data, 0, data.length);
}

function headerPath(block: Bytes, state: ExtendedState) {
  // Only POSIX ustar headers carry a name prefix; old GNU headers store
  // other fields there.
  const isPosix = readString(block, 257, 6) === "ustar";
  const prefix = isPosix ? readString(block, 345, 155) : "";
  const ustarName = prefix
    ? `${prefix}/${readString(block, 0, 100)}`
    : readString(block, 0, 100);
  return state.pax.get("path") ?? state.longName ?? ustarName;
}

function checkedPath(rawPath: string, type: string) {
  const path = normalizeArchivePath(rawPath);
  if (!path) {
    throw new ProjectArchiveError(
      `Project archive entry "${rawPath}" is outside the archive root`,
    );
  }
  if (type !== "0" && type !== "5") {
    throw new ProjectArchiveError(
      `Project archive entry "${path}" is not a regular file`,
    );
  }
  return path;
}

async function readBody(
  reader: ChunkReader,
  path: string,
  { type, size, padded }: EntryLayout,
  wantData: (path: string) => boolean,
): Promise<TarEntry> {
  if (type === "0" && wantData(path)) {
    const parts = await reader.readParts(size);
    if (totalLength(parts) < size) throw malformed("truncated entry");
    await reader.skip(padded - size);
    return { path, type, parts };
  }
  if ((await reader.skip(padded)) < padded) throw malformed("truncated entry");
  return { path, type, parts: [] };
}

// Tools that archive a directory's contents write `./` for the root.
function isRootDirectory(type: string, rawPath: string) {
  return type === "5" && /^(\.\/?)+$/.test(rawPath);
}

// Yields each regular file and directory in the tar stream. `wantData`
// decides whether a file's contents are kept or skipped.
export async function* tarEntries(
  reader: ChunkReader,
  wantData: (path: string) => boolean,
): AsyncGenerator<TarEntry> {
  let state: ExtendedState = { pax: new Map(), longName: null };
  for (;;) {
    const block = await readHeaderBlock(reader);
    if (!block) return;
    const layout = entryLayout(block, state.pax);
    if (layout.type === "x" || layout.type === "L") {
      await readExtended(reader, layout, state);
      continue;
    }
    if (layout.type === "g") {
      await reader.skip(layout.padded);
      continue;
    }
    const rawPath = headerPath(block, state);
    state = { pax: new Map(), longName: null };
    if (isRootDirectory(layout.type, rawPath)) {
      await reader.skip(layout.padded);
      continue;
    }
    const path = checkedPath(rawPath, layout.type);
    yield await readBody(reader, path, layout, wantData);
  }
}
