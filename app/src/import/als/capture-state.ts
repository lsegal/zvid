// Decodes the saved state of the capture plugins Live sets can carry: Layers
// Record's hex-encoded JSON and ZVID Capture's JSON, which its AU wraps in a
// property list.

import { plistDataValue } from "./plist.ts";

/** One recording made by the Layers Record plugin on a track. */
export interface LayersRecording {
  filename: string;
  /** `[width, height]` in pixels. */
  dimensions: [number, number];
  /** Frame rate as a `[numerator, denominator]` fraction. */
  fps: [number, number];
  frameStart: number;
}

/** Decoded `ProcessorState` of a Layers Record plugin instance. */
export interface LayersState {
  version: string;
  recordings: LayersRecording[];
}

/** Where ZVID Capture wrote its files; `filename` is relative to it. */
export type RecordRoot = "project" | "documents";

/** One transport play→stop span captured by ZVID Capture. */
export interface ZvidCaptureTake extends LayersRecording {
  /** Seconds into the file where playback started. */
  fileOffsetSec: number;
  /** Song time at play start, or `null` for an unanchored capture. */
  transportStartSec: number | null;
  transportStartBeats: number | null;
  durationSec: number;
  /** ISO 8601 timestamp, or `""` when the plugin did not save one. */
  createdAt: string;
  /**
   * The root this take's file is under, chosen when its capture armed.
   * Absent in states saved before roots were kept per take; those use the
   * state's `recordRoot`.
   */
  recordRoot?: RecordRoot;
}

/** Decoded state of a ZVID Capture plugin instance (Layers-compatible). */
export interface ZvidCaptureState extends LayersState {
  /** The latest capture's root, for takes without their own. */
  recordRoot: RecordRoot;
  recordings: ZvidCaptureTake[];
}

/** Decodes the hex-encoded JSON `ProcessorState` of a Layers Record device. */
export function decodeLayersState(hex: string): LayersState {
  const bytes = hexToBytes(hex, "Layers Record state");
  const state = JSON.parse(new TextDecoder().decode(bytes)) as {
    version?: unknown;
    recordings?: Array<Record<string, unknown>>;
  };
  return {
    version: String(state.version ?? ""),
    recordings: (state.recordings ?? []).map((recording) => ({
      filename: String(recording.filename ?? ""),
      dimensions: pair(recording.dimensions),
      fps: pair(recording.fps),
      frameStart: Number(recording.frameStart ?? 0),
    })),
  };
}

/** Decodes the UTF-8 JSON state a ZVID Capture instance saves. */
export function decodeZvidCaptureState(bytes: Uint8Array): ZvidCaptureState {
  const state = JSON.parse(new TextDecoder().decode(bytes)) as {
    version?: unknown;
    recordRoot?: unknown;
    recordings?: Array<Record<string, unknown>>;
  };
  return {
    version: String(state.version ?? ""),
    recordRoot: state.recordRoot === "project" ? "project" : "documents",
    recordings: (state.recordings ?? []).map((recording) => ({
      filename: String(recording.filename ?? ""),
      dimensions: pair(recording.dimensions),
      fps: pair(recording.fps),
      frameStart: Number(recording.frameStart ?? 0),
      fileOffsetSec: Number(recording.fileOffsetSec ?? 0),
      transportStartSec: nullableNumber(recording.transportStartSec),
      transportStartBeats: nullableNumber(recording.transportStartBeats),
      durationSec: Number(recording.durationSec ?? 0),
      createdAt: String(recording.createdAt ?? ""),
      ...(isRecordRoot(recording.recordRoot) && {
        recordRoot: recording.recordRoot,
      }),
    })),
  };
}

function isRecordRoot(value: unknown): value is RecordRoot {
  return value === "project" || value === "documents";
}

/**
 * Decodes ZVID Capture's AU state: the hex-encoded ClassInfo property list
 * Live saves in `<Buffer>`, whose `zvid-state` data key holds the JSON.
 */
export function decodeZvidCaptureAuBuffer(hex: string): ZvidCaptureState {
  const bytes = hexToBytes(hex, "ZVID Capture AU state");
  const state = plistDataValue(bytes, ZVID_STATE_KEY);
  if (!state) {
    throw new Error(`ZVID Capture AU state has no "${ZVID_STATE_KEY}" key`);
  }
  return decodeZvidCaptureState(state);
}

const ZVID_STATE_KEY = "zvid-state";

export function hexToBytes(
  hex: string,
  label = "ZVID Capture state",
): Uint8Array {
  const digits = hex.replace(/\s+/g, "");
  if (digits.length % 2 !== 0 || /[^0-9a-fA-F]/.test(digits)) {
    throw new Error(`${label} is not valid hex`);
  }
  const bytes = new Uint8Array(digits.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(digits.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function pair(value: unknown): [number, number] {
  const [a, b] = Array.isArray(value) ? value : [];
  return [Number(a ?? 0), Number(b ?? 0)];
}

function nullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}
