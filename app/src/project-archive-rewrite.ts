// A session's linked media paths swapped for their entries in a `.zvd`
// archive (see project-archive-export.ts).

import { normalizeMediaPath } from "./app/util.ts";
import {
  customLutMediaPath,
  customLutValue,
  isLutEffectName,
  LUT_KEY,
} from "./fx/effects/lut/lut.ts";
import { isShapeEffectName, SHAPE_KEY } from "./fx/effects/shape/shape.ts";
import {
  customShapeMediaPath,
  customShapeValue,
} from "./fx/effects/shape/shapes/custom.ts";
import { isLinkedPath } from "./project-archive-media-paths.ts";
import type { ProjectSession } from "./session.ts";

type SessionEffect = NonNullable<ProjectSession["effects"]>[number];

type Rewrite = <T>(value: T) => T;

// A Custom shape names its SVG in its Shape parameter, and a custom LUT
// its .cube file in its LUT parameter.
const EFFECT_MEDIA_PARAMETERS = [
  {
    key: LUT_KEY,
    matches: isLutEffectName,
    mediaPath: customLutMediaPath,
    value: customLutValue,
  },
  {
    key: SHAPE_KEY,
    matches: isShapeEffectName,
    mediaPath: customShapeMediaPath,
    value: customShapeValue,
  },
];

function rewriteEffectMedia(
  effect: SessionEffect,
  rewrite: Rewrite,
): SessionEffect {
  for (const { key, matches, mediaPath, value } of EFFECT_MEDIA_PARAMETERS) {
    const parameter = effect.parameters?.[key];
    const path = matches(effect.effectName)
      ? mediaPath(parameter?.stringValue)
      : undefined;
    if (path) {
      return {
        ...effect,
        parameters: {
          ...effect.parameters,
          [key]: { ...parameter, stringValue: value(rewrite(path)) },
        },
      };
    }
  }
  return effect;
}

function rewriteTrackRecordings(
  track: NonNullable<ProjectSession["tracks"]>[number],
  rewrite: Rewrite,
) {
  if (!track.recordings) {
    return track;
  }
  return {
    ...track,
    recordings: track.recordings.map((recording) => ({
      ...recording,
      filename: rewrite(recording.filename),
    })),
  };
}

// The session with each linked path in `archivePaths` (keyed by
// normalizeMediaPath) swapped for its archive entry. Paths without one are
// left as they are.
export function rewriteSessionMediaPaths(
  session: ProjectSession,
  archivePaths: Map<string, string>,
): ProjectSession {
  const rewrite: Rewrite = <T>(value: T): T =>
    isLinkedPath(value)
      ? ((archivePaths.get(normalizeMediaPath(value.trim())) ?? value) as T)
      : value;
  const rewritten: ProjectSession = { ...session };
  if (session.clips) {
    rewritten.clips = session.clips.map((clip) => ({
      ...clip,
      filePath: rewrite(clip.filePath),
    }));
  }
  if (session.tracks) {
    rewritten.tracks = session.tracks.map((track) =>
      rewriteTrackRecordings(track, rewrite),
    );
  }
  if (session.audioFilename !== undefined) {
    rewritten.audioFilename = rewrite(session.audioFilename);
  }
  if (session.effects) {
    rewritten.effects = session.effects.map((effect) =>
      rewriteEffectMedia(effect, rewrite),
    );
  }
  if (session.mediaRanges) {
    rewritten.mediaRanges = session.mediaRanges.map((range) => ({
      ...range,
      path: rewrite(range.path),
    }));
  }
  return rewritten;
}
