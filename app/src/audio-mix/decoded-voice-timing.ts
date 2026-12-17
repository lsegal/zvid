// When the preview's decoded voices play (see preview-buffer-voice.ts):
// where a clip is at the playhead, how it plays on into a loop's next pass,
// and the audio clock time each timeline time plays at.
import type { PlaybackLoop } from "./voice-window.ts";

// How long before its clip starts steady playback hands a voice its clip,
// so the voice starts it on the audio clock just as the clip starts. A
// voice started by the first sync after its clip starts, and stopped by the
// first after it ends, leaves a gap between back-to-back clips as long as
// that sync was late: up to a frame, 33 ms where WebKit runs at 30 fps, and
// more on a busy main thread (#1115).
const SCHEDULE_AHEAD_SECONDS = 0.5;

// Where a clip from `start` to `end` on the timeline is at timeline time
// `at`, as DecodedClipVoice.sync takes it, or undefined where it is silent.
// In steady playback it is negative shortly before the clip starts, and
// past the clip's end its buffer, which ends there, runs out on its own.
export function decodedClipSeconds(
  at: number,
  start: number,
  end: number,
  playing: boolean,
  steady: boolean,
) {
  if (!playing) {
    return undefined;
  }
  if (steady) {
    return at >= start - SCHEDULE_AHEAD_SECONDS ? at - start : undefined;
  }
  return at >= start && at < end ? at - start : undefined;
}

// How a decoded voice plays on into a loop's next pass (see
// DecodedClipVoice.sync): its out marker, `atSeconds` on the timeline, plays
// `untilSeconds` from now, and from there the clip plays from `clipSeconds`
// into it, or when that is negative, from its start that much later; when
// undefined, it is silent there.
export type DecodedLoopWrap = {
  atSeconds: number;
  untilSeconds: number;
  clipSeconds: number | undefined;
};

// How a clip from `start` to `end` on the timeline plays on into `loop`'s
// next pass once `at` reaches the out marker, as DecodedClipVoice.sync takes
// it: only within SCHEDULE_AHEAD_SECONDS of the out marker, so the next
// pass starts on the audio clock just as the wrap does, rather than once the
// playhead has wrapped and the voice has drifted off for a few syncs.
export function decodedLoopWrap(
  at: number,
  start: number,
  end: number,
  loop: PlaybackLoop | null | undefined,
): DecodedLoopWrap | undefined {
  const untilSeconds = loop ? loop.endSeconds - at : 0;
  if (!loop || untilSeconds <= 0 || untilSeconds > SCHEDULE_AHEAD_SECONDS) {
    return undefined;
  }
  const clipSeconds = loop.startSeconds - start;
  const plays =
    start < loop.endSeconds &&
    end > loop.startSeconds &&
    clipSeconds >= -SCHEDULE_AHEAD_SECONDS;
  return {
    atSeconds: loop.endSeconds,
    untilSeconds,
    clipSeconds: plays ? clipSeconds : undefined,
  };
}

// The audio clock time each timeline time plays at in steady playback,
// which a mixer's decoded voices share, so back-to-back clips meet sample
// for sample rather than each where the playhead read as it started.
export class DecodedVoiceClock {
  private anchor: { contextTime: number; timelineSeconds: number } | null =
    null;

  // The audio clock time `timelineSeconds` plays at, given the playhead
  // puts it at `contextTime`: as the clock has it, if within `tolerance`,
  // else at `contextTime`, where the clock then puts it.
  contextTimeOf(
    timelineSeconds: number,
    contextTime: number,
    tolerance: number,
  ) {
    if (this.anchor) {
      const at =
        this.anchor.contextTime +
        (timelineSeconds - this.anchor.timelineSeconds);
      if (Math.abs(at - contextTime) <= tolerance) {
        return at;
      }
    }
    this.anchor = { contextTime, timelineSeconds };
    return contextTime;
  }

  // Forgets where the timeline plays unless playback is `steady`: a stop or
  // a scrub moves it.
  holdWhile(steady: boolean) {
    if (!steady) {
      this.anchor = null;
    }
  }
}
