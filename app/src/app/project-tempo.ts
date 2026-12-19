import { withWindowTiming } from "../range-edit.ts";
import { patchProjectState } from "./session-project.ts";
import { secondsToQuarters } from "./timeline-math.ts";
import type { ProjectState, SourceSpan } from "./types.ts";

/**
 * MIDI source clip `span` at `bpm` after `previousBpm`. Its notes and
 * timeline are in beats, so its trim and length, kept in seconds, scale with
 * the tempo to stay on the same beats (#2053). A media clip's length is its
 * media's, so it keeps its seconds.
 */
function retimeMidiSpan(
  span: SourceSpan,
  previousBpm: number,
  bpm: number,
): SourceSpan {
  if (!span.notes) {
    return span;
  }
  const scale = previousBpm / bpm;
  return {
    ...span,
    durationSeconds: span.durationSeconds * scale,
    trimStartSeconds: span.trimStartSeconds * scale,
  };
}

/**
 * `current` at `bpm`, as the Tempo pill and `update_session` set it. A clip
 * is placed in bars and beats, so it keeps its length in beats as well as
 * its start: back-to-back clips on a layer stay back to back, and a cut on
 * the bar grid stays on it, rather than overlapping or leaving gaps once
 * their lengths in seconds no longer match the beats (#1870). A MIDI source
 * clip keeps its length in beats too, as its notes are in beats; media
 * source clips keep their media's length in seconds.
 */
export function changeProjectTempo(
  current: ProjectState,
  bpm: number,
): ProjectState {
  if (!(bpm > 0 && current.bpm > 0) || bpm === current.bpm) {
    return patchProjectState(current, { bpm });
  }
  const clips = current.clips.map((clip) =>
    withWindowTiming(
      clip,
      clip.startQ,
      secondsToQuarters(clip.durationSeconds, current.bpm),
      bpm,
    ),
  );
  const sourceSpans = current.sourceSpans.some((span) => span.notes)
    ? current.sourceSpans.map((span) =>
        retimeMidiSpan(span, current.bpm, bpm),
      )
    : current.sourceSpans;
  return patchProjectState(current, { bpm, clips, sourceSpans });
}
