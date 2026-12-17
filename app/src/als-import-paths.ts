import type { RecordRoot } from "./import/als/parse.ts";

// Path helpers for locating an imported Ableton Live set's media on disk.

export function basename(rawPath: string) {
  return rawPath.split(/[/\\]/).filter(Boolean).pop() ?? rawPath;
}

function parentPath(rawPath: string) {
  const trimmed = rawPath.replace(/[/\\]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (index < 0) {
    return null;
  }

  return index === 0 ? trimmed.slice(0, 1) : trimmed.slice(0, index);
}

export function joinPath(dir: string, ...parts: string[]) {
  const separator = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  const base = dir.replace(/[/\\]+$/, "");
  return [base, ...parts].join(separator);
}

// Where a set's media may live, in search order: the set's own folder, the
// `Recorded` folder beside the Ableton project, the old Layers app's default
// recording folder, then the project's recorded and imported samples.
export function alsMediaSearchDirs(
  alsPath: string | undefined,
  documentsDir: string | undefined,
) {
  const dirs: string[] = [];
  const projectDir = alsPath ? parentPath(alsPath) : null;
  if (projectDir) {
    dirs.push(projectDir);
    const projectParent = parentPath(projectDir);
    if (projectParent) {
      dirs.push(joinPath(projectParent, "Recorded"));
    }
  }

  if (documentsDir) {
    dirs.push(joinPath(documentsDir, "Layers", "Recorded"));
  }

  if (projectDir) {
    dirs.push(
      joinPath(projectDir, "Samples", "Recorded"),
      joinPath(projectDir, "Samples", "Imported"),
    );
  }

  return Array.from(new Set(dirs));
}

// The folder ZVID Capture recorded into: `Recorded/ZVID` in the set's own
// folder, or `ZVID/Recorded` in Documents.
export function alsRecordRootDir(
  root: RecordRoot,
  alsPath: string | undefined,
  documentsDir: string | undefined,
) {
  if (root === "documents") {
    return documentsDir ? joinPath(documentsDir, "ZVID", "Recorded") : null;
  }

  const projectDir = alsPath ? parentPath(alsPath) : null;
  return projectDir ? joinPath(projectDir, "Recorded", "ZVID") : null;
}

// ZVID Capture saves filenames relative to its record root folder.
export function recordRootCandidate(
  name: string,
  recordDirOf: ((name: string) => string | undefined) | undefined,
) {
  const dir = recordDirOf?.(name);
  return dir
    ? joinPath(dir, ...name.trim().split(/[/\\]/).filter(Boolean))
    : null;
}

// Live saves sample paths as absolute paths; Layers recordings are bare names.
export function isAbsolutePath(rawPath: string) {
  return /^(?:[/\\]|[A-Za-z]:[/\\])/.test(rawPath);
}
