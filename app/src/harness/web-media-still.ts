// Analysis of media with no tracks for mediabunny to read: images, Lottie
// animations and LUTs.
import { readCubeLut } from "../fx/effects/lut/lut-media.ts";
import {
  imageAnimationSeconds,
  lottieMediaDetails,
} from "../image-media-frames.ts";
import { isLottieName } from "../lottie.ts";
import { imageMimeType, type MediaItem, probeImageUrl } from "../media";
import type { MediaAnalysisOptions } from "./web-media-types";

// The people-facing names of image formats, by MIME type.
const IMAGE_CONTAINERS: Record<string, string> = {
  "image/svg+xml": "SVG",
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/apng": "APNG",
  "image/webp": "WebP",
  "image/gif": "GIF",
  "image/avif": "AVIF",
};

// An image has no tracks for mediabunny to read; its own URL is its
// thumbnail, and an animated one is as long as its loop. One that won't
// load is kept, offline, so the import still shows it.
// A Lottie is drawn by its player, which gives its size and length; its
// middle frame is its thumbnail. JSON that isn't a Lottie, such as a session,
// and a dotLottie archive holding no animation are kept offline with the
// reason.
async function analyzeLottieMedia(
  options: MediaAnalysisOptions,
): Promise<MediaItem> {
  let lastError = "Not a Lottie animation";
  const details = await lottieMediaDetails({
    previewUrl: options.previewUrl,
    name: options.name,
  }).catch((error: unknown) => {
    if (error instanceof Error) {
      lastError = error.message;
    }
    return undefined;
  });
  return {
    id: options.id,
    name: options.name,
    kind: "image",
    durationSeconds: details?.durationSeconds ?? 0,
    width: details?.width,
    height: details?.height,
    hasAudio: false,
    hasVideo: false,
    fileSizeBytes: options.fileSizeBytes,
    container: details ? "Lottie" : undefined,
    lastModified: options.lastModified,
    color: options.palette.color,
    accent: options.palette.accent,
    previewUrl: options.previewUrl,
    thumbnailUrl: details?.thumbnailUrl,
    sourcePath: options.sourcePath,
    availability: details ? "ready" : "offline",
    ...(details ? {} : { lastError }),
  };
}

export async function analyzeImageMedia(
  options: MediaAnalysisOptions,
): Promise<MediaItem> {
  if (isLottieName(options.name)) {
    return analyzeLottieMedia(options);
  }
  const size = await probeImageUrl(options.previewUrl).catch(() => undefined);
  const durationSeconds = size
    ? await imageAnimationSeconds({
        previewUrl: options.previewUrl,
        name: options.name,
      })
    : 0;
  return {
    id: options.id,
    name: options.name,
    kind: "image",
    durationSeconds,
    width: size?.width,
    height: size?.height,
    hasAudio: false,
    hasVideo: false,
    fileSizeBytes: options.fileSizeBytes,
    container: IMAGE_CONTAINERS[imageMimeType(options.name) ?? ""],
    lastModified: options.lastModified,
    color: options.palette.color,
    accent: options.palette.accent,
    previewUrl: options.previewUrl,
    thumbnailUrl: size ? options.previewUrl : undefined,
    sourcePath: options.sourcePath,
    availability: size ? "ready" : "offline",
    ...(size ? {} : { lastError: "Not an image or unsupported format" }),
  };
}

// A LUT has no tracks either; it is read and checked here, so a malformed
// one is kept offline with the reason rather than failing later.
export async function analyzeLutMedia(
  options: MediaAnalysisOptions,
): Promise<MediaItem> {
  let lastError: string | undefined;
  try {
    await readCubeLut(options.previewUrl);
  } catch (error) {
    lastError = `Not a valid .cube LUT: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
  return {
    id: options.id,
    name: options.name,
    kind: "lut",
    durationSeconds: 0,
    hasAudio: false,
    hasVideo: false,
    fileSizeBytes: options.fileSizeBytes,
    container: "Cube LUT",
    lastModified: options.lastModified,
    color: options.palette.color,
    accent: options.palette.accent,
    previewUrl: options.previewUrl,
    sourcePath: options.sourcePath,
    availability: lastError ? "offline" : "ready",
    ...(lastError ? { lastError } : {}),
  };
}
