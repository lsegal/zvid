import {
  PALETTE,
  RELINK_DURATION_TOLERANCE_SECONDS,
} from "../app/constants.ts";
import type { LocalMediaOverride } from "../app/types.ts";
import { logClient } from "../app/util.ts";
import { getHarness } from "../harness";
import {
  inferMediaKind,
  type MediaItem,
  type MediaProbeResult,
  probeMediaBlob,
} from "../media";
import { cacheMediaBlob } from "../media-cache";
import { hasMediaDetails } from "../media-details.ts";
import { revokeObjectUrl } from "../object-url-retention.ts";
import { errorText } from "./useMediaLibrary-overrides.ts";

export type AdoptOptions = { analyze?: boolean; verify?: boolean };

function fileName(blob: Blob) {
  return blob instanceof File ? blob.name : "";
}

// Analyzes `blob` as the media `existing` names, with what of it is kept.
export async function analyzeBlobAs(
  mediaId: string,
  blob: Blob,
  existing: MediaItem,
  previewUrl: string,
): Promise<MediaItem | undefined> {
  const [result] = await getHarness().analyzeMedia(
    {
      kind: "files",
      files: [new File([blob], existing.name, { type: blob.type })],
    },
    PALETTE,
    0,
  );
  if (!result) {
    return undefined;
  }
  if (
    result.previewUrl.startsWith("blob:") &&
    result.previewUrl !== previewUrl
  ) {
    revokeObjectUrl(result.previewUrl);
  }
  return {
    ...result,
    id: mediaId,
    color: existing.color,
    accent: existing.accent,
    sourcePath: existing.sourcePath ?? result.sourcePath,
    // The analyzed copy of a cached blob was modified just now.
    lastModified:
      blob instanceof File ? blob.lastModified : existing.lastModified,
    previewUrl,
  };
}

function durationDiffers(
  existing: MediaItem | undefined,
  probedSeconds: number,
) {
  if (!existing || existing.durationSeconds <= 0 || probedSeconds <= 0) {
    return false;
  }
  return (
    Math.abs(probedSeconds - existing.durationSeconds) >
    RELINK_DURATION_TOLERANCE_SECONDS
  );
}

// Probes `blob` before it's adopted as `mediaId`, marking the media offline and
// throwing when it can't be read, and resolving to a warning when its duration
// differs from the original's.
export async function verifyAdoptedBlob(
  mediaId: string,
  blob: Blob,
  existing: MediaItem | undefined,
  setLocalMediaOverride: (mediaId: string, patch: LocalMediaOverride) => void,
) {
  const kind = existing?.kind ?? inferMediaKind(fileName(blob));
  let probed: MediaProbeResult;
  try {
    probed = await probeMediaBlob(blob, kind);
  } catch (error) {
    const message = errorText(error);
    setLocalMediaOverride(mediaId, {
      availability: "offline",
      lastError: message,
    });
    logClient("media:adopt:verify:error", { mediaId, message });
    throw error;
  }
  if (!existing || !durationDiffers(existing, probed.durationSeconds)) {
    return undefined;
  }
  const warning = `Duration differs from the original (${probed.durationSeconds.toFixed(1)}s vs ${existing.durationSeconds.toFixed(1)}s)`;
  logClient("media:adopt:verify:warning", { mediaId, warning });
  return warning;
}

// Caches an adopted blob, logging rather than failing when it can't.
export async function cacheAdoptedBlob(
  mediaId: string,
  blob: Blob,
  reportMediaNotCached: (mediaId: string, blob: Blob) => void,
) {
  try {
    const cached = await cacheMediaBlob(mediaId, blob);
    if (cached.status === "skipped") {
      reportMediaNotCached(mediaId, blob);
    }
  } catch (error) {
    logClient("media:adopt:cache:error", {
      mediaId,
      message: errorText(error),
    });
  }
}

// Whether adopting a file for `existing` reads its file details: media saved
// before they were read gets them now.
export function adoptionAnalyzes(
  existing: MediaItem | undefined,
  options: AdoptOptions | undefined,
): existing is MediaItem {
  if (!existing) {
    return false;
  }
  return Boolean(
    options?.analyze ||
      existing.durationSeconds === 0 ||
      !hasMediaDetails(existing),
  );
}

// Whether the file details of `existing` can be read from this tab's copy.
export function canBackfillDetails(
  existing: MediaItem | undefined,
  local: MediaItem | undefined,
): local is MediaItem {
  if (!existing || hasMediaDetails(existing)) {
    return false;
  }
  return Boolean(local?.previewUrl) && local?.availability === "ready";
}
