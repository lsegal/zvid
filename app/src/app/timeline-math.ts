import { isGeneratedClip } from "../clip-media-state.ts";
import type { MediaItem } from "../media.ts";
import {
  resolveClipOverlaps,
  slideClipWindow,
  withWindowTiming,
} from "../range-edit.ts";
import type {
  ArrangementClip,
  SourceSpan,
  TimelineSelection,
} from "./types.ts";

export function quartersToSeconds(quarters: number, bpm: number) {
  return (quarters * 60) / bpm;
}

export function secondsToQuarters(seconds: number, bpm: number) {
  return (seconds * bpm) / 60;
}

export function snapQuarterValue(
  valueQ: number,
  snapUnit: number,
  enabled: boolean,
) {
  if (!enabled) {
    return valueQ;
  }

  return Math.round(valueQ / snapUnit) * snapUnit;
}

// The track content columns' left border (`border-left` on
// `.track-row__content` and friends in App.css). Clips, selections and the
// ruler are positioned inside it.
const TIMELINE_CONTENT_BORDER_PX = 1;

/**
 * The `pointerX` that `pointerToTimelineQ` and `getDropStartQ` take for a
 * pointer at `clientX`: measured inside the timeline scroller's border and
 * the content columns' left border, so 0 quarters lies where clips start
 * rather than a couple of pixels left of it.
 */
export function getTimelinePointerX(
  timelineScroll: Pick<Element, "getBoundingClientRect" | "clientLeft">,
  clientX: number,
) {
  return (
    clientX -
    timelineScroll.getBoundingClientRect().left -
    timelineScroll.clientLeft -
    TIMELINE_CONTENT_BORDER_PX
  );
}

/**
 * The part of the timeline, in pixels from its start, that shows in a
 * scroller `clientWidth` wide scrolled to `scrollLeft`, whose label column
 * is `labelWidth` wide.
 */
export function getVisibleTimelineRange({
  scrollLeft,
  clientWidth,
  labelWidth,
}: {
  scrollLeft: number;
  clientWidth: number;
  labelWidth: number;
}) {
  const startPx = Math.max(0, scrollLeft);
  const widthPx = Math.max(0, clientWidth - labelWidth);
  return { startPx, widthPx, endPx: startPx + widthPx };
}

/**
 * The timeline position, in quarters, under a pointer `pointerX` pixels from
 * the timeline's origin as `getTimelinePointerX` measures it, whose sticky
 * label column is `labelWidth` wide. Unclamped: it is negative left of the
 * timeline's start.
 */
export function pointerToTimelineQ(
  pointerX: number,
  scrollLeft: number,
  labelWidth: number,
  quarterPx: number,
) {
  return (scrollLeft - labelWidth + pointerX) / quarterPx;
}

/**
 * Where media dropped at `pointerX` starts: the position under the pointer,
 * snapped like a clip move and never before 0. Over the label column it is 0.
 */
export function getDropStartQ(
  pointerX: number,
  scrollLeft: number,
  labelWidth: number,
  quarterPx: number,
  snapUnit: number,
  snap: boolean,
) {
  if (pointerX < labelWidth) {
    return 0;
  }

  return Math.max(
    0,
    snapQuarterValue(
      pointerToTimelineQ(pointerX, scrollLeft, labelWidth, quarterPx),
      snapUnit,
      snap,
    ),
  );
}

export function getClipDurationQ(
  clip: Pick<ArrangementClip | SourceSpan, "durationSeconds">,
  bpm: number,
) {
  return secondsToQuarters(clip.durationSeconds, bpm);
}

export function getClipEndQ(
  clip: Pick<ArrangementClip | SourceSpan, "startQ" | "durationSeconds">,
  bpm: number,
) {
  return clip.startQ + getClipDurationQ(clip, bpm);
}

/**
 * `clips` while `activeClipId` is dragged, trimming those it covers: moved to
 * `startQ` on `laneId`, or, without `laneId`, trimmed on its own layer to
 * `durationQ` quarters from `startQ`.
 */
