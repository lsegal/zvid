import { parseCubeLut } from "./fx/effects/lut/cube.ts";
import { isLottieName } from "./lottie.ts";
import type { ServerMediaRef } from "./session";

// Images make 1-bar clips and SVGs also feed Shape ▸ Custom; LUTs (.cube)
// have no timeline clips and only feed the LUT effect.
export type MediaKind = "video" | "audio" | "image" | "lut";

export type Palette = {
  color: string;
  accent: string;
};

export type MediaAvailability = "offline" | "hydrating" | "ready";

export type MediaItem = {
  id: string;
  name: string;
  kind: MediaKind;
  durationSeconds: number;
  width?: number;
  height?: number;
  fps?: number;
  sampleRate?: number;
  channels?: number;
  hasAudio: boolean;
  hasVideo: boolean;
  // File details, undefined until read and when unknown; see media-details.
  fileSizeBytes?: number;
  // People-facing names, like "QuickTime / MOV", "H.264" and "AAC".
  container?: string;
  videoCodec?: string;
  audioCodec?: string;
  // Overall bits per second.
  bitrate?: number;
  // Epoch milliseconds the file was last modified, when known.
  lastModified?: number;
  color: string;
  accent: string;
  previewUrl: string;
  thumbnailUrl?: string;
  sourcePath?: string;
  availability: MediaAvailability;
  // The In and Out points to use when the media goes into the timeline, in
  // seconds from the start of the file. Without them it uses the whole file.
  rangeInSeconds?: number;
  rangeOutSeconds?: number;
  // Local-only reason the last attempt to link this media failed.
  lastError?: string;
};

export type MediaProbeResult = {
  durationSeconds: number;
  width?: number;
  height?: number;
};

const MEDIA_PROBE_TIMEOUT_MS = 10_000;

function describeMediaError(error: MediaError | null) {
  switch (error?.code) {
    case MediaError.MEDIA_ERR_DECODE:
      return "File is corrupt or could not be decoded";
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return "Not a media file or unsupported codec";
    case MediaError.MEDIA_ERR_NETWORK:
      return "File could not be read";
    case MediaError.MEDIA_ERR_ABORTED:
      return "Loading was aborted";
    default:
      return "File could not be loaded";
  }
}

// Loads a blob into a detached media element to confirm the browser can
// decode it, resolving with its metadata or rejecting with a readable reason.
export function probeMediaBlob(
  blob: Blob,
  kind: MediaKind,
): Promise<MediaProbeResult> {
  if (blob.size === 0) {
    return Promise.reject(new Error("File is empty"));
  }

  if (kind === "lut") {
    return blob.text().then((text) => {
      parseCubeLut(text);
      return { durationSeconds: 0 };
    });
  }

  if (kind === "image") {
    const url = URL.createObjectURL(blob);
    return probeImageUrl(url)
      .then((size) => ({ durationSeconds: 0, ...size }))
      .finally(() => URL.revokeObjectURL(url));
  }

  return new Promise((resolve, reject) => {
    const element = document.createElement(kind);
    const url = URL.createObjectURL(blob);
    let settled = false;

    const cleanup = () => {
      settled = true;
      window.clearTimeout(timeoutId);
      element.removeEventListener("loadedmetadata", handleLoadedMetadata);
      element.removeEventListener("error", handleError);
      element.removeAttribute("src");
      element.load();
      URL.revokeObjectURL(url);
    };

    const handleLoadedMetadata = () => {
      if (settled) {
        return;
      }
      const durationSeconds = Number.isFinite(element.duration)
        ? Math.max(0, element.duration)
        : 0;
      const hasVideo =
        element instanceof HTMLVideoElement &&
        element.videoWidth > 0 &&
        element.videoHeight > 0;
      const result: MediaProbeResult = {
        durationSeconds,
        width: hasVideo ? element.videoWidth : undefined,
        height: hasVideo ? element.videoHeight : undefined,
      };
      cleanup();
      resolve(result);
    };

    const handleError = () => {
      if (settled) {
        return;
      }
      const reason = describeMediaError(element.error);
      cleanup();
      reject(new Error(reason));
    };

    const timeoutId = window.setTimeout(() => {
      if (settled) {
        return;
      }
      cleanup();
      reject(new Error("Timed out loading media"));
    }, MEDIA_PROBE_TIMEOUT_MS);

    element.preload = "metadata";
    element.addEventListener("loadedmetadata", handleLoadedMetadata);
    element.addEventListener("error", handleError);
    element.src = url;
  });
}

