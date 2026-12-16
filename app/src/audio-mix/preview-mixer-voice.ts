// Keeps one clip's voice in the preview mix (see preview-mixer.ts) with the
// playhead: its decoded buffer, or its media element, which waits at the
// clip's first sound before the clip starts, and seeks, plays and pauses
// with the playhead once it has.
import { releaseMediaElement } from "../media-element.ts";
import { clipMediaTimeAt } from "./mix.ts";
import {
  DecodedClipVoice,
  type DecodedVoiceClock,
  decodedClipSeconds,
  decodedLoopWrap,
  needsDecodedVoice,
  prefersDecodedVoice,
} from "./preview-buffer-voice.ts";
import type { MixVoice } from "./preview-mixer-chains.ts";
import {
  createPlayer,
  type MixVideoClips,
  type Player,
  setPlayerRate,
  takeReadyPlayer,
} from "./preview-player.ts";
import type { AudioProcessorRegistry } from "./processor.ts";
import type { AudioMixClip } from "./resolve.ts";
import type { PlaybackLoop } from "./voice-window.ts";

// Where playback is for this sync, as every voice follows it.
export type VoiceFrame = {
  // The playhead.
  now: number;
  // Where the mix's media plays, ahead of the playhead by its chains'
  // latency.
  leadAt: number;
  // That latency, in seconds.
  ahead: number;
  shouldPlay: boolean;
  // Plain playback, as opposed to a scrub, which lets seeks land and leads
  // them.
  steady: boolean;
  loop: PlaybackLoop | undefined;
  driftTolerance: number;
  bpm: number;
};

// What a voice reads and does through the mixer.
export type VoiceHost = {
  voices: ReadonlyMap<string, MixVoice>;
  // Whether clip `clipId` plays its media at timeline second `at`.
  plays: (clipId: string, at: number) => boolean;
  seek: (
    player: Player,
    mediaTime: number,
    tolerance: number,
    steady: boolean,
    mediaDurationSeconds: number,
  ) => void;
};

function playDecoded(
  decoded: DecodedClipVoice,
  clip: AudioMixClip,
  at: number,
  frame: VoiceFrame,
) {
  const start = clip.startSeconds;
  const end = clip.startSeconds + clip.durationSeconds;
  decoded.retune(clip, frame.bpm);
  decoded.sync(
    decodedClipSeconds(at, start, end, frame.shouldPlay, frame.steady),
    frame.driftTolerance,
    frame.steady,
    start,
    decodedLoopWrap(at, start, end, frame.loop),
  );
}

// Pauses `player` outside its clip, waiting at the clip's first sound,
// ready for it to start.
function parkElement(
  player: Player,
  clip: AudioMixClip,
  at: number,
  frame: VoiceFrame,
  host: VoiceHost,
) {
  const { element } = player;
  if (!element.paused) {
    element.pause();
  }
  const start = clip.startSeconds;
  const first = clipMediaTimeAt(clip, Math.max(at, start), frame.bpm);
  if (first && at < start) {
    host.seek(player, first.mediaTime, frame.driftTolerance, false, 0);
  }
}

// How far `player` may drift before it seeks. A video element stopped on
// the playhead first moves to the chain latency's lead, which is inside the
// drift tolerance.
function elementTolerance(player: Player, video: boolean, frame: VoiceFrame) {
  if (!frame.shouldPlay) {
    return 0;
  }
  const leadsFromStop = video && player.element.paused && frame.ahead > 0;
  return leadsFromStop
    ? Math.min(frame.driftTolerance, frame.ahead / 2)
    : frame.driftTolerance;
}

function playElement(
  player: Player,
  clip: AudioMixClip,
  media: { mediaTime: number; playbackRate: number },
  video: boolean,
  frame: VoiceFrame,
  host: VoiceHost,
) {
  const { element } = player;
  setPlayerRate(player, media.playbackRate);
  host.seek(
    player,
    media.mediaTime,
    elementTolerance(player, video, frame),
    frame.steady,
    clip.mediaDurationSeconds ?? 0,
  );
  if (!frame.shouldPlay) {
    if (!element.paused) {
      element.pause();
    }
  } else if (element.paused) {
    element.play().catch(() => {});
  }
}

