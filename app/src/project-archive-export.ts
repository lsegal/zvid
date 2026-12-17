import { pickMediaByPath } from "./app/session-project.ts";
import { normalizeMediaPath } from "./app/util.ts";
import type { MediaItem } from "./media.ts";
import {
  type ProjectArchiveMediaInput,
  writeProjectArchive,
} from "./project-archive.ts";
import {
  assignArchiveMediaPaths,
  collectLinkedMediaPaths,
} from "./project-archive-media-paths.ts";
import { rewriteSessionMediaPaths } from "./project-archive-rewrite.ts";
import type { ProjectSession } from "./session.ts";

export {
  assignArchiveMediaPaths,
  collectLinkedMediaPaths,
} from "./project-archive-media-paths.ts";
export { rewriteSessionMediaPaths } from "./project-archive-rewrite.ts";

// File ▸ Export ▸ Project…: the `.zvd` archive written from a session. With
// media included, each file the session links goes in once under `media/`,
// and the session's paths to it are rewritten to that entry so the archive
// opens self-contained. A file that can't be read keeps its original path.

export const PROJECT_ARCHIVE_MIME_TYPE = "application/gzip";

export type ProjectArchiveExport = {
  blob: Blob;
  // The linked paths left out because their media couldn't be read.
  skipped: string[];
};

// Builds the `.zvd` for `session`. With `includeMedia`, each linked path is
// matched to one of `mediaItems` and read with `readMedia`, which returns
// undefined or throws when the media is offline.
export async function buildProjectArchive({
  session,
  includeMedia,
  mediaItems,
  readMedia,
}: {
  session: ProjectSession;
  includeMedia: boolean;
  mediaItems: MediaItem[];
  readMedia: (item: MediaItem) => Promise<Blob | undefined>;
}): Promise<ProjectArchiveExport> {
  if (!includeMedia) {
    return {
      blob: await writeProjectArchive({ project: session, media: [] }),
      skipped: [],
    };
  }

  const paths = collectLinkedMediaPaths(session);
  const archivePaths = assignArchiveMediaPaths(paths);
  const media: ProjectArchiveMediaInput[] = [];
  const included = new Map<string, string>();
  const skipped: string[] = [];
  for (const path of paths) {
    const key = normalizeMediaPath(path);
    const archivePath = archivePaths.get(key);
    const item = pickMediaByPath(mediaItems, path);
    let blob: Blob | undefined;
    try {
      blob = item ? await readMedia(item) : undefined;
    } catch {
      blob = undefined;
    }
    if (!blob || !archivePath) {
      skipped.push(path);
      continue;
    }
    media.push({ path: archivePath, blob });
    included.set(key, archivePath);
  }

  return {
    blob: await writeProjectArchive({
      project: rewriteSessionMediaPaths(session, included),
      media,
    }),
    skipped,
  };
}
