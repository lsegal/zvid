// File ▸ Export ▸ Project…: the `.zvd` filename it suggests, and the session
// it writes. The session goes into a `.zvd` project archive as its
// `project.json` (see project-archive-export.ts). Exporting always asks where
// to write, even for a session opened from a path.

import type { ClipWarp } from "./clip-warp.ts";
import type { EffectAnimation } from "./fx-animation-defaults.ts";
import type { EffectModulation } from "./fx-modulation-defaults.ts";
import {
  pruneExcludedLayers,
  pruneMaskTargets,
  renameClipEffectTracks,
  renameSourceClipEffectTracks,
} from "./fx-stack.ts";
import type { KeyMapping } from "./key-map.ts";
import type { MediaItem } from "./media.ts";
import { savedMediaRanges } from "./media-range.ts";
import type { MidiNote } from "./midi-clip.ts";
import type { MidiClipTimeline } from "./midi-clip-timeline.ts";
import type { MidiMapping } from "./midi-map.ts";
import type { ProjectSession } from "./session.ts";
import {
  saveLayerClips,
  saveSelections,
  saveSourceClips,
  sourceClipId,
  toFrames,
} from "./session-save-clips.ts";
import { SOURCE_SPAN_ID_PREFIX } from "./session-save-read.ts";
import type { SessionEncoding } from "./session-settings.ts";
import type { WorkspaceSessionSource } from "./workspace-session.ts";

export const PROJECT_FILE_EXTENSION = ".zvd";
const DEFAULT_PROJECT_FILENAME = `zvid-session${PROJECT_FILE_EXTENSION}`;

function basename(rawPath: string) {
  return rawPath.split(/[/\\]/).filter(Boolean).pop() ?? rawPath;
}

// The filename Export ▸ Project… suggests: the opened session's name, or the
// session's own name, with its session extension swapped for `.zvd`.
export function projectExportFilename(
  source: WorkspaceSessionSource,
  sessionName: string | null,
) {
  const name =
    source.kind === "none" ? sessionName : source.name || sessionName;
  const trimmed = basename(name?.trim() ?? "").replace(
    /\.(zvd|lvp|json|als)$/i,
    "",
  );
  return trimmed
    ? `${trimmed}${PROJECT_FILE_EXTENSION}`
    : DEFAULT_PROJECT_FILENAME;
}

export type SaveableLane = {
  id: string;
  name: string;
  colorIndex: number;
  fxEnabled?: boolean;
  hidden?: boolean;
};

export type SaveableSourceTrack = {
  id: string;
  name: string;
  colorIndex: number;
  recordingPaths: string[];
  fxEnabled?: boolean;
  hidden?: boolean;
};

export type SaveableSourceSpan = {
  id: string;
  sourceTrackId: string;
  label: string;
  mediaPath: string;
  startQ: number;
  durationSeconds: number;
  trimStartSeconds: number;
  warp?: ClipWarp;
  notes?: MidiNote[];
  midiTimeline?: MidiClipTimeline;
  retimeAnchorOffsetSeconds?: number;
};

export type SaveableClip = {
  id: string;
  kind?: "fill" | "text" | "fx";
  sourceSpanId?: string;
  sourceTrackId: string;
  laneId: string;
  startQ: number;
  durationSeconds: number;
  // Source position minus song position, in seconds, measured against the
  // source clip offset `sourceSpanOffsetSeconds` (see
  // source-track-content.ts).
  sourceOffsetSeconds?: number;
  sourceSpanOffsetSeconds?: number;
  retimeAnchorOffsetSeconds?: number;
};

export type SaveableEffect = {
  id: string;
  trackId: string;
  effectName: string;
  parameters: Array<{ key: string; value: string; numericValue?: number }>;
  enabled?: boolean;
  animation?: EffectAnimation;
  modulation?: EffectModulation;
  defaulted?: boolean;
};

export type SaveableProject = {
  bpm: number;
  fps: number;
  canvasWidth: number;
  canvasHeight: number;
  encoding?: SessionEncoding;
  zoom: number;
  timelineMode: string;
  snapEnabled: boolean;
  signatureId?: string;
  lanes: SaveableLane[];
  sourceTracks: SaveableSourceTrack[];
  sourceSpans: SaveableSourceSpan[];
  clips: SaveableClip[];
  effects: SaveableEffect[];
  mediaItems: Array<
    Pick<
      MediaItem,
      "id" | "name" | "sourcePath" | "rangeInSeconds" | "rangeOutSeconds"
    >
  >;
  projectDurationFrames?: number;
  sourceTracksLocked?: boolean;
  keyMappings?: readonly KeyMapping[];
  midiMappings?: readonly MidiMapping[];
};

export type SaveableView = {
  playheadQ: number;
  selectedClipId?: string;
};

function quartersToSeconds(quarters: number, bpm: number) {
  return (quarters * 60) / bpm;
}

function toSessionParameters(parameters: SaveableEffect["parameters"]) {
  const result: NonNullable<
    NonNullable<ProjectSession["effects"]>[number]["parameters"]
  > = {};
  for (const parameter of parameters) {
    result[parameter.key] =
      typeof parameter.numericValue === "number" &&
      Number.isFinite(parameter.numericValue)
        ? { floatValue: parameter.numericValue }
        : { stringValue: parameter.value };
  }
  return result;
}

