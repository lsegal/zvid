import { createClipWarp } from "../clip-warp.ts";
import { migrateDefaultGain, pruneDefaultGain } from "../default-gain.ts";
import { createFillClip } from "../fill-clip.ts";
import { clampSessionEffectParameters } from "../fx/stack/session-parameters.ts";
import { createFxClip } from "../fx-clip.ts";
import {
  clipEffectTrackId,
  ensureLayerLayouts,
  mapEffects,
  pruneClipEffects,
  pruneExcludedLayers,
  pruneSourceEffects,
  sourceClipEffectTrackId,
} from "../fx-stack.ts";
import { pruneKeyMappings, readKeyMappings } from "../key-map.ts";
import { isEffectMedia, isImageMedia, type MediaItem } from "../media.ts";
import { keepMediaRange } from "../media-range.ts";
import { readMidiNotes } from "../midi-clip.ts";
import { readMidiTimeline } from "../midi-clip-timeline.ts";
import {
  migrateMidiClipEffects,
  migrateMidiTrackEffects,
} from "../midi-effects.ts";
import { pruneMidiMappings, readMidiMappings } from "../midi-map.ts";
import {
  fitSourceSpansToMedia,
  migrateClipContentEffects,
  migrateColorizeReactivity,
  migrateDefaultOrder,
  migrateMainAudio,
  migrateOrderOuterMargin,
  migrateRenamedEffects,
} from "../project-state-compat.ts";
import { pruneRetimeAnchors, readRetimeAnchor } from "../retime-anchor.ts";
import {
  formatOverlapNote,
  resolveSessionOverlaps,
} from "../selection-overlaps.ts";
import { clipSourceFrame, type ProjectSession } from "../session.ts";
import { readClipTime } from "../session-clip-time.ts";
import {
  readSessionCanvasDimension,
  readSessionFps,
  snapFrameRate,
} from "../session-format.ts";
import {
  readSelectionTrackOffset,
  readSessionFills,
  readSessionFxClips,
  readSessionTexts,
  readWarpAnchorSeconds,
} from "../session-save.ts";
import { readSessionEncoding } from "../session-settings.ts";
import {
  sessionSourceTrackColorIndex,
  sourceTrackColorIndex,
} from "../source-track-color.ts";
import {
  getSourceTrackPieces,
  getSpanSourceOffsetSeconds,
} from "../source-track-content.ts";
import { createTextClip } from "../text-clip.ts";
import { signatureById } from "../time-signature.ts";
import { ZOOM_MAX, ZOOM_MIN } from "../zoom.ts";
import {
  BPM_MAX,
  BPM_MIN,
  DEFAULT_LANES,
  FILL_CLIP_ACCENT,
  FILL_CLIP_TINT,
  LEGACY_DEFAULT_LANES,
} from "./constants.ts";
import { adoptPendingMediaFormat } from "./media-session-format.ts";
import {
  chooseSourceSpanForWindow,
  quartersToSeconds,
  secondsToQuarters,
} from "./timeline-math.ts";
import type {
  ArrangementClip,
  Lane,
  ProjectState,
  SourceSpan,
  SourceTrack,
} from "./types.ts";
import { basename, clamp, getSwatch, normalizeMediaPath } from "./util.ts";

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

