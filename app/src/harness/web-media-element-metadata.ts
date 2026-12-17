// Media metadata read through a detached <video> or <audio> element, for
// files mediabunny cannot open.
import { inferMediaKind, type MediaItem } from "../media";
import type { MediaAnalysisOptions } from "./web-media-types";

async function loadMediaElementMetadata(
  url: string,
  preferredKind: "video" | "audio",
): Promise<{
  kind: "video" | "audio";
  durationSeconds: number;
  width?: number;
  height?: number;
} | null> {
  return new Promise((resolve) => {
    const element =
      preferredKind === "video"
        ? document.createElement("video")
        : document.createElement("audio");
    let settled = false;
    let timeoutId = 0;

    const settle = (
      result: {
        kind: "video" | "audio";
        durationSeconds: number;
        width?: number;
        height?: number;
      } | null,
    ) => {
      if (settled) {
        return;
      }

      settled = true;
      window.clearTimeout(timeoutId);
      element.removeAttribute("src");
      element.load();
      element.removeEventListener("loadedmetadata", handleLoadedMetadata);
      element.removeEventListener("error", handleFailure);
      resolve(result);
    };

    const handleLoadedMetadata = () => {
      const durationSeconds = Number.isFinite(element.duration)
        ? Math.max(0, element.duration)
        : 0;
      if (preferredKind === "video" && element instanceof HTMLVideoElement) {
        const hasVisibleVideo =
          element.videoWidth > 0 && element.videoHeight > 0;
        settle({
          kind: hasVisibleVideo ? "video" : "audio",
          durationSeconds,
          width: hasVisibleVideo ? element.videoWidth : undefined,
          height: hasVisibleVideo ? element.videoHeight : undefined,
        });
        return;
      }

      settle({
        kind: preferredKind,
        durationSeconds,
      });
    };

    const handleFailure = () => {
      settle(null);
    };

    timeoutId = window.setTimeout(handleFailure, 5000);
    element.preload = "metadata";
    element.addEventListener("loadedmetadata", handleLoadedMetadata, {
      once: true,
    });
    element.addEventListener("error", handleFailure, { once: true });
    element.src = url;
  });
}

export async function createMetadataFallbackItem(
  options: MediaAnalysisOptions,
): Promise<MediaItem> {
  const guessedKind = inferMediaKind(options.name);
  const candidates =
    guessedKind === "video"
      ? (["video", "audio"] as const)
      : (["audio", "video"] as const);

  for (const candidate of candidates) {
    const metadata = await loadMediaElementMetadata(
      options.previewUrl,
      candidate,
    );
    if (!metadata) {
      continue;
    }

    return {
      id: options.id,
      name: options.name,
      kind: metadata.kind,
      durationSeconds: metadata.durationSeconds,
      width: metadata.width,
      height: metadata.height,
      hasAudio: metadata.kind === "audio",
      hasVideo: metadata.kind === "video",
      fileSizeBytes: options.fileSizeBytes,
      lastModified: options.lastModified,
      color: options.palette.color,
      accent: options.palette.accent,
      previewUrl: options.previewUrl,
      sourcePath: options.sourcePath,
      availability: "ready",
    };
  }

  return {
    id: options.id,
    name: options.name,
    kind: guessedKind,
    durationSeconds: 0,
    hasAudio: guessedKind === "audio",
    hasVideo: guessedKind === "video",
    fileSizeBytes: options.fileSizeBytes,
    lastModified: options.lastModified,
    color: options.palette.color,
    accent: options.palette.accent,
    previewUrl: options.previewUrl,
    sourcePath: options.sourcePath,
    availability: "ready",
  };
}