export function resolveClipOverlapPreview(
  clips: ArrangementClip[],
  activeClipId: string,
  startQ: number,
  durationQ: number,
  bpm: number,
  laneId?: string,
) {
  const targetClip = clips.find((clip) => clip.id === activeClipId);
  if (!targetClip) {
    return clips;
  }

  const activeClip =
    laneId === undefined
      ? withWindowTiming(targetClip, startQ, durationQ, bpm)
      : slideClipWindow(targetClip, startQ, bpm, laneId);
  return resolveClipOverlaps(clips, activeClip, bpm);
}

export function findClosestTimelineLaneId(
  timelineScroll: HTMLElement,
  clientY: number,
  fallbackLaneId: string,
) {
  const laneElements = Array.from(
    timelineScroll.querySelectorAll<HTMLElement>("[data-timeline-lane-id]"),
  );

  if (!laneElements.length) {
    return fallbackLaneId;
  }

  for (const laneElement of laneElements) {
    const laneId = laneElement.dataset.timelineLaneId;
    if (!laneId) {
      continue;
    }

    const bounds = laneElement.getBoundingClientRect();
    if (clientY >= bounds.top && clientY <= bounds.bottom) {
      return laneId;
    }
  }

  let closestLaneId = fallbackLaneId;
  let closestDistance = Number.POSITIVE_INFINITY;

  for (const laneElement of laneElements) {
    const laneId = laneElement.dataset.timelineLaneId;
    if (!laneId) {
      continue;
    }

    const bounds = laneElement.getBoundingClientRect();
    const distance = Math.abs(clientY - (bounds.top + bounds.bottom) / 2);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestLaneId = laneId;
    }
  }

  return closestLaneId;
}

/**
 * The source track whose row holds `clientY`, or, between rows, the closest
 * one. Above the first row or below the last, `fallbackTrackId`: a source
 * clip dropped outside the source tracks stays on its own track.
 */
export function findSourceTrackIdAt(
  rows: readonly { id: string; top: number; bottom: number }[],
  clientY: number,
  fallbackTrackId: string,
) {
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last || clientY < first.top || clientY > last.bottom) {
    return fallbackTrackId;
  }

  let closestTrackId = fallbackTrackId;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    if (clientY >= row.top && clientY <= row.bottom) {
      return row.id;
    }
    const distance = Math.min(
      Math.abs(clientY - row.top),
      Math.abs(clientY - row.bottom),
    );
    if (distance < closestDistance) {
      closestDistance = distance;
      closestTrackId = row.id;
    }
  }
  return closestTrackId;
}

export function getSelectionEndQ(selection: TimelineSelection) {
  return selection.startQ + selection.durationQ;
}

// The session length set in Session Settings or by an import, in quarters,
// or undefined when the session ends where its content does.
export function getSessionLengthQ(
  projectDurationFrames: number | undefined,
  fps: number,
  bpm: number,
) {
  return projectDurationFrames && projectDurationFrames > 0 && fps > 0
    ? secondsToQuarters(projectDurationFrames / fps, bpm)
    : undefined;
}

// The session runs to its set length when it has one. Otherwise it runs to
// the end of its last layer clip or source clip, MIDI clips included, which
// is also where its audio, made only of clips, ends: a MIDI clip's synth is
// rendered only as long as the clip, so its release tails end with it (see
// audio-mix/synth.ts).
export function getTimelineContentEndQ(
  clips: ArrangementClip[],
  sourceSpans: SourceSpan[],
  bpm: number,
  barLength: number,
  lengthQ?: number,
) {
  if (lengthQ !== undefined && lengthQ > 0) {
    return lengthQ;
  }
  const clipTimelineEndQ = clips.reduce(
    (maximum, clip) => Math.max(maximum, getClipEndQ(clip, bpm)),
    0,
  );
  const sourceTimelineEndQ = sourceSpans.reduce(
    (maximum, span) => Math.max(maximum, getClipEndQ(span, bpm)),
    0,
  );

  return Math.max(barLength, clipTimelineEndQ, sourceTimelineEndQ);
}

