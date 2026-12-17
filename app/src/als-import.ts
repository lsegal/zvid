import { basename } from "./als-import-paths.ts";
import type { ImportedAlsSession } from "./als-import-types.ts";
import {
  AlsConvertError,
  type AlsSkippedClip,
  type AlsSkipReason,
  convertAls,
  siblingAudioFilename,
} from "./import/als/convert.ts";
import { type AlsDocument, parseAlsXml } from "./import/als/parse.ts";

export {
  alsMediaCandidatePaths,
  alsRecordDirLocator,
  createAlsMediaLocator,
  resolveAlsMedia,
} from "./als-import-media.ts";
export {
  alsMediaSearchDirs,
  alsRecordRootDir,
  joinPath,
} from "./als-import-paths.ts";
export {
  formatAlsImportSummary,
  probeAlsRecordings,
  withFormatNotes,
} from "./als-import-probe.ts";
export type {
  AlsImportReport,
  AlsImportSummary,
  ImportedAlsSession,
  RecordingProbe,
} from "./als-import-types.ts";

// Opening an Ableton Live set (.als) as a zvid session. The set only names the
// Layers recordings and audio samples it uses, so the harnesses locate those
// files on disk and probe them before the session reaches the editor.

export class AlsImportError extends Error {
  name = "AlsImportError";
}

export function isAlsFilename(name: string) {
  return name.trim().toLowerCase().endsWith(".als");
}

// Live sets are gzip-compressed XML, so the gzip magic identifies one even
// when the file has been renamed.
export function isGzipBytes(bytes: Uint8Array) {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function isAlsSession(bytes: Uint8Array, name: string) {
  return isGzipBytes(bytes) || isAlsFilename(name);
}

// An imported set is never written back: saves target the sibling `.zvd` project.
export function alsSavePath(alsPath: string) {
  return alsPath.replace(/\.als$/i, ".zvd");
}

export async function readAlsXml(bytes: Uint8Array, name = "This file") {
  if (!isGzipBytes(bytes)) {
    throw new AlsImportError(
      `${name} is not an Ableton Live set: Live sets are gzip-compressed and this file is not.`,
    );
  }

  let xml: string;
  try {
    const stream = new Response(bytes as BodyInit).body?.pipeThrough(
      new DecompressionStream("gzip"),
    );
    xml = await new Response(stream).text();
  } catch {
    throw new AlsImportError(
      `${name} could not be decompressed. The Live set may be damaged or incomplete.`,
    );
  }

  if (!/<Ableton[\s>]/.test(xml.slice(0, 4096))) {
    throw new AlsImportError(`${name} is not an Ableton Live set.`);
  }

  return xml;
}

const SKIP_REASONS: Record<AlsSkipReason, string> = {
  disabled: "disabled",
  "no-recording": "no Layers recording",
  "no-take": "no ZVID take at its position",
  "shorter-than-frame": "shorter than a frame",
  "loop-too-short": "loop too short to import",
};

function describeClip(clip: AlsSkippedClip) {
  return `${clip.clipName || clip.clipId} on ${clip.trackName}`;
}

// What the import summary lists as skipped: each dropped clip and why.
function describeSkipped(skipped: AlsSkippedClip[]) {
  return skipped.map(
    (clip) => `${describeClip(clip)} (${SKIP_REASONS[clip.reason]})`,
  );
}

// The Layers app kept a set's mixdown as `<name>.wav` beside the set. When
// that file exists it opens as the imported session's main audio.
export function alsMainAudioPath(
  alsPath: string | undefined,
  exists: (path: string) => boolean,
) {
  if (!alsPath) {
    return undefined;
  }

  const audioPath = siblingAudioFilename(alsPath);
  return exists(audioPath) ? audioPath : undefined;
}

type ImportAlsOptions = {
  /** Mixdown audio for the set, usually from `alsMainAudioPath`. */
  audioFilename?: string;
};

async function convertAlsXml(
  xml: string,
  name: string,
  path: string | undefined,
  options: ImportAlsOptions,
): Promise<ImportedAlsSession> {
  let doc: AlsDocument;
  try {
    doc = parseAlsXml(xml);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new AlsImportError(`${name} could not be read: ${reason}.`);
  }

  let converted: ReturnType<typeof convertAls>;
  try {
    converted = convertAls(doc, {
      sessionFile: path,
      audioFilename: options.audioFilename,
    });
  } catch (error) {
    if (!(error instanceof AlsConvertError)) throw error;
    throw new AlsImportError(`${name} could not be read: ${error.message}.`);
  }
  const { session, summary } = converted;
  return {
    ...session,
    importReport: {
      skippedTracks: describeSkipped(summary.skipped),
      hasLayersVideo: summary.hasLayersVideo,
      ...(summary.recordRoots && { recordRoots: summary.recordRoots }),
      ...(summary.layersRecordTracks && {
        layersRecordTracks: summary.layersRecordTracks,
      }),
    },
  };
}

export async function importAls(
  bytes: Uint8Array,
  path?: string,
  options: ImportAlsOptions = {},
): Promise<ImportedAlsSession> {
  const name = path ? basename(path) : "This file";
  const xml = await readAlsXml(bytes, name);
  return convertAlsXml(xml, name, path, options);
}
