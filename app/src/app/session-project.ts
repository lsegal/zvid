import { migrateDefaultGain } from "../default-gain.ts";
import { clampSessionEffectParameters } from "../fx/stack/session-parameters.ts";
import {
  ensureLayerLayouts,
  mapEffects,
  pruneClipEffects,
  pruneSourceEffects,
} from "../fx-stack.ts";
import { readKeyMappings } from "../key-map.ts";
import type { MediaItem } from "../media.ts";
import { keepMediaRange } from "../media-range.ts";
import {
  migrateMidiClipEffects,
  migrateMidiTrackEffects,
} from "../midi-effects.ts";
import { readMidiMappings } from "../midi-map.ts";
import {
  migrateClipContentEffects,
  migrateColorizeReactivity,
  migrateDefaultOrder,
  migrateMainAudio,
  migrateOrderOuterMargin,
  migrateRenamedEffects,
} from "../project-state-compat.ts";
import {
  formatOverlapNote,
  resolveSessionOverlaps,
} from "../selection-overlaps.ts";
import type { ProjectSession } from "../session.ts";
import {
  readSessionCanvasDimension,
  readSessionFps,
} from "../session-format.ts";
import { readSessionEncoding } from "../session-settings.ts";
import { signatureById } from "../time-signature.ts";
import { ZOOM_MAX, ZOOM_MIN } from "../zoom.ts";
import { BPM_MAX, BPM_MIN, DEFAULT_LANES } from "./constants.ts";
import { adoptPendingMediaFormat } from "./media-session-format.ts";
import { patchProjectState } from "./project-state-patch.ts";
import {
  pickMediaByPath,
  readSessionLanes,
  readSessionLayerClips,
  readSessionSelections,
  readSessionSourceSpans,
  readSessionSourceTracks,
} from "./session-project-clips.ts";
import type {
  ArrangementClip,
  Lane,
  ProjectState,
  SourceSpan,
  SourceTrack,
} from "./types.ts";
import { basename, clamp } from "./util.ts";

export { patchProjectState } from "./project-state-patch.ts";
export { pickMediaByPath } from "./session-project-clips.ts";
export {
  buildStandaloneProject,
  makesStandaloneClip,
  mediaFrameRate,
} from "./standalone-project.ts";

export function mergeMediaItemsById(
  current: MediaItem[],
  incoming: MediaItem[],
) {
  const incomingById = new Map(incoming.map((item) => [item.id, item]));
  // Analysis knows nothing of the In/Out points set on the media.
  return current.map((item) => {
    const replacement = incomingById.get(item.id);
    return replacement ? keepMediaRange(item, replacement) : item;
  });
}

// Commits what analysis read about media the project holds. Media the
// project no longer holds, such as after the session was replaced while it
// was being read, changes nothing, so it leaves no undo step behind.
export function hydrateProjectMedia(
  current: ProjectState,
  incoming: MediaItem[],
) {
  const known = new Set(current.mediaItems.map((item) => item.id));
  if (!incoming.some((item) => known.has(item.id))) {
    return current;
  }

  return adoptPendingMediaFormat(
    patchProjectState(current, {
      mediaItems: mergeMediaItemsById(current.mediaItems, incoming),
    }),
  );
}

// A session edited by hand, or written by another tool such as an Ableton
// import, can hold any tempo. Keep it within the BPM control's range, and
// treat a tempo that isn't a number like a missing one.
export function readSessionBpm(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 120;
  }
  return clamp(value, BPM_MIN, BPM_MAX);
}

type LoadedLayout = {
  lanes: Lane[];
  sourceTracks: SourceTrack[];
  sourceSpans: SourceSpan[];
  arrangementClips: ArrangementClip[];
};

