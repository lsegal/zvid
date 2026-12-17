// Probes which video codecs this device can encode for an export.
import { useEffect, useState } from "react";
import type { ExportOptions } from "../export-options.ts";
import { canEncodeVideo } from "../harness/export-bridge.ts";
import {
  type EncodableVideoCodec,
  type VideoCodecSupport,
  videoBitrateMbps,
} from "../session-settings.ts";

const PROBED_CODECS: readonly EncodableVideoCodec[] = [
  "h264",
  "hevc",
  "av1",
  "vp8",
  "vp9",
];

// Which codecs this device can encode at the export's size and bitrate,
// checked again (after a pause) whenever those change.
export function useVideoCodecSupport(options: ExportOptions, valid: boolean) {
  const [support, setSupport] = useState<VideoCodecSupport>({});
  const width = options.canvasWidth;
  const height = options.canvasHeight;
  const bitrate = valid ? Math.round(videoBitrateMbps(options) * 1e6) : 0;
  useEffect(() => {
    if (!valid || !bitrate) {
      return;
    }
    let canceled = false;
    const timeout = window.setTimeout(async () => {
      const next: VideoCodecSupport = {};
      for (const codec of PROBED_CODECS) {
        next[codec] = await canEncodeVideo(codec, {
          width,
          height,
          bitrate,
        }).catch(() => false);
      }
      if (!canceled) {
        setSupport(next);
      }
    }, 150);
    return () => {
      canceled = true;
      window.clearTimeout(timeout);
    };
  }, [bitrate, height, valid, width]);
  return support;
}