// Loads an image to confirm the browser can decode it, resolving with its
// natural size, which for an SVG comes from its width/height or viewBox.
export function probeImageUrl(
  url: string,
): Promise<{ width?: number; height?: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timeoutId = window.setTimeout(
      () => reject(new Error("Timed out loading media")),
      MEDIA_PROBE_TIMEOUT_MS,
    );
    image.onload = () => {
      window.clearTimeout(timeoutId);
      resolve({
        width: image.naturalWidth || undefined,
        height: image.naturalHeight || undefined,
      });
    };
    image.onerror = () => {
      window.clearTimeout(timeoutId);
      reject(new Error("Not an image or unsupported format"));
    };
    image.src = url;
  });
}

// Reads the length of playable media from its URL, resolving 0 when it can't
// be read. A stream whose header has no length, like a recorded WebM, reports
// an infinite one until it is seeked to its end.
export function probeMediaUrlDuration(
  url: string,
  kind: "video" | "audio",
): Promise<number> {
  return new Promise((resolve) => {
    const element = document.createElement(kind);
    const settle = (durationSeconds: number) => {
      window.clearTimeout(timeoutId);
      element.removeEventListener("loadedmetadata", handleDuration);
      element.removeEventListener("durationchange", handleDuration);
      element.removeEventListener("error", handleError);
      element.removeAttribute("src");
      element.load();
      resolve(durationSeconds);
    };
    const handleDuration = () => {
      if (Number.isFinite(element.duration)) {
        settle(Math.max(0, element.duration));
      } else if (element.duration === Number.POSITIVE_INFINITY) {
        element.currentTime = Number.MAX_SAFE_INTEGER;
      }
    };
    const handleError = () => settle(0);
    const timeoutId = window.setTimeout(handleError, MEDIA_PROBE_TIMEOUT_MS);

    element.preload = "metadata";
    element.addEventListener("loadedmetadata", handleDuration);
    element.addEventListener("durationchange", handleDuration);
    element.addEventListener("error", handleError);
    element.src = url;
  });
}

export const SVG_MIME_TYPE = "image/svg+xml";

// The MIME type of each image extension the app imports.
const IMAGE_MIME_TYPES: Record<string, string> = {
  ".svg": SVG_MIME_TYPE,
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".apng": "image/apng",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
};

function fileExtension(name: string) {
  return name.slice(Math.max(0, name.lastIndexOf("."))).toLowerCase();
}

/** The MIME type of the image file `name`, or undefined for other media. */
export function imageMimeType(name: string): string | undefined {
  return IMAGE_MIME_TYPES[fileExtension(name)];
}

/** Whether `type` is the MIME type of an image the app imports. */
export function isImageMimeType(type: string) {
  return Object.values(IMAGE_MIME_TYPES).includes(type);
}

// The blob each typed copy made by withMediaType wraps.
const typedMediaSources = new WeakMap<Blob, Blob>();

// Browsers only render an SVG served with its MIME type, which blobs read
// back from the media cache or a project archive lack. Other images get
// theirs too, so they decode by type like a freshly picked file.
export function withMediaType(blob: Blob, name: string): Blob {
  const type = imageMimeType(name);
  if (!type || blob.type === type) {
    return blob;
  }
  const typed = new Blob([blob], { type });
  typedMediaSources.set(typed, mediaBlobSource(blob));
  return typed;
}

// The blob `blob` was typed from by withMediaType, or `blob` itself. A typed
// copy of a cached file still reads that file's bytes.
export function mediaBlobSource(blob: Blob): Blob {
  return typedMediaSources.get(blob) ?? blob;
}

export function isImageMedia(item: Pick<MediaItem, "kind">) {
  return item.kind === "image";
}

// The picture an image shows as its thumbnail: the image itself, or a
// Lottie's frame drawn when it was imported.
export function imageThumbnailUrl(
  item: Pick<MediaItem, "name" | "previewUrl" | "thumbnailUrl">,
) {
  return isLottieName(item.name) ? item.thumbnailUrl : item.previewUrl;
}

