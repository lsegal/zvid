import { isGzipBytes } from "./als-import.ts";
import { ChunkReader } from "./project-archive-chunk-reader.ts";
import {
  type Bytes,
  isMediaPath,
  PROJECT_ARCHIVE_SESSION_PATH,
  type ProjectArchive,
  ProjectArchiveError,
  type ProjectArchiveMedia,
} from "./project-archive-common.ts";
import { malformed, tarEntries } from "./project-archive-tar-entries.ts";
import type { ProjectSession } from "./session.ts";

// Reads the `.zvd` project archive: a gzip-compressed tar (ustar) stream
// holding `project.json` and the media under `media/`.

function gunzip(input: Uint8Array | Blob) {
  const blob = input instanceof Blob ? input : new Blob([input as Bytes]);
  return blob.stream().pipeThrough(new DecompressionStream("gzip"));
}

async function headBytes(input: Uint8Array | Blob) {
  return input instanceof Blob
    ? new Uint8Array(await input.slice(0, 2).arrayBuffer())
    : input;
}

function basename(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

async function parseSession(parts: Bytes[]): Promise<ProjectSession> {
  const text = await new Blob(parts).text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProjectArchiveError(
      "Project archive project.json is not valid JSON",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ProjectArchiveError(
      "Project archive project.json is not a session object",
    );
  }
  return parsed as ProjectSession;
}

function isWantedPath(path: string) {
  return path === PROJECT_ARCHIVE_SESSION_PATH || isMediaPath(path);
}

function asArchiveError(error: unknown) {
  if (error instanceof ProjectArchiveError) return error;
  return malformed(error instanceof Error ? error.message : String(error));
}

async function collectEntries(reader: ChunkReader) {
  let project: ProjectSession | undefined;
  const media: ProjectArchiveMedia[] = [];
  for await (const entry of tarEntries(reader, isWantedPath)) {
    if (entry.type !== "0" || !isWantedPath(entry.path)) continue;
    if (entry.path === PROJECT_ARCHIVE_SESSION_PATH) {
      project = await parseSession(entry.parts);
    } else {
      const file = new File(entry.parts, basename(entry.path));
      media.push({ path: entry.path, file });
    }
  }
  return { project, media };
}

export async function readProjectArchive(
  input: Uint8Array | Blob,
): Promise<ProjectArchive> {
  if (!isGzipBytes(await headBytes(input))) {
    throw new ProjectArchiveError(
      "Not a zvid project archive: the file is not gzip-compressed",
    );
  }
  const reader = new ChunkReader(gunzip(input));
  let result: Awaited<ReturnType<typeof collectEntries>>;
  try {
    result = await collectEntries(reader);
  } catch (error) {
    throw asArchiveError(error);
  } finally {
    await reader.cancel();
  }
  const { project, media } = result;
  if (!project) {
    throw new ProjectArchiveError("Project archive is missing project.json");
  }
  return { project, media };
}

// Both `.zvd` archives and Ableton `.als` sets start with the gzip magic.
// A project archive is a tar with `project.json` inside; a Live set is
// gzip-compressed XML, which never parses as a tar header.
export async function isProjectArchive(
  input: Uint8Array | Blob,
): Promise<boolean> {
  if (!isGzipBytes(await headBytes(input))) return false;
  const reader = new ChunkReader(gunzip(input));
  try {
    for await (const entry of tarEntries(reader, () => false)) {
      if (entry.type === "0" && entry.path === PROJECT_ARCHIVE_SESSION_PATH) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    await reader.cancel();
  }
}