export function getSourceTrackEndQ(
  sourceSpans: SourceSpan[],
  sourceTrackId: string,
  bpm: number,
) {
  return sourceSpans.reduce((maximum, span) => {
    if (span.sourceTrackId !== sourceTrackId) {
      return maximum;
    }

    return Math.max(maximum, getClipEndQ(span, bpm));
  }, 0);
}

export function isClipAtPlayhead(
  clip: ArrangementClip,
  playheadQ: number,
  bpm: number,
) {
  const epsilon = 0.0001;
  const clipEndQ = clip.startQ + secondsToQuarters(clip.durationSeconds, bpm);
  return playheadQ >= clip.startQ - epsilon && playheadQ < clipEndQ - epsilon;
}

export function findClipAtPlayhead(
  clips: ArrangementClip[],
  playheadQ: number,
  bpm: number,
  lanePriority: Map<string, number>,
) {
  let match: ArrangementClip | undefined;
  let matchLaneRank = -1;
  let matchStartQ = -1;

  for (const clip of clips) {
    if (!isClipAtPlayhead(clip, playheadQ, bpm)) {
      continue;
    }

    const laneRank = lanePriority.get(clip.laneId) ?? -1;
    if (
      laneRank > matchLaneRank ||
      (laneRank === matchLaneRank && clip.startQ > matchStartQ)
    ) {
      match = clip;
      matchLaneRank = laneRank;
      matchStartQ = clip.startQ;
    }
  }

  return match;
}

// Generated clips, clips of present media and MIDI clips with notes, which
// play through their Synth, are playable.
export function getPlaybackStopQ(
  clips: ArrangementClip[],
  mediaItems: MediaItem[],
  startQ: number,
  bpm: number,
  sourceSpans: SourceSpan[] = [],
) {
  const playableMediaIds = new Set(mediaItems.map((item) => item.id));
  const midiSpanIds = new Set(
    sourceSpans.filter((span) => span.notes?.length).map((span) => span.id),
  );

  return clips.reduce((maximum, clip) => {
    if (
      !isGeneratedClip(clip) &&
      !midiSpanIds.has(clip.sourceSpanId) &&
      (!clip.mediaId || !playableMediaIds.has(clip.mediaId))
    ) {
      return maximum;
    }

    const clipEndQ = getClipEndQ(clip, bpm);
    if (clipEndQ <= startQ) {
      return maximum;
    }

    return Math.max(maximum, clipEndQ);
  }, startQ);
}

// Where Play from `fromQ` runs: from there to the end of the last playable
// clip after it, or, with nothing playable after it, from the start. None when
// nothing on the timeline is playable.
export function getPlaybackRange(
  clips: ArrangementClip[],
  mediaItems: MediaItem[],
  fromQ: number,
  bpm: number,
  sourceSpans: SourceSpan[] = [],
): { startQ: number; stopQ: number } | undefined {
  const epsilon = 0.0001;
  for (const startQ of fromQ > 0 ? [fromQ, 0] : [fromQ]) {
    const stopQ = getPlaybackStopQ(clips, mediaItems, startQ, bpm, sourceSpans);
    if (stopQ > startQ + epsilon) {
      return { startQ, stopQ };
    }
  }
  return undefined;
}

export function chooseSourceSpanForWindow(
  spans: SourceSpan[],
  sourceTrackId: string,
  startQ: number,
  durationQ: number,
  bpm: number,
) {
  const endQ = startQ + durationQ;
  const sourceTrackSpans = spans.filter(
    (span) => span.sourceTrackId === sourceTrackId,
  );
  return (
    sourceTrackSpans.find((span) => {
      const spanEndQ = span.startQ + getClipDurationQ(span, bpm);
      return startQ >= span.startQ && startQ < spanEndQ;
    }) ??
    sourceTrackSpans.sort((left, right) => {
      const leftEnd = left.startQ + getClipDurationQ(left, bpm);
      const rightEnd = right.startQ + getClipDurationQ(right, bpm);
      const leftOverlap =
        Math.min(endQ, leftEnd) - Math.max(startQ, left.startQ);
      const rightOverlap =
        Math.min(endQ, rightEnd) - Math.max(startQ, right.startQ);
      return rightOverlap - leftOverlap;
    })[0]
  );
}
