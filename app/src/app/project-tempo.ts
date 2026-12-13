import { withWindowTiming } from "../range-edit.ts";
import { patchProjectState } from "./session-project.ts";
import { secondsToQuarters } from "./timeline-math.ts";
import type { ProjectState } from "./types.ts";

/**
 * `current` at `bpm`, as the Tempo pill and `update_session` set it. A clip
 * is placed in bars and beats, so it keeps its length in beats as well as
 * its start: back-to-back clips on a layer stay back to back, and a cut on
 * the bar grid stays on it, rather than overlapping or leaving gaps once
 * their lengths in seconds no longer match the beats (#1870).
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
  return patchProjectState(current, { bpm, clips });
}
