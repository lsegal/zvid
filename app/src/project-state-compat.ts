import type { ProjectState, SourceSpan, SourceTrack } from "./app/types.ts";
import { getSwatch, stripFilenameExtension } from "./app/util.ts";
import { addDefaultGain } from "./default-gain.ts";
import type { MediaItem } from "./media.ts";
import { nextSourceTrackColorIndex } from "./source-track-color.ts";

export { migrateClipContentEffects } from "./project-state-compat-clip-content.ts";
export {
  migrateDefaultOrder,
  migrateEffectAnimation,
  migrateEffectModulation,
  migrateRenamedEffects,
} from "./project-state-compat-effects.ts";
export {
  migrateColorizeReactivity,
  migrateOrderOuterMargin,
} from "./project-state-compat-parameters.ts";

type MainAudioState = Pick<
  ProjectState,
  "mediaItems" | "sourceTracks" | "sourceSpans" | "effects"
>;

// The source track, clip and Gain a session's main audio becomes. Their ids
// come from the media's, so peers migrating the same snapshot agree on them.
export function mainAudioSourceTrackId(mediaId: string) {
  return `main-audio-track-${mediaId}`;
}

export function mainAudioSourceSpanId(mediaId: string) {
  return `main-audio-span-${mediaId}`;
}

function mainAudioGainId(mediaId: string) {
  return `main-audio-gain-${mediaId}`;
}

// Sessions used to have one "main audio" file, saved as `mainAudioId` (or
// `masterAudioId` on builds before that rename). Audio comes only from clips
// now, so the main audio becomes a source track of its own, named after the
// file, with one clip of the whole file from time 0 at a 0 dB Gain, so it
// sounds as it did, and the field is dropped. A file whose length is not known yet, as when a session file is
// opened before its media is analyzed, gets `fallbackDurationSeconds` and is
// marked to fit the file once its length is known.
export function migrateMainAudio<T extends MainAudioState>(
  snapshot: T & { mainAudioId?: string; masterAudioId?: string },
  fallbackDurationSeconds = 0,
): T {
  if (!("mainAudioId" in snapshot) && !("masterAudioId" in snapshot)) {
    return snapshot;
  }

  const { mainAudioId, masterAudioId, ...rest } = snapshot;
  const state = rest as unknown as T;
  const mediaId = mainAudioId ?? masterAudioId;
  const media = mediaId
    ? state.mediaItems.find((item) => item.id === mediaId)
    : undefined;
  const trackId = mediaId ? mainAudioSourceTrackId(mediaId) : "";
  if (!media || state.sourceTracks.some((track) => track.id === trackId)) {
    return state;
  }

  const mediaPath = media.sourcePath ?? media.name;
  const track: SourceTrack = {
    id: trackId,
    name: stripFilenameExtension(media.name),
    colorIndex: nextSourceTrackColorIndex(state.sourceTracks),
    recordingPaths: [mediaPath],
  };
  const swatch = getSwatch(track.colorIndex);
  const known = media.durationSeconds > 0;
  const span: SourceSpan = {
    id: mainAudioSourceSpanId(media.id),
    sourceTrackId: track.id,
    label: track.name,
    mediaPath,
    mediaId: media.id,
    startQ: 0,
    durationSeconds: known
      ? media.durationSeconds
      : Math.max(1, fallbackDurationSeconds),
    trimStartSeconds: 0,
    ...(known ? {} : { fitsMedia: true as const }),
    tint: swatch.color,
    accent: swatch.accent,
  };
  return {
    ...state,
    sourceTracks: [...state.sourceTracks, track],
    sourceSpans: [...state.sourceSpans, span],
    effects: addDefaultGain(
      state.effects,
      { sourceSpans: [span] },
      state.mediaItems,
      () => mainAudioGainId(media.id),
    ),
  };
}

// Sets source clips marked to fit their media to its length, once it is
// known.
export function fitSourceSpansToMedia(
  sourceSpans: SourceSpan[],
  mediaItems: readonly MediaItem[],
) {
  if (!sourceSpans.some((span) => span.fitsMedia)) {
    return sourceSpans;
  }

  let changed = false;
  const next = sourceSpans.map((span) => {
    const durationSeconds = span.fitsMedia
      ? mediaItems.find((item) => item.id === span.mediaId)?.durationSeconds
      : undefined;
    if (!durationSeconds || !(durationSeconds > 0)) {
      return span;
    }

    changed = true;
    const { fitsMedia: _fitsMedia, ...rest } = span;
    return { ...rest, durationSeconds };
  });
  return changed ? next : sourceSpans;
}

// Sessions saved before the snap grid selector was removed carry a
// `snapMode`. Snapping now always follows the zoom-adaptive grid, so drop it
// rather than keep writing it back out.
export function stripLegacySnapMode<T extends object>(snapshot: T): T {
  if (!("snapMode" in snapshot)) {
    return snapshot;
  }
  const { snapMode: _snapMode, ...rest } = snapshot as T & {
    snapMode?: unknown;
  };
  return rest as T;
}

// Peers on builds from before selection was per-user mark clips with a
// `selected` flag. Selection is local, so drop it rather than let a stale
// flag travel with the project.
export function stripClipSelectionFlags<T extends object>(snapshot: T): T {
  const { clips } = snapshot as T & { clips?: unknown };
  if (
    !Array.isArray(clips) ||
    !clips.some(
      (clip) => typeof clip === "object" && clip && "selected" in clip,
    )
  ) {
    return snapshot;
  }
  return {
    ...snapshot,
    clips: clips.map((clip) => {
      if (typeof clip !== "object" || !clip || !("selected" in clip)) {
        return clip;
      }
      const { selected: _selected, ...rest } = clip;
      return rest;
    }),
  };
}
