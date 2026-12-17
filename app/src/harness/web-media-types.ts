// Shared shapes for the web media analysis modules.
import type { Palette } from "../media";

export type WebMediaRuntime = {
  mediabunny: typeof import("mediabunny");
};

export type MediaAnalysisOptions = {
  id: string;
  name: string;
  previewUrl: string;
  palette: Palette;
  sourcePath?: string;
  // Known for a local file, so its details survive a failed analysis.
  fileSizeBytes?: number;
  lastModified?: number;
};