// Keeps `value` under `key` when it is set, and leaves the key out otherwise.
function optional<K extends string, V>(key: K, value: V | undefined) {
  return value === undefined ? {} : ({ [key]: value } as { [P in K]: V });
}

// Keeps a non-empty list under `key`, and leaves the key out otherwise.
function nonEmpty<K extends string, L extends readonly unknown[]>(
  key: K,
  list: L | undefined,
) {
  return list?.length ? ({ [key]: list } as { [P in K]: L }) : {};
}

function saveTrackFlags(track: { fxEnabled?: boolean; hidden?: boolean }) {
  return {
    ...(track.fxEnabled === false ? { fxEnabled: false } : {}),
    ...(track.hidden ? { hidden: true } : {}),
  };
}

// An Order only keeps exclusions of layers that still exist, and a Mask
// only a Target that still exists. Source
// clips load back as `source-<clip id>`, so their own stacks are saved
// under that id too.
function saveEffects(
  project: SaveableProject,
  savedClipIds: ReadonlyMap<string, string>,
): NonNullable<ProjectSession["effects"]> {
  const laneIds = project.lanes.map((lane) => lane.id);
  return renameSourceClipEffectTracks(
    renameClipEffectTracks(
      pruneMaskTargets(pruneExcludedLayers(project.effects, laneIds), laneIds),
      savedClipIds,
    ),
    new Map(
      project.sourceSpans.map((span) => [
        span.id,
        `${SOURCE_SPAN_ID_PREFIX}${sourceClipId(span.id)}`,
      ]),
    ),
  ).map((effect) => ({
    id: effect.id,
    trackId: effect.trackId,
    effectName: effect.effectName,
    parameters: toSessionParameters(effect.parameters),
    ...(effect.enabled === false ? { enabled: false } : {}),
    ...(effect.animation ? { animation: effect.animation } : {}),
    ...(effect.modulation ? { modulation: effect.modulation } : {}),
    ...(effect.defaulted ? { defaulted: true } : {}),
  }));
}

function saveTimeline(project: SaveableProject): ProjectSession["timeline"] {
  return {
    bpm: project.bpm,
    fps: project.fps,
    canvasWidth: project.canvasWidth,
    canvasHeight: project.canvasHeight,
    displaySeconds: project.timelineMode === "timecode",
    snapToBeat: project.snapEnabled,
    ...optional("timeSignature", project.signatureId),
    zoom: project.zoom,
    ...optional("projectDuration", project.projectDurationFrames),
    ...(project.encoding ? { encoding: project.encoding } : {}),
  };
}

// Writes the project as the `project.json` session that opens back into the same
// arrangement. Selections point at their source track by track and
// position, the way the Layers app stores them. Fill and text clips, bypass flags,
// animation settings and slipped clips go in zvid-only fields the Layers app
// ignores.
export function projectToSession(
  project: SaveableProject,
  view: SaveableView,
): ProjectSession {
  const { bpm, fps } = project;
  const { selections, savedClipIds } = saveSelections(project, view);

  const session: ProjectSession = {
    mainTracks: project.lanes.map((lane) => ({
      id: lane.id,
      name: lane.name,
      colorIndex: lane.colorIndex,
      ...saveTrackFlags(lane),
    })),
    tracks: project.sourceTracks.map((track) => ({
      id: track.id,
      name: track.name,
      colorIndex: track.colorIndex,
      ...saveTrackFlags(track),
      recordings: track.recordingPaths.map((filename) => ({ filename })),
    })),
    clips: saveSourceClips(project),
    selections,
    ...nonEmpty("fills", saveLayerClips(project, view, "fill")),
    ...nonEmpty("texts", saveLayerClips(project, view, "text")),
    ...nonEmpty("fxClips", saveLayerClips(project, view, "fx")),
    effects: saveEffects(project, savedClipIds),
    timeline: saveTimeline(project),
    playPosition: toFrames(quartersToSeconds(view.playheadQ, bpm), fps),
    sourceTracksLocked: project.sourceTracksLocked === true,
    ...nonEmpty("mediaRanges", savedMediaRanges(project.mediaItems)),
    ...nonEmpty("keyMappings", project.keyMappings),
    ...nonEmpty("midiMappings", project.midiMappings),
    // The effects are written as they are, so a removed Order stays removed.
    orderDefaulted: true,
    // Text and Color are written on the clips that carry them.
    clipContentEffects: true,
    // Clips are written with their Gain, so a removed Gain stays removed.
    audioGainDefaulted: true,
    // MIDI clips are written with their MIDI effects, so a removed Synth
    // stays removed.
    midiClipEffects: true,
    // Tracks are written with their MIDI effects.
    midiTrackEffects: true,
  };

  return session;
}

export {
  readSelectionSlip,
  readSelectionTrackOffset,
  readSessionFills,
  readSessionFxClips,
  readSessionMediaRanges,
  readSessionTexts,
  readWarpAnchorSeconds,
  type SelectionSlip,
  type SessionLayerClip,
} from "./session-save-read.ts";
