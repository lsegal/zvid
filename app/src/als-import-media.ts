import {
  alsRecordRootDir,
  basename,
  isAbsolutePath,
  joinPath,
  recordRootCandidate,
} from "./als-import-paths.ts";
import type {
  AlsImportSummary,
  ImportedAlsSession,
} from "./als-import-types.ts";
import type { ProjectSession } from "./session.ts";

// Finding an imported set's media files and pointing the session at them.

// The record root folder of each ZVID Capture recording in an imported set,
// by name. Other media has none.
export function alsRecordDirLocator(
  imported: ImportedAlsSession,
  alsPath: string | undefined,
  documentsDir: string | undefined,
) {
  const roots = imported.importReport?.recordRoots ?? {};
  return (name: string) => {
    const root = roots[name.trim()];
    return root
      ? (alsRecordRootDir(root, alsPath, documentsDir) ?? undefined)
      : undefined;
  };
}

// Every file a set's media could be at, for harnesses that check existence in
// one batch.
export function alsMediaCandidatePaths(
  session: ProjectSession,
  dirs: string[],
  recordDirOf?: (name: string) => string | undefined,
) {
  return collectAlsMediaNames(session).flatMap((name) => [
    ...(isAbsolutePath(name) ? [name] : []),
    ...[recordRootCandidate(name, recordDirOf)].filter(
      (path): path is string => path !== null,
    ),
    ...dirs.map((dir) => joinPath(dir, basename(name))),
  ]);
}

// Finds a media file at its saved absolute path, in its ZVID Capture record
// root folder, or by name in the first search folder that has it.
export function createAlsMediaLocator(
  dirs: string[],
  exists: (path: string) => boolean,
  recordDirOf?: (name: string) => string | undefined,
) {
  return (name: string) => {
    if (isAbsolutePath(name) && exists(name)) {
      return name;
    }

    const recorded = recordRootCandidate(name, recordDirOf);
    if (recorded && exists(recorded)) {
      return recorded;
    }

    for (const dir of dirs) {
      const candidate = joinPath(dir, basename(name));
      if (exists(candidate)) {
        return candidate;
      }
    }

    return null;
  };
}

function collectAlsMediaNames(session: ProjectSession) {
  const names = new Set<string>();
  for (const track of session.tracks ?? []) {
    for (const recording of track.recordings ?? []) {
      if (recording.filename?.trim()) {
        names.add(recording.filename.trim());
      }
    }
  }

  for (const clip of session.clips ?? []) {
    if (clip.filePath?.trim()) {
      names.add(clip.filePath.trim());
    }
  }

  return Array.from(names);
}

// Points every recording and clip at the file `locate` found for it. Files
// that were not found keep their name and open as offline media. Placeholder
// clips have no media and are left as they are.
export function resolveAlsMedia(
  imported: ImportedAlsSession,
  locate: (name: string) => string | null,
) {
  const { importReport, ...session } = imported;
  const resolved = new Map<string, string>();
  const missing = new Set<string>();
  for (const name of collectAlsMediaNames(session)) {
    const found = locate(name);
    if (found) {
      resolved.set(name, found);
    } else {
      missing.add(basename(name));
    }
  }

  const resolve = (name: string) => resolved.get(name.trim()) ?? name;
  const resolvedSession: ProjectSession = {
    ...session,
    tracks: session.tracks?.map((track) => ({
      ...track,
      recordings: track.recordings?.map((recording) => ({
        ...recording,
        filename: resolve(recording.filename),
      })),
    })),
    clips: session.clips?.map((clip) => ({
      ...clip,
      filePath: resolve(clip.filePath),
    })),
  };

  return {
    session: resolvedSession,
    recordingPaths: Array.from(new Set(resolved.values())),
    layersRecordTracks: importReport?.layersRecordTracks ?? [],
    summary: {
      tracks: session.tracks?.length ?? 0,
      clips: session.clips?.length ?? 0,
      skippedTracks: importReport?.skippedTracks ?? [],
      missingMedia: Array.from(missing),
      ...(importReport?.hasLayersVideo === false && { noLayersVideo: true }),
    } satisfies AlsImportSummary,
  };
}
