// Registry of on-disk media the dev server exposes at /api/media/:id, and the
// range-aware handler that streams it.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { collectEffectMediaPaths } from "../../src/session.ts";

export type ProjectSession = Parameters<typeof collectEffectMediaPaths>[0] & {
  clips?: Array<{ filePath: string }>;
  audioFilename?: string;
};

export type RegisteredMedia = {
  id: string;
  path: string;
  name: string;
  url: string;
  exists: boolean;
};

const mediaRegistry = new Map<string, RegisteredMedia>();

const MIME_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".aif": "audio/aiff",
  ".aiff": "audio/aiff",
  ".svg": "image/svg+xml",
};

function createMediaId(filePath: string) {
  return createHash("sha1").update(filePath).digest("hex").slice(0, 16);
}

function getMimeType(filePath: string) {
  return (
    MIME_TYPES[path.extname(filePath).toLowerCase()] ??
    "application/octet-stream"
  );
}

function normalizeMediaPath(filePath: string) {
  return path.normalize(filePath.trim());
}

export function collectSessionMedia(session: ProjectSession) {
  const mediaPaths = new Set<string>();

  for (const clip of session.clips ?? []) {
    if (clip.filePath?.trim()) {
      mediaPaths.add(normalizeMediaPath(clip.filePath));
    }
  }

  if (session.audioFilename?.trim()) {
    mediaPaths.add(normalizeMediaPath(session.audioFilename));
  }

  for (const effectPath of collectEffectMediaPaths(session)) {
    mediaPaths.add(normalizeMediaPath(effectPath));
  }

  mediaRegistry.clear();
  console.info("[zvid] collectSessionMedia", {
    clips: session.clips?.length ?? 0,
    uniqueMediaPaths: mediaPaths.size,
    hasAudioFilename: Boolean(session.audioFilename?.trim()),
  });

  return Array.from(mediaPaths).map(registerMedia);
}

export function registerMedia(filePath: string) {
  const id = createMediaId(filePath);
  const entry = {
    id,
    path: filePath,
    name: path.basename(filePath),
    url: `/api/media/${id}`,
    exists: existsSync(filePath),
  };

  console.info("[zvid] registerMedia", {
    id,
    path: filePath,
    exists: entry.exists,
  });
  mediaRegistry.set(id, entry);
  return entry;
}

function endWithStatus(
  response: ServerResponse,
  status: number,
  body?: string,
) {
  response.statusCode = status;
  response.end(body);
}

// Streams the requested byte range, or the whole file without a Range header.
function streamFile(
  response: ServerResponse,
  filePath: string,
  rangeHeader: string | undefined,
) {
  const fileSize = statSync(filePath).size;

  if (!rangeHeader) {
    response.statusCode = 200;
    response.setHeader("Content-Length", fileSize.toString());
    createReadStream(filePath).pipe(response);
    return;
  }

  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  if (!match) {
    endWithStatus(response, 416);
    return;
  }

  const start = match[1] ? Number.parseInt(match[1], 10) : 0;
  const end = match[2] ? Number.parseInt(match[2], 10) : fileSize - 1;
  const safeStart = Math.max(0, Math.min(start, fileSize - 1));
  const safeEnd = Math.max(safeStart, Math.min(end, fileSize - 1));

  response.statusCode = 206;
  response.setHeader(
    "Content-Range",
    `bytes ${safeStart}-${safeEnd}/${fileSize}`,
  );
  response.setHeader("Content-Length", (safeEnd - safeStart + 1).toString());
  createReadStream(filePath, { start: safeStart, end: safeEnd }).pipe(response);
}

export function serveRegisteredMedia(
  request: IncomingMessage,
  response: ServerResponse,
  id: string,
) {
  const entry = mediaRegistry.get(id);
  console.info("[zvid] /api/media request", {
    id,
    found: Boolean(entry),
  });

  if (!entry) {
    endWithStatus(response, 404, "Unknown media id");
    return;
  }

  if (!existsSync(entry.path)) {
    endWithStatus(response, 404, "Media file missing on disk");
    return;
  }

  response.setHeader("Accept-Ranges", "bytes");
  response.setHeader("Content-Type", getMimeType(entry.path));
  response.setHeader("Cache-Control", "no-store");
  streamFile(response, entry.path, request.headers.range);
}
