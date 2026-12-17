// The media paths a session links, and the `media/` entries a `.zvd`
// archive stores them under (see project-archive-export.ts).

import { basename, normalizeMediaPath } from "./app/util.ts";
import { PROJECT_ARCHIVE_MEDIA_DIR } from "./project-archive.ts";
import { collectEffectMediaPaths, type ProjectSession } from "./session.ts";

export function isLinkedPath(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

// Every media path the session links: its clips, its source tracks'
// recordings, its Custom shapes' SVGs, its LUTs' .cube files and, in an
// older session, its main audio. Spellings of one
// path that differ only in case or separator count once.
export function collectLinkedMediaPaths(session: ProjectSession) {
  const paths = new Map<string, string>();
  const add = (value: unknown) => {
    if (!isLinkedPath(value)) return;
    const path = value.trim();
    const key = normalizeMediaPath(path);
    if (!paths.has(key)) paths.set(key, path);
  };
  for (const clip of session.clips ?? []) add(clip.filePath);
  for (const track of session.tracks ?? []) {
    for (const recording of track.recordings ?? []) add(recording.filename);
  }
  for (const path of collectEffectMediaPaths(session)) add(path);
  add(session.audioFilename);
  return Array.from(paths.values());
}

function splitExtension(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

// The `media/<filename>` entry for each path, keyed by normalizeMediaPath.
// Filenames two paths share get a `-2`, `-3`… suffix, compared without case
// so the archive unpacks onto case-insensitive file systems too.
export function assignArchiveMediaPaths(paths: string[]) {
  const assigned = new Map<string, string>();
  const taken = new Set<string>();
  for (const path of paths) {
    const key = normalizeMediaPath(path.trim());
    if (assigned.has(key)) continue;
    const name = basename(path.trim());
    const filename = name === "." || name === ".." || !name ? "media" : name;
    const [stem, extension] = splitExtension(filename);
    let candidate = filename;
    for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) {
      candidate = `${stem}-${n}${extension}`;
    }
    taken.add(candidate.toLowerCase());
    assigned.set(key, `${PROJECT_ARCHIVE_MEDIA_DIR}${candidate}`);
  }
  return assigned;
}
