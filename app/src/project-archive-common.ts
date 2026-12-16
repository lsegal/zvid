import type { ProjectSession } from "./session.ts";

// Shared paths, types and helpers for the `.zvd` project archive reader and
// writer.

export const PROJECT_ARCHIVE_SESSION_PATH = "project.json";
export const PROJECT_ARCHIVE_MEDIA_DIR = "media/";

export type ProjectArchiveMediaInput = { path: string; blob: Blob };
export type ProjectArchiveMedia = { path: string; file: File };
export type ProjectArchive = {
  project: ProjectSession;
  media: ProjectArchiveMedia[];
};

export class ProjectArchiveError extends Error {
  name = "ProjectArchiveError";
}

export type Bytes = Uint8Array<ArrayBuffer>;

export const BLOCK = 512;
// 11 octal digits is the largest size a ustar header holds.
export const MAX_USTAR_SIZE = 8 ** 11 - 1;

// Returns the archive path with any leading `./` removed, or null when it
// would land outside the archive root.
export function normalizeArchivePath(rawPath: string): string | null {
  if (rawPath.includes("\\") || rawPath.includes("\0")) return null;
  if (rawPath.startsWith("/") || /^[a-zA-Z]:/.test(rawPath)) return null;
  const segments = rawPath.split("/");
  while (segments[0] === ".") segments.shift();
  if (segments.length === 0 || segments.some((s) => s === "..")) return null;
  const path = segments.filter((s) => s !== "" && s !== ".").join("/");
  return path === "" ? null : path;
}

export function isMediaPath(path: string) {
  return (
    path.startsWith(PROJECT_ARCHIVE_MEDIA_DIR) &&
    path.length > PROJECT_ARCHIVE_MEDIA_DIR.length
  );
}
