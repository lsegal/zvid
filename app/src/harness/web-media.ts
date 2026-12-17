import type { RecordingProbe } from "../als-import";
import {
  createMediaId,
  inferMediaKind,
  isImageMimeType,
  type MediaItem,
  type Palette,
  withMediaType,
} from "../media";
import { probeMediaDetails } from "../media-details.ts";
import type { ServerMediaRef } from "../session";
import { probeVideoInput } from "../video-format-probe";
import type { MediaSelection } from "./contracts";
import { createFrameThumbnailer, type FrameSource } from "./frame-thumbnails";
import { createMetadataFallbackItem } from "./web-media-element-metadata";
import { analyzeImageMedia, analyzeLutMedia } from "./web-media-still";
import {
  canvasToObjectUrl,
  generateThumbnailFromVideoElement,
} from "./web-media-thumbnail";
import type { MediaAnalysisOptions, WebMediaRuntime } from "./web-media-types";

let runtimePromise: Promise<WebMediaRuntime> | null = null;

// Opens `url` for frame decoding, or resolves null when it has no video track
// this browser can decode.
async function openFrameSource(url: string): Promise<FrameSource | null> {
  const { ALL_FORMATS, BlobSource, CanvasSink, Input, UrlSource } = (
    await loadRuntime()
  ).mediabunny;
  // Blob URLs cannot serve range requests, and fetching one is cheap.
  const source = url.startsWith("blob:")
    ? new BlobSource(await (await fetch(url)).blob())
    : new UrlSource(url);
  const input = new Input({ formats: ALL_FORMATS, source });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) {
      input.dispose();
      return null;
    }
    const firstTimestamp = await track.getFirstTimestamp();
    const lastTimestamp = Math.max(
      firstTimestamp,
      (await track.computeDuration()) - 0.05,
    );
    const sinks = new Map<string, InstanceType<typeof CanvasSink>>();
    return {
      async frameAt(timeSeconds, { width, height }) {
        const sizeKey = `${width}x${height}`;
        let sink = sinks.get(sizeKey);
        if (!sink) {
          sink = new CanvasSink(track, { width, height, fit: "cover" });
          sinks.set(sizeKey, sink);
        }
        const time = Math.min(
          Math.max(timeSeconds, firstTimestamp),
          lastTimestamp,
        );
        const frame =
          (await sink.getCanvas(time)) ??
          (await sink.getCanvas(firstTimestamp));
        return frame?.canvas ?? null;
      },
      dispose() {
        input.dispose();
      },
    };
  } catch (error) {
    input.dispose();
    throw error;
  }
}

const frameThumbnailer = createFrameThumbnailer({
  open: openFrameSource,
  encode: canvasToObjectUrl,
  fallback: generateThumbnailFromVideoElement,
});

export function generateThumbnailFromUrlAtTime(
  url: string,
  timeSeconds: number,
  options?: {
    width?: number;
    height?: number;
  },
) {
  return frameThumbnailer.generate(url, timeSeconds, {
    width: options?.width ?? 240,
    height: options?.height ?? 420,
  });
}

async function loadRuntime() {
  if (!runtimePromise) {
    runtimePromise = import("mediabunny").then((mediabunny) => ({
      mediabunny,
    }));
  }

  return runtimePromise;
}

async function analyzeInputMedia(
  input: import("mediabunny").Input,
  options: MediaAnalysisOptions,
  runtime: WebMediaRuntime,
): Promise<MediaItem> {
  const { CanvasSink } = runtime.mediabunny;

  try {
    const durationSeconds = await input.computeDuration();
    const videoTrack = await input.getPrimaryVideoTrack();
    const audioTrack = await input.getPrimaryAudioTrack();

    let thumbnailUrl: string | undefined;
    let fps: number | undefined;

    if (videoTrack) {
      const sink = new CanvasSink(videoTrack, {
        width: 240,
        height: 420,
        fit: "cover",
        poolSize: 1,
      });
      const timestamp = Math.min(
        Math.max(durationSeconds * 0.18, 0.1),
        Math.max(durationSeconds - 0.05, 0.1),
      );
      const wrappedCanvas = await sink.getCanvas(timestamp);
      if (wrappedCanvas) {
        thumbnailUrl = await canvasToObjectUrl(wrappedCanvas.canvas);
      }

      fps = (await videoTrack.computePacketStats(240)).averagePacketRate;
    }

    const details = await probeMediaDetails(input, durationSeconds);

    return {
      id: options.id,
      name: options.name,
      kind: videoTrack ? "video" : "audio",
      durationSeconds,
      width: videoTrack?.displayWidth,
      height: videoTrack?.displayHeight,
      fps,
      sampleRate: audioTrack?.sampleRate,
      channels: audioTrack?.numberOfChannels,
      hasAudio: Boolean(audioTrack),
      hasVideo: Boolean(videoTrack),
      ...details,
      fileSizeBytes: details.fileSizeBytes ?? options.fileSizeBytes,
      lastModified: options.lastModified,
      color: options.palette.color,
      accent: options.palette.accent,
      previewUrl: options.previewUrl,
      thumbnailUrl,
      sourcePath: options.sourcePath,
      availability: "ready",
    };
  } finally {
    input.dispose();
  }
}