export function patchProjectState(
  current: ProjectState,
  patch: Partial<ProjectState>,
) {
  // Clips that are gone take their own effect stacks with them.
  if (patch.clips) {
    const effects = patch.effects ?? current.effects;
    const pruned = pruneClipEffects(effects, patch.clips);
    if (pruned !== effects) {
      patch = { ...patch, effects: pruned };
    }
  }
  // So do source tracks and source clips, such as a span an overlap
  // removed.
  if (patch.sourceTracks || patch.sourceSpans) {
    const effects = patch.effects ?? current.effects;
    const pruned = pruneSourceEffects(
      effects,
      patch.sourceTracks ?? current.sourceTracks,
      patch.sourceSpans ?? current.sourceSpans,
    );
    if (pruned !== effects) {
      patch = { ...patch, effects: pruned };
    }
  }
  // An Order never excludes a layer that is gone, such as one pasted after
  // the layer was deleted, since a new layer can reuse the id.
  if (patch.lanes || patch.effects) {
    const effects = patch.effects ?? current.effects;
    const pruned = pruneExcludedLayers(
      effects,
      (patch.lanes ?? current.lanes).map((lane) => lane.id),
    );
    if (pruned !== effects) {
      patch = { ...patch, effects: pruned };
    }
  }
  // Media read since an older session opened drops the Gain the open gave
  // its clips when it has no sound, in the same change, so it is no undo
  // step of its own.
  if (patch.mediaItems) {
    const effects = patch.effects ?? current.effects;
    const pruned = pruneDefaultGain(
      effects,
      {
        clips: patch.clips ?? current.clips,
        sourceSpans: patch.sourceSpans ?? current.sourceSpans,
      },
      patch.mediaItems,
    );
    if (pruned !== effects) {
      patch = { ...patch, effects: pruned };
    }
  }

  // A clip made from an old session's main audio takes its file's length
  // once analysis reports it.
  if (patch.mediaItems) {
    const sourceSpans = patch.sourceSpans ?? current.sourceSpans;
    const fitted = fitSourceSpansToMedia(sourceSpans, patch.mediaItems);
    if (fitted !== sourceSpans) {
      patch = { ...patch, sourceSpans: fitted };
    }
  }

  // A clip keeps the Retime anchor a split or trim gave it only while its
  // stack has a Retime.
  if (patch.clips || patch.sourceSpans || patch.effects) {
    const effects = patch.effects ?? current.effects;
    const clips = patch.clips ?? current.clips;
    const anchored = pruneRetimeAnchors(clips, effects, clipEffectTrackId);
    if (anchored !== clips) {
      patch = { ...patch, clips: anchored };
    }
    const sourceSpans = patch.sourceSpans ?? current.sourceSpans;
    const anchoredSpans = pruneRetimeAnchors(
      sourceSpans,
      effects,
      sourceClipEffectTrackId,
    );
    if (anchoredSpans !== sourceSpans) {
      patch = { ...patch, sourceSpans: anchoredSpans };
    }
  }

  // And effects that are gone take their mapped keys with them.
  if (patch.effects) {
    const { effects } = patch;
    const keyMappings =
      "keyMappings" in patch ? patch.keyMappings : current.keyMappings;
    const pruned = pruneKeyMappings(keyMappings, effects);
    if (pruned !== keyMappings) {
      patch = { ...patch, keyMappings: pruned };
    }
    const midiMappings =
      "midiMappings" in patch ? patch.midiMappings : current.midiMappings;
    const prunedMidi = pruneMidiMappings(midiMappings, effects);
    if (prunedMidi !== midiMappings) {
      patch = { ...patch, midiMappings: prunedMidi };
    }
  }

  let changed = false;
  const next = { ...current };

  for (const [rawKey, value] of Object.entries(patch) as Array<
    [keyof ProjectState, ProjectState[keyof ProjectState]]
  >) {
    if (Object.is(current[rawKey], value)) {
      continue;
    }

    changed = true;
    (next as ProjectState)[rawKey] = value as never;
  }

  return changed ? next : current;
}

