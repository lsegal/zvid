// Media fields a peer must not choose for this machine. A media item's
// `sourcePath` names a file on the disk of whoever added it, and the desktop
// app reads that file to hydrate the item, so a path taken from a peer's
// project state would let the peer read (and then request) any file this
// user can read. Incoming state therefore keeps this machine's own path for
// media it already has, a bundled sample's own path, and no path otherwise;
// such media comes from a peer, over the media channel, instead.

import { isShareableMediaUrl, type MediaItem } from "./media.ts";
import { findBundledSampleAsset } from "./sample/samples.ts";

function remoteSourcePath(
  remote: MediaItem,
  local: MediaItem | undefined,
): string | undefined {
  if (local) {
    return local.sourcePath;
  }
  // Every peer's sample session names its assets by the same path, which
  // no disk resolves, so it is safe to keep. It is replaced by the
  // manifest's own path, so nothing else hidden in the string survives.
  return findBundledSampleAsset(remote.sourcePath)?.path;
}

function withSourcePath(item: MediaItem, sourcePath: string | undefined) {
  const { sourcePath: _sourcePath, ...rest } = item;
  return sourcePath === undefined ? rest : { ...rest, sourcePath };
}

/**
 * `remote`'s media items as this machine may use them: local-only paths and
 * URLs are dropped, keeping `local`'s path for media this machine already
 * has.
 */
export function sanitizeRemoteMediaItems(
  remote: readonly MediaItem[],
  local: readonly MediaItem[],
): MediaItem[] {
  const localById = new Map(local.map((item) => [item.id, item]));
  return remote.map((item) => {
    const previewUrl = isShareableMediaUrl(item.previewUrl)
      ? item.previewUrl
      : "";
    const sanitized: MediaItem = {
      ...withSourcePath(item, remoteSourcePath(item, localById.get(item.id))),
      previewUrl,
      thumbnailUrl: isShareableMediaUrl(item.thumbnailUrl)
        ? item.thumbnailUrl
        : undefined,
    };
    if (sanitized.thumbnailUrl === undefined) {
      delete sanitized.thumbnailUrl;
    }
    if (!previewUrl && item.previewUrl) {
      sanitized.availability = "offline";
    }
    return sanitized;
  });
}