async function analyzeLocalMediaFile(
  file: File,
  palette: Palette,
  runtime: WebMediaRuntime,
) {
  const image =
    isImageMimeType(file.type) || inferMediaKind(file.name) === "image";
  const previewUrl = URL.createObjectURL(
    image ? withMediaType(file, file.name) : file,
  );
  const options: MediaAnalysisOptions = {
    id: createMediaId(file),
    name: file.name,
    previewUrl,
    palette,
    fileSizeBytes: file.size,
    lastModified: file.lastModified,
  };
  if (image) {
    return analyzeImageMedia(options);
  }
  if (inferMediaKind(file.name) === "lut") {
    return analyzeLutMedia(options);
  }
  const { ALL_FORMATS, BlobSource, Input } = runtime.mediabunny;

  try {
    return await analyzeInputMedia(
      new Input({
        formats: ALL_FORMATS,
        source: new BlobSource(file),
      }),
      options,
      runtime,
    );
  } catch (error) {
    console.warn(
      "[zvid] Falling back to HTML media metadata for local file analysis.",
      {
        name: file.name,
        error,
      },
    );
    return createMetadataFallbackItem(options);
  }
}

async function analyzeServerMediaRef(
  ref: ServerMediaRef,
  palette: Palette,
  runtime: WebMediaRuntime,
) {
  const { ALL_FORMATS, Input, UrlSource } = runtime.mediabunny;
  const options: MediaAnalysisOptions = {
    id: ref.id,
    name: ref.name,
    previewUrl: ref.url,
    palette,
    sourcePath: ref.path,
  };
  if (inferMediaKind(ref.name) === "image") {
    return analyzeImageMedia(options);
  }
  if (inferMediaKind(ref.name) === "lut") {
    return analyzeLutMedia(options);
  }

  try {
    return await analyzeInputMedia(
      new Input({
        formats: ALL_FORMATS,
        source: new UrlSource(ref.url),
      }),
      options,
      runtime,
    );
  } catch (error) {
    console.warn(
      "[zvid] Falling back to HTML media metadata for session media analysis.",
      {
        path: ref.path,
        error,
      },
    );
    return createMetadataFallbackItem(options);
  }
}

// Frame count, rate and size of a recording, read from its container metadata.
export async function probeRecordingFrames(
  url: string,
): Promise<RecordingProbe | null> {
  const runtime = await loadRuntime();
  const { ALL_FORMATS, Input, UrlSource } = runtime.mediabunny;
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(url) });
  try {
    return await probeVideoInput(input);
  } finally {
    input.dispose();
  }
}

export async function analyzeMediaSelection(
  selection: MediaSelection,
  palettes: Palette[],
  startIndex: number,
) {
  const runtime = await loadRuntime();

  return selection.kind === "files"
    ? Promise.all(
        selection.files.map((file, index) =>
          analyzeLocalMediaFile(
            file,
            palettes[(startIndex + index) % palettes.length] ?? palettes[0],
            runtime,
          ),
        ),
      )
    : Promise.all(
        selection.refs.map((ref, index) =>
          analyzeServerMediaRef(
            ref,
            palettes[(startIndex + index) % palettes.length] ?? palettes[0],
            runtime,
          ),
        ),
      );
}

export async function destroyWebMediaRuntime() {
  runtimePromise = null;
}