export function pickMediaByPath(
  items: MediaItem[],
  rawPath: string | undefined,
) {
  if (!rawPath?.trim()) {
    return undefined;
  }

  const normalizedTarget = normalizeMediaPath(rawPath);
  const exactMatch = items.find(
    (item) =>
      item.sourcePath &&
      normalizeMediaPath(item.sourcePath) === normalizedTarget,
  );
  if (exactMatch) {
    return exactMatch;
  }

  const targetBase = basename(rawPath).toLowerCase();
  return items.find((item) => item.name.toLowerCase() === targetBase);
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

export function sessionToProject(
  loadedSession: ProjectSession,
  mediaItems: MediaItem[],
) {
  // Stacked clips on one layer would hide all but the top one.
  const { session, ...overlaps } = resolveSessionOverlaps(loadedSession);
  const bpm = readSessionBpm(session.timeline?.bpm);
  const fps = readSessionFps(session.timeline?.fps) ?? 30;
  const lanes = (session.mainTracks ?? LEGACY_DEFAULT_LANES).map<Lane>(
    (track) => ({
      id: track.id,
      name: track.name,
      colorIndex: track.colorIndex ?? -1,
      ...(track.fxEnabled === false ? { fxEnabled: false } : {}),
      ...(track.hidden === true ? { hidden: true } : {}),
    }),
  );
  const sourceTracks = (session.tracks ?? []).map<SourceTrack>(
    (track, index) => ({
      id: track.id,
      name: track.name,
      colorIndex: sessionSourceTrackColorIndex(track.colorIndex, index),
      recordingPaths: (track.recordings ?? []).map(
        (recording) => recording.filename,
      ),
      ...(track.fxEnabled === false ? { fxEnabled: false } : {}),
      ...(track.hidden === true ? { hidden: true } : {}),
    }),
  );
  const nameByTrack = new Map(
    sourceTracks.map((track) => [track.id, track.name]),
  );

  const sourceSpans = (session.clips ?? []).map<SourceSpan>((clip) => {
    const swatch = getSwatch(
      sourceTracks.find((track) => track.id === clip.trackId)?.colorIndex ?? 0,
    );
    const media = pickMediaByPath(mediaItems, clip.filePath);
    const trimStartSeconds = clipSourceFrame(clip) / fps;
    const time = readClipTime(
      {
        frameStart: clip.frameStart,
        frameEnd: clip.frameStart + Math.max(1, clip.frameCount),
        startBeats: clip.startBeats,
        durationBeats: clip.durationBeats,
      },
      bpm,
      fps,
    );
    const notes = readMidiNotes(clip.notes);
    const midiTimeline = notes
      ? readMidiTimeline(clip.midiTimeline)
      : undefined;
    return {
      ...(notes ? { notes } : {}),
      ...(midiTimeline ? { midiTimeline } : {}),
      id: `source-${clip.id}`,
      sourceTrackId: clip.trackId,
      label:
        nameByTrack.get(clip.trackId) ?? clip.name ?? `Track ${clip.trackId}`,
      mediaPath: clip.filePath,
      mediaId: media?.id,
      startQ: time.startQ,
      durationSeconds: time.durationSeconds,
      trimStartSeconds,
      ...readRetimeAnchor(clip, quartersToSeconds(time.startQ, bpm)),
      // `clipStart + frameOffset` is the content start in the warp markers'
      // seconds, before any capture offset. A start-trimmed span's warp
      // stays anchored where it was before the trim.
      warp: createClipWarp(
        clip.warpMarkers,
        ((clip.clipStart ?? 0) + (clip.frameOffset ?? 0)) / fps,
        readWarpAnchorSeconds(clip, trimStartSeconds),
        bpm,
      ),
      tint: swatch.color,
      accent: swatch.accent,
    };
  });

  const arrangementClips: ArrangementClip[] = [];
  // The clip the session was saved with selected, if it could be placed.
  let selectedClipId: string | undefined;

  // A selection shows its source track from its own position plus its
  // offset, whatever source clips are there. Its media fields describe the
  // first (see source-track-content.ts); one over nothing keeps its place.
  for (const selection of session.selections ?? []) {
    const { startQ: selectionStartQ, durationSeconds } = readClipTime(
      selection,
      bpm,
      fps,
    );
    const selectionDurationQ = secondsToQuarters(durationSeconds, bpm);
    const startSeconds = quartersToSeconds(selectionStartQ, bpm);
    const trackOffsetSeconds = readSelectionTrackOffset(
      selection,
      sourceSpans,
      bpm,
    );
    const sourceSpan =
      getSourceTrackPieces(
        {
          sourceTrackId: selection.trackId,
          startQ: selectionStartQ,
          durationSeconds,
        },
        trackOffsetSeconds,
        sourceSpans,
        bpm,
      )[0]?.span ??
      chooseSourceSpanForWindow(
        sourceSpans,
        selection.trackId,
        selectionStartQ + secondsToQuarters(trackOffsetSeconds, bpm),
        selectionDurationQ,
        bpm,
      );
    const spanOffsetSeconds = sourceSpan
      ? getSpanSourceOffsetSeconds(sourceSpan, bpm)
      : 0;
    const sourceOffsetSeconds = trackOffsetSeconds + spanOffsetSeconds;
    const swatch = getSwatch(
      sourceTracks.find((track) => track.id === selection.trackId)
        ?.colorIndex ?? 0,
    );

    if (selection.selected && selectedClipId === undefined) {
      selectedClipId = `selection-${selection.id}`;
    }
    arrangementClips.push({
      id: `selection-${selection.id}`,
      sourceSpanId: sourceSpan?.id ?? "",
      sourceTrackId: selection.trackId,
      laneId: selection.mainTrackId,
      label:
        nameByTrack.get(selection.trackId) ??
        sourceSpan?.label ??
        `Track ${selection.trackId}`,
      mediaPath: sourceSpan?.mediaPath ?? "",
      mediaId: sourceSpan?.mediaId,
      startQ: selectionStartQ,
      durationSeconds,
      trimStartSeconds: startSeconds + sourceOffsetSeconds,
      sourceOffsetSeconds,
      sourceSpanOffsetSeconds: spanOffsetSeconds,
      ...readRetimeAnchor(selection, startSeconds),
      sourceWindowStartSeconds: sourceSpan?.trimStartSeconds ?? 0,
      sourceWindowEndSeconds: sourceSpan
        ? sourceSpan.trimStartSeconds + sourceSpan.durationSeconds
        : 0,
      warp: sourceSpan?.warp,
      tint: sourceSpan?.tint ?? swatch.color,
      accent: sourceSpan?.accent ?? swatch.accent,
    });
  }

  const unresolvedPaths = arrangementClips
    .filter((clip) => !clip.mediaId && clip.mediaPath)
    .map((clip) => basename(clip.mediaPath));

  const layerClips = [
    ...readSessionFills(session, bpm, fps).map((clip) => ({
      clip,
      create: createFillClip,
    })),
    ...readSessionTexts(session, bpm, fps).map((clip) => ({
      clip,
      create: createTextClip,
    })),
    ...readSessionFxClips(session, bpm, fps).map((clip) => ({
      clip,
      create: createFxClip,
    })),
  ];
  for (const { clip, create } of layerClips) {
    const lane = lanes.find((candidate) => candidate.id === clip.laneId);
    if (!lane) {
      continue;
    }

    if (clip.selected && selectedClipId === undefined) {
      selectedClipId = clip.id;
    }
    arrangementClips.push(
      create({
        id: clip.id,
        laneId: clip.laneId,
        startQ: clip.startQ,
        durationQ: clip.durationQ,
        bpm,
        tint: FILL_CLIP_TINT,
        accent:
          lane.colorIndex >= 0
            ? getSwatch(lane.colorIndex).accent
            : FILL_CLIP_ACCENT,
      }),
    );
  }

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
  const effects = clampSessionEffectParameters(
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
    canvasWidth:
      readSessionCanvasDimension(session.timeline?.canvasWidth) ?? 1080,
    canvasHeight:
      readSessionCanvasDimension(session.timeline?.canvasHeight) ?? 1920,
    ...(session.timeline?.encoding !== undefined
      ? { encoding: readSessionEncoding(session.timeline.encoding) }
      : {}),
    lanes,
    sourceTracks: audio.sourceTracks,
    sourceSpans: audio.sourceSpans,
    arrangementClips,
    selectedClipId,
    effects: audio.effects,
    displaySeconds: session.timeline?.displaySeconds ?? false,
    snapToBeat: session.timeline?.snapToBeat ?? true,
    signatureId: signatureById(session.timeline?.timeSignature ?? "").id,
    zoom: clamp(session.timeline?.zoom ?? 1, ZOOM_MIN, ZOOM_MAX),
    projectDurationFrames: session.timeline?.projectDuration,
    playPositionFrames: session.playPosition ?? 0,
    playStartPositionFrames: session.playStartPosition ?? 0,
    sourceTracksLocked: session.sourceTracksLocked === true,
    keyMappings: readKeyMappings(session.keyMappings, audio.effects),
    midiMappings: readMidiMappings(session.midiMappings, audio.effects),
    unresolvedPaths,
    overlapNote: formatOverlapNote(overlaps),
  };
}

// Whether importing `item` into a project without a session builds clips of
// it. Images and LUTs stay in the Media drawer, for dropping onto source
// tracks or for effects to use.
export function makesStandaloneClip(item: MediaItem) {
  return !isEffectMedia(item) && !isImageMedia(item);
}

export function buildStandaloneProject(allMediaItems: MediaItem[]) {
  const mediaItems = allMediaItems.filter(makesStandaloneClip);
  const lanes = LEGACY_DEFAULT_LANES;
  const canvasWidth = mediaItems.find((item) => item.width)?.width ?? 1080;
  const canvasHeight = mediaItems.find((item) => item.height)?.height ?? 1920;
  const fps = mediaFrameRate(mediaItems);
  const sourceTracks = mediaItems.map<SourceTrack>((item, index) => ({
    id: `import-track-${index}`,
    name: item.name.replace(/\.[^/.]+$/, ""),
    colorIndex: sourceTrackColorIndex(index),
    recordingPaths: [item.name],
  }));
  const sourceSpans = mediaItems.map<SourceSpan>((item, index) => {
    const swatch = getSwatch(sourceTrackColorIndex(index));
    return {
      id: `source-span-${item.id}`,
      sourceTrackId: sourceTracks[index]?.id ?? `import-track-${index}`,
      label: item.name.replace(/\.[^/.]+$/, ""),
      mediaPath: item.name,
      mediaId: item.id,
      startQ: 0,
      durationSeconds: Math.max(1, item.durationSeconds),
      trimStartSeconds: 0,
      tint: swatch.color,
      accent: swatch.accent,
    };
  });
  const arrangementClips = mediaItems.map<ArrangementClip>((item, index) => {
    const sourceSpan = sourceSpans[index];
    return {
      id: `import-clip-${item.id}`,
      sourceSpanId: sourceSpan?.id ?? `source-span-${item.id}`,
      sourceTrackId:
        sourceSpan?.sourceTrackId ??
        sourceTracks[index]?.id ??
        `import-track-${index}`,
      laneId: lanes[index % lanes.length]?.id ?? lanes[0].id,
      label: item.name.replace(/\.[^/.]+$/, ""),
      mediaPath: item.name,
      mediaId: item.id,
      startQ: index * 4,
      durationSeconds: Math.max(1, item.durationSeconds),
      trimStartSeconds: index * quartersToSeconds(4, 120),
      sourceOffsetSeconds: 0,
      sourceWindowStartSeconds: 0,
      sourceWindowEndSeconds: Math.max(0, item.durationSeconds),
      tint: sourceSpan?.tint ?? getSwatch(index).color,
      accent: sourceSpan?.accent ?? getSwatch(index).accent,
    };
  });
  return {
    lanes,
    sourceTracks,
    sourceSpans,
    arrangementClips,
    canvasWidth,
    canvasHeight,
    fps,
  };
}

/**
 * The frame rate of the first video among `mediaItems`, snapped to a standard
 * rate, for a session created from them. Undefined when none has one.
 */
export function mediaFrameRate(mediaItems: readonly MediaItem[]) {
  const fps = mediaItems.find(
    (item) => item.hasVideo && item.fps && Number.isFinite(item.fps),
  )?.fps;
  return fps && fps > 0 ? snapFrameRate(fps) : undefined;
}