// Plays `voice` for `clip` at `frame`.
export function playVoice(
  voice: MixVoice,
  clip: AudioMixClip,
  frame: VoiceFrame,
  host: VoiceHost,
) {
  // A video clip's picture, drawn from its element, leads by as much;
  // stopped, it shows the playhead's own frame.
  const video = Boolean(voice.player?.video);
  const at = frame.shouldPlay || !video ? frame.leadAt : frame.now;
  if (voice.decoded) {
    playDecoded(voice.decoded, clip, at, frame);
    return;
  }
  const media = clipMediaTimeAt(clip, at, frame.bpm);
  if (!media) {
    parkElement(voice.player as Player, clip, at, frame, host);
    return;
  }
  takeReadyPlayer(
    host.voices,
    voice,
    media.mediaTime,
    frame.driftTolerance,
    (clipId) => host.plays(clipId, at),
  );
  playElement(voice.player as Player, clip, media, video, frame, host);
}

// How the mix plays a clip's media now: from which URL, whether through a
// <video>, and whether from a decoded buffer.
export type VoiceMedia = {
  url: string | undefined;
  video: boolean;
  decoded: boolean;
};

// Whether `voice` no longer plays its clip, now played as `media`, as it
// should: its media, the kind of element or its decoding have changed.
export function voiceOutdated(voice: MixVoice, media: VoiceMedia) {
  if (media.url !== voice.url) {
    return true;
  }
  if (voice.player && media.video !== voice.player.video) {
    return true;
  }
  return media.decoded !== Boolean(voice.decoded);
}

// Whether `clip` plays from a decoded buffer: one its source stages read
// other than forwards always does, and where decoded audio is preferred
// (`preferDecoded`), audio-only and WebM video clips do too.
export function playsDecoded(
  clip: AudioMixClip,
  registry: AudioProcessorRegistry,
  preferDecoded: boolean,
  videoClips: MixVideoClips,
) {
  if (needsDecodedVoice(clip, registry)) {
    return true;
  }
  if (!preferDecoded) {
    return false;
  }
  const decodable = !videoClips.isVideo(clip) || videoClips.isWebM(clip);
  return decodable && prefersDecodedVoice(clip);
}

// What a new voice's source is made with.
export type VoiceSourceOptions = {
  context: AudioContext;
  bpm: number;
  preferDecoded: boolean;
  decodedClock: DecodedVoiceClock;
  onSeekLanded: (seconds: number) => void;
};

// Gives `voice` what plays `clip`'s media, played as `media`, into its
// gain: a decoded buffer or a media element.
export function attachVoiceSource(
  voice: MixVoice,
  clip: AudioMixClip,
  media: VoiceMedia,
  options: VoiceSourceOptions,
) {
  if (media.decoded) {
    voice.decoded = new DecodedClipVoice(
      options.context,
      clip,
      voice.url,
      options.bpm,
      voice.gain,
      options.preferDecoded,
      options.decodedClock,
    );
    return;
  }
  voice.player = createPlayer(
    options.context,
    voice.url,
    media.video,
    options.onSeekLanded,
  );
  voice.player.source.connect(voice.gain);
}

// Stops `voice`, as when playback stops.
export function pauseVoice(voice: MixVoice) {
  if (voice.player && !voice.player.element.paused) {
    voice.player.element.pause();
  }
  voice.decoded?.stop();
}

// Lets go of `voice`'s element or buffer and disconnects it.
export function releaseVoice(voice: MixVoice) {
  if (voice.player) {
    releaseMediaElement(voice.player.element);
    voice.player.source.disconnect();
  }
  voice.decoded?.dispose();
  voice.gain.disconnect();
  voice.chain?.disconnect();
}