// Whether `item` shows a picture on the timeline: a video's frames, or an
// image.
export function showsPicture(item: Pick<MediaItem, "hasVideo" | "kind">) {
  return item.hasVideo || isImageMedia(item);
}

// Shape ▸ Custom masks are drawn from SVG images only.
export function isSvgMedia(item: Pick<MediaItem, "kind" | "name">) {
  return isImageMedia(item) && imageMimeType(item.name) === SVG_MIME_TYPE;
}

export function isLutMedia(item: Pick<MediaItem, "kind">) {
  return item.kind === "lut";
}

/**
 * Imported `items` without the LUTs whose file was rejected as malformed,
 * and a status message naming those, if any.
 */
export function rejectMalformedLuts<T extends MediaItem>(items: readonly T[]) {
  const rejected = items.filter((item) => isLutMedia(item) && item.lastError);
  const message = rejected.length
    ? `Skipped ${rejected
        .map((item) => `${item.name} (${item.lastError})`)
        .join(", ")}.`
    : undefined;
  for (const item of rejected) {
    if (item.previewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
  return {
    accepted: items.filter((item) => !rejected.includes(item)),
    message,
  };
}

// The status after importing only `items` that make no clips.
export function describeEffectMediaImport(items: readonly MediaItem[]) {
  const luts = items.filter(isLutMedia).length;
  return luts
    ? `Imported ${luts} LUT${luts === 1 ? "" : "s"} for the LUT effect.`
    : "";
}

// Media that only feeds effects and makes no clips: LUTs.
export function isEffectMedia(item: Pick<MediaItem, "kind">) {
  return item.kind === "lut";
}

export function createMediaId(file: File) {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

export function inferMediaKind(name: string): MediaKind {
  if (imageMimeType(name) || isLottieName(name)) {
    return "image";
  }
  switch (fileExtension(name)) {
    case ".wav":
    case ".mp3":
    case ".m4a":
    case ".flac":
    case ".aif":
    case ".aiff":
    case ".opus":
    case ".ogg":
    case ".oga":
      return "audio";
    case ".cube":
      return "lut";
    default:
      return "video";
  }
}

// The desktop app's asset protocol serves local files over this host on
// Windows (`http://asset.localhost/C:/...`), so such a URL is a local path.
const LOCAL_ASSET_HOST = "asset.localhost";

// A URL that means the same thing on every machine: same-origin, or http(s)
// to a server. Not a blob:, asset: or file: URL, and not the desktop app's
// local asset host, which name this machine's files.
export function isShareableMediaUrl(url: unknown): url is string {
  // Peers' project state is unchecked JSON, so this may not be a string.
  if (typeof url !== "string" || !url) {
    return false;
  }

  if (url.startsWith("/")) {
    // A protocol-relative `//host/...` names a host, not this origin.
    return !url.startsWith("//") && !url.startsWith("/\\");
  }
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    return false;
  }
  try {
    return new URL(url).hostname.toLowerCase() !== LOCAL_ASSET_HOST;
  } catch {
    return false;
  }
}

export function toShareableMediaItem(item: MediaItem): MediaItem {
  const previewUrl = isShareableMediaUrl(item.previewUrl)
    ? item.previewUrl
    : "";
  const { lastError: _lastError, ...shared } = item;
  return {
    ...shared,
    previewUrl,
    thumbnailUrl: isShareableMediaUrl(item.thumbnailUrl)
      ? item.thumbnailUrl
      : undefined,
    // Peers only see the shareable URL, so a stripped blob: URL means the
    // bytes are not available to them yet.
    availability: previewUrl ? "ready" : "offline",
  };
}

export function buildFallbackMediaItem(
  ref: ServerMediaRef,
  palette: Palette,
): MediaItem {
  const kind = inferMediaKind(ref.name);
  return {
    id: ref.id,
    name: ref.name,
    kind,
    durationSeconds: 0,
    hasAudio: kind === "audio",
    hasVideo: kind === "video",
    color: palette.color,
    accent: palette.accent,
    previewUrl: ref.exists && isShareableMediaUrl(ref.url) ? ref.url : "",
    sourcePath: ref.path,
    availability: ref.exists && ref.url ? "hydrating" : "offline",
  };
}