// Every layer gets its own Layout, taking over any global one, and an
// older session gets its default Order and its layers' Text and Color
// moved onto their text and fill clips, an old Colorize Reactivity
// becomes Reactive animation, an old Order Margin toggle becomes its
// Margin knob, a renamed effect takes its new name, and an older
// session's clips with sound get their Gain and its MIDI clips their
// tracks' Synth and Arpeggiator, as part of the load so none of it is a
// separate undo step. Effect parameters are clamped to their ranges and
// options (#1771, #1817). Stacks of clips, source tracks and source clips
// that could not be loaded are dropped with them.
function migrateSessionEffects(
  session: ProjectSession,
  layout: LoadedLayout,
  mediaItems: MediaItem[],
) {
  const { lanes, sourceTracks, sourceSpans, arrangementClips } = layout;
  return clampSessionEffectParameters(
    migrateMidiTrackEffects(
      migrateMidiClipEffects(
        migrateDefaultGain(
          migrateClipContentEffects(
            pruneSourceEffects(
              pruneClipEffects(
                migrateDefaultOrder(
                  ensureLayerLayouts(
                    migrateOrderOuterMargin(
                      migrateColorizeReactivity(
                        migrateRenamedEffects(mapEffects(session.effects)),
                      ),
                    ),
                    (lanes.length ? lanes : DEFAULT_LANES).map(
                      (lane) => lane.id,
                    ),
                  ),
                  session.orderDefaulted,
                ),
                arrangementClips,
              ),
              sourceTracks,
              sourceSpans,
            ),
            arrangementClips,
            session.clipContentEffects,
          ),
          { clips: arrangementClips, sourceSpans },
          mediaItems,
          session.audioGainDefaulted,
        ),
        session.tracks ?? [],
        sourceSpans,
        session.midiClipEffects,
      ),
      sourceSpans,
      session.midiTrackEffects,
    ),
  );
}

// The timeline settings a session was saved with, read back into the
// project's.
function readSessionTimeline(session: ProjectSession) {
  const timeline = session.timeline;
  return {
    canvasWidth: readSessionCanvasDimension(timeline?.canvasWidth) ?? 1080,
    canvasHeight: readSessionCanvasDimension(timeline?.canvasHeight) ?? 1920,
    ...(timeline?.encoding !== undefined
      ? { encoding: readSessionEncoding(timeline.encoding) }
      : {}),
    displaySeconds: timeline?.displaySeconds ?? false,
    snapToBeat: timeline?.snapToBeat ?? true,
    signatureId: signatureById(timeline?.timeSignature ?? "").id,
    zoom: clamp(timeline?.zoom ?? 1, ZOOM_MIN, ZOOM_MAX),
    projectDurationFrames: timeline?.projectDuration,
  };
}

export function sessionToProject(
  loadedSession: ProjectSession,
  mediaItems: MediaItem[],
) {
  // Stacked clips on one layer would hide all but the top one.
  const { session, ...overlaps } = resolveSessionOverlaps(loadedSession);
  const bpm = readSessionBpm(session.timeline?.bpm);
  const fps = readSessionFps(session.timeline?.fps) ?? 30;
  const lanes = readSessionLanes(session);
  const sourceTracks = readSessionSourceTracks(session);
  const context = {
    bpm,
    fps,
    sourceTracks,
    nameByTrack: new Map(sourceTracks.map((track) => [track.id, track.name])),
  };
  const sourceSpans = readSessionSourceSpans(session, mediaItems, context);
  const read = readSessionSelections(session, sourceSpans, context);
  const { arrangementClips } = read;

  const unresolvedPaths = arrangementClips
    .filter((clip) => !clip.mediaId && clip.mediaPath)
    .map((clip) => basename(clip.mediaPath));

  readSessionLayerClips(session, lanes, context, read);

  const effects = migrateSessionEffects(
    session,
    { lanes, sourceTracks, sourceSpans, arrangementClips },
    mediaItems,
  );

  // An old session's main audio becomes a source track of its own, with
  // its Gain.
  const audio = migrateMainAudio(
    {
      mediaItems,
      sourceTracks,
      sourceSpans,
      effects,
      mainAudioId: session.audioFilename
        ? pickMediaByPath(mediaItems, session.audioFilename)?.id
        : undefined,
    },
    (session.timeline?.projectDuration ?? 0) / fps,
  );

  return {
    bpm,
    fps,
    ...readSessionTimeline(session),
    lanes,
    sourceTracks: audio.sourceTracks,
    sourceSpans: audio.sourceSpans,
    arrangementClips,
    selectedClipId: read.selectedClipId,
    effects: audio.effects,
    playPositionFrames: session.playPosition ?? 0,
    playStartPositionFrames: session.playStartPosition ?? 0,
    sourceTracksLocked: session.sourceTracksLocked === true,
    keyMappings: readKeyMappings(session.keyMappings, audio.effects),
    midiMappings: readMidiMappings(session.midiMappings, audio.effects),
    unresolvedPaths,
    overlapNote: formatOverlapNote(overlaps),
  };
}
