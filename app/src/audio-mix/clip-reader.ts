// Reads a clip's media the way its video would play: where its media plays
// at each timeline second, through its warp, loop and source stages, and a
// reader that fills a render's blocks from the decoded samples.
import { loopMediaTime, warpSourceTime } from "../clip-warp.ts";
import type { DecodedAudio } from "./mix.ts";
import type { AudioProcessorRegistry } from "./processor.ts";
import { AUDIO_PROCESSORS } from "./processors.ts";
import type { AudioMixClip } from "./resolve.ts";

export type ClipMediaTime = {
  // Where the clip's media plays, in source seconds.
  mediaTime: number;
  // Source seconds per timeline second: 1 unless warped.
  playbackRate: number;
};

// Where `clip`'s media plays at timeline second `seconds`, the way its video
// would, or undefined when the clip is silent there: outside the clip or
// its source window, or before the media's start. Past the media's end it
// loops the media.
export function clipMediaTimeAt(
  clip: AudioMixClip,
  seconds: number,
  bpm: number,
): ClipMediaTime | undefined {
  // The preview asks every frame, so this makes one object, not three.
  const media = clipUnloopedMediaTimeAt(clip, seconds, bpm);
  if (media) {
    media.mediaTime = loopMediaTime(
      media.mediaTime,
      clip.mediaDurationSeconds ?? 0,
    );
  }
  return media;
}

// clipMediaTimeAt before the media loops: past the media's end it keeps
// counting on.
function clipUnloopedMediaTimeAt(
  clip: AudioMixClip,
  seconds: number,
  bpm: number,
): ClipMediaTime | undefined {
  const epsilon = 1e-6;
  if (
    seconds < clip.startSeconds - epsilon ||
    seconds >= clip.startSeconds + clip.durationSeconds - epsilon
  ) {
    return undefined;
  }
  const linear = seconds + clip.sourceOffsetSeconds;
  if (
    linear < clip.sourceWindowStartSeconds - epsilon ||
    linear >= clip.sourceWindowEndSeconds - epsilon
  ) {
    return undefined;
  }
  if (!clip.warp) {
    return linear >= 0 ? { mediaTime: linear, playbackRate: 1 } : undefined;
  }
  const { seconds: mediaTime, rate: playbackRate } = warpSourceTime(
    clip.warp,
    linear,
    bpm,
  );
  return mediaTime >= 0 ? { mediaTime, playbackRate } : undefined;
}

// The timeline second whose media `clip` plays at each timeline second,
// through its enabled source stages (see AudioSourceStage), or undefined
// when it has none and plays its own. Each stage reads the sound of the
// stages before it, so the last stage maps the timeline second first:
// Reverse then Re-Pitch plays the reversed sound re-pitched from the clip's
// start.
export function clipReadSeconds(
  clip: Pick<AudioMixClip, "startSeconds" | "durationSeconds" | "stages">,
  registry: AudioProcessorRegistry = AUDIO_PROCESSORS,
): ((seconds: number) => number) | undefined {
  const stages = clip.stages.flatMap((stage) => {
    const source = registry.get(stage.effectName)?.source;
    return stage.enabled && source ? [{ stage, source }] : [];
  });
  if (!stages.length) {
    return undefined;
  }
  const span = {
    startSeconds: clip.startSeconds,
    endSeconds: clip.startSeconds + clip.durationSeconds,
  };
  return (seconds) =>
    stages.reduceRight(
      (read, { stage, source }) => source.readSeconds(read, span, stage),
      seconds,
    );
}

// Clips look their source time up once per this many samples and
// interpolate in between. Source time is linear in timeline time, or for a
// warped clip linear between its markers, so this only blurs the corner at
// a warp marker by a sample or two. Both are taken before the media loops,
// so a step in which it loops back to its start does not sweep back through
// it.
const STEP_SAMPLES = 64;

function sampleAt(data: Float32Array, position: number) {
  const index = Math.floor(position);
  if (index < 0 || index >= data.length) {
    return 0;
  }
  const next = index + 1 < data.length ? data[index + 1] : 0;
  return data[index] + (next - data[index]) * (position - index);
}

// Reads a clip's media into the blocks of a render whose frame 0 is at
// timeline second `originSeconds`, the way its video would play, through
// its source stages.
export class ClipReader {
  // The frames it plays over, the end excluded.
  readonly firstFrame: number;
  readonly endFrame: number;
  // The source time at the start of each step and the next, interpolated in
  // between. Steps that cross the clip's silent edges look up every sample.
  private stepStart = -1;
  private stepLength = 0;
  private stepFrom: number | undefined;
  private stepTo: number | undefined;
  private readonly readSeconds: ((seconds: number) => number) | undefined;
  private readonly clip: AudioMixClip;
  private readonly media: DecodedAudio;
  private readonly bpm: number;
  private readonly sampleRate: number;
  private readonly originSeconds: number;

  constructor(
    clip: AudioMixClip,
    media: DecodedAudio,
    bpm: number,
    sampleRate: number,
    originSeconds: number,
    registry: AudioProcessorRegistry = AUDIO_PROCESSORS,
  ) {
    this.clip = clip;
    this.media = media;
    this.bpm = bpm;
    this.sampleRate = sampleRate;
    this.originSeconds = originSeconds;
    this.firstFrame = Math.max(
      0,
      Math.floor((clip.startSeconds - originSeconds) * sampleRate),
    );
    this.endFrame = Math.ceil(
      (clip.startSeconds + clip.durationSeconds - originSeconds) * sampleRate,
    );
    this.readSeconds = clipReadSeconds(clip, registry);
  }

  private sourceTime(frame: number) {
    const seconds = this.originSeconds + frame / this.sampleRate;
    return clipUnloopedMediaTimeAt(
      this.clip,
      this.readSeconds ? this.readSeconds(seconds) : seconds,
      this.bpm,
    )?.mediaTime;
  }

  // Writes frames `block` to `block + frames` into `target`, silent outside
  // the clip.
  read(target: Float32Array[], block: number, frames: number) {
    for (const channel of target) {
      channel.fill(0, 0, frames);
    }
    const media = this.media;
    if (!media.channels.length) {
      return;
    }
    const from = Math.max(block, this.firstFrame);
    const to = Math.min(block + frames, this.endFrame);
    for (let index = from; index < to; index++) {
      if (this.stepStart < 0 || index - this.stepStart >= STEP_SAMPLES) {
        this.stepStart = index;
        this.stepLength =
          Math.min(this.endFrame - 1, index + STEP_SAMPLES) - index;
        this.stepFrom = this.sourceTime(index);
        this.stepTo = this.sourceTime(index + this.stepLength);
      }
      const stepFrom = this.stepFrom;
      const stepTo = this.stepTo;
      const stepLength = this.stepLength;
      const stepStart = this.stepStart;
      const mediaTime =
        stepFrom === undefined || stepTo === undefined || stepLength === 0
          ? this.sourceTime(index)
          : stepFrom + ((stepTo - stepFrom) * (index - stepStart)) / stepLength;
      if (mediaTime === undefined) {
        continue;
      }
      const position =
        loopMediaTime(mediaTime, this.clip.mediaDurationSeconds ?? 0) *
        media.sampleRate;
      for (let channel = 0; channel < target.length; channel++) {
        const data = media.channels[channel % media.channels.length];
        target[channel][index - block] = sampleAt(data, position);
      }
    }
  }
}
