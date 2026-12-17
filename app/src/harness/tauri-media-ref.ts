// Media references for files on disk in the Tauri desktop app.
import type { ServerMediaRef } from "../session";

export type TauriInvoke = typeof import("@tauri-apps/api/core").invoke;

export function basename(rawPath: string) {
  return rawPath.split(/[/\\]/).filter(Boolean).pop() ?? rawPath;
}

function createMediaId(rawPath: string) {
  let hash = 0;
  for (let index = 0; index < rawPath.length; index += 1) {
    hash = (hash * 31 + rawPath.charCodeAt(index)) >>> 0;
  }
  return `${hash.toString(16)}-${basename(rawPath)}`;
}

export function createToMediaRef(convertFileSrc: (path: string) => string) {
  return (path: string): ServerMediaRef => ({
    id: createMediaId(path),
    path,
    name: basename(path),
    url: convertFileSrc(path),
    exists: true,
  });
}
