// Plays the audio mix in the preview. Each contributing clip plays its own
// media element through Web Audio; a video clip's is the <video> the
// compositor draws (see preview-player.ts). A mix of Gains alone, every session's
// before other audio effects, plays through native gains, which reproduce
// export exactly:
//
//   element → clip GainNode → master GainNode → limiter → analyser
//     → preview volume → scrub high-pass → speakers
//
// A mix with any other audio effect runs its chains in the chain worklet
// (see chain-worklet.ts), the same DSP export renders with (see mix.ts):
//
//   element → clip chain → track bus chain → master chain → master GainNode
//     → limiter → analyser → preview volume → scrub high-pass → speakers
//
// There a clip whose own stack is steady Gain alone, with no latency to make
// up, skips its chain: its GainNode applies those Gains and feeds the bus.
//
// The analyser feeds audio-reactive effects (see LiveAudioBands), and the
// limiter also feeds the transport's VU meter, so both follow the mix after
// every Gain but not the preview volume. Elements are made shortly before their
// clip starts and released once it, and its chain's tail, has passed, and
// follow the playhead as the compositor's video elements do. A clip that starts
// while its own element is still loading or seeking takes over a loaded element
// of the same media that another clip has finished with, so back-to-back short
// clips keep playing on a slow main thread. A clip whose source stages read its
// media other than forwards, or in WebKit, whose WebM video it routes silently,
// plays from a decoded buffer instead (see preview-buffer-voice.ts).
import type { PreviewVolume } from "../app/preview-volume.ts";
import { audioDiagnostics, voiceDiagnostics } from "./audio-diagnostics.ts";
import {
  type ChainMessage,
  type ChainTransport,
  nextTransport,
  postChainMessage,
  timelineAt,
} from "./chain-node.ts";
import { type AudioMixTiming, audioMixTiming, clipMediaTimeAt } from "./mix.ts";
import { DecodedVoiceClock } from "./preview-buffer-voice.ts";
import {
  createMixGraph,
  isWebKit,
  type MixGraph,
  setSmoothly,
} from "./preview-graph.ts";
import {
  MixChains,
  type MixChainsSource,
  type MixVoice,
} from "./preview-mixer-chains.ts";
import {
  attachVoiceSource,
  pauseVoice,
  playsDecoded,
  playVoice,
  releaseVoice,
  type VoiceFrame,
  type VoiceHost,
  type VoiceMedia,
  voiceOutdated,
} from "./preview-mixer-voice.ts";
import {
  type DrawnClip,
  type MixMediaItem,
  MixVideoClips,
  type Player,
  playbackDriftTolerance,
  seekPlayer,
} from "./preview-player.ts";
import type { AudioProcessorRegistry } from "./processor.ts";
import { AUDIO_PROCESSORS } from "./processors.ts";
import {
  type AudioMix,
  type AudioMixClip,
  SILENT_AUDIO_MIX,
} from "./resolve.ts";
import { hasProcessingStages } from "./stages.ts";
import {
  subscribeWatchedTransients,
  watchedTransients,
} from "./transient-monitor.ts";
import {
  loopedSeconds,
  nearPlayhead,
  type PlaybackLoop,
} from "./voice-window.ts";

export type AudioMixPlayback = {
  playheadSeconds: number;
  isPlaying: boolean;
  isScrubbing: boolean;
  isAudibleScrubbing: boolean;
  isContinuousScrubbing: boolean;
  // The loop playback wraps at, if any.
  loop?: PlaybackLoop | null;
};

export type PreviewAudioMixerOptions = {
  // The chain worklet's URL (see chain-worklet-url.ts). Without it, or
  // where the browser has no AudioWorklet, the preview plays Gain alone.
  workletUrl?: string;
  registry?: AudioProcessorRegistry;
  // Called when the mixer makes or releases a <video> (see videoElements).
  onVideoElementsChange?: () => void;
  // Plays audio-only and WebM video clips from decoded buffers where it can
  // (see prefersDecodedVoice); by default in WebKit.
  preferDecodedAudio?: boolean;
};

export class PreviewAudioMixer {
  private graph: MixGraph | null = null;
  private chains: MixChains | null = null;
  private voices = new Map<string, MixVoice>();
  private mix: AudioMix = SILENT_AUDIO_MIX;
  // Whether the mix needs chains beyond Gain, as of its last update.
  private needsChains = false;
  private urlById = new Map<string, string>();
  private readonly videoClips = new MixVideoClips();
  private readonly onVideoElementsChange: (() => void) | undefined;
  private volume: PreviewVolume = { volume: 1, muted: false };
  private readonly workletUrl: string | undefined;
  private readonly registry: AudioProcessorRegistry;
  private worklet: "idle" | "loading" | "ready" | "failed" = "idle";
  private timing: AudioMixTiming | null = null;
  // What the chains read of the mixer.
  private readonly chainSource: MixChainsSource = {
    mix: () => this.mix,
    timing: () => this.timing,
    voiceChains: () => this.voiceChains(),
  };
  // How long the last seek during playback took to land, by the audio clock.
  private seekLatency = 0;
  private readonly preferDecoded: boolean;
  private readonly decodedClock = new DecodedVoiceClock();
  // Tells the chains which stages' Transient levels to report, and lists
  // the voices in the audio diagnostics.
  private readonly unwatch: () => void;
  private readonly unlist: () => void;

  constructor(options: PreviewAudioMixerOptions = {}) {
    this.workletUrl = options.workletUrl;
    this.registry = options.registry ?? AUDIO_PROCESSORS;
    this.onVideoElementsChange = options.onVideoElementsChange;
    this.preferDecoded = options.preferDecodedAudio ?? isWebKit();
    this.unlist = audioDiagnostics.addVoices(() =>
      voiceDiagnostics(this.voices),
    );
    this.unwatch = subscribeWatchedTransients(() => {
      this.broadcast({ type: "watch", ids: watchedTransients() });
    });
  }

  update(
    mix: AudioMix,
    mediaItems: readonly (MixMediaItem & { previewUrl: string })[],
  ) {
    this.mix = mix;
    this.needsChains = this.mixNeedsChains();
    const playable = mediaItems.filter((item) => item.previewUrl);
    this.urlById = new Map(playable.map((item) => [item.id, item.previewUrl]));
    this.videoClips.update(mix.clips, playable);
    // How long the old mix keeps sounding, which a clip chain no longer
    // needed plays out.
    const previousTail = this.timing
      ? this.timing.tailSeconds +
        this.timing.latencyFrames / (this.graph?.context.sampleRate ?? 1)
      : 0;
    this.timing = this.graph
      ? audioMixTiming(mix, this.graph.context.sampleRate, this.registry)
      : null;
    this.applyMode();
    const clipById = new Map(mix.clips.map((clip) => [clip.id, clip]));
    for (const [clipId, voice] of this.voices) {
      const clip = clipById.get(clipId);
      if (!clip || voiceOutdated(voice, this.mediaOf(clip))) {
        this.release(clipId);
      } else {
        this.retune(voice, clip, previousTail);
      }
    }
    if (this.chains) {
      this.chains.configureAll();
    } else if (this.graph) {
      setSmoothly(
        this.graph.master.gain,
        mix.masterAmplitude,
        this.graph.context,
      );
    }
  }

  // How the mix plays `clip`'s media now.
  private mediaOf(clip: AudioMixClip): VoiceMedia {
    return {
      url: this.urlOf(clip),
      video: this.videoClips.isVideo(clip),
      decoded: this.needsDecoded(clip),
    };
  }

  // Applies `clip`'s edit to its voice; `tail` is how long the old mix
  // keeps sounding.
  private retune(voice: MixVoice, clip: AudioMixClip, tail: number) {
    if (this.graph && this.chains) {
      this.chains.retune(voice, clip, tail);
    } else if (this.graph) {
      setSmoothly(voice.gain.gain, clip.amplitude, this.graph.context);
    }
  }

  // The preview playback volume, after the analyser.
  setVolume(volume: PreviewVolume) {
    this.volume = volume;
    if (this.graph) {
      this.graph.output.gain.value = volume.muted ? 0 : volume.volume;
    }
  }

  // What audio-reactive effects measure, once the mix has played.
  get analyser() {
    return this.graph?.analyser ?? null;
  }

  // What the transport's VU meter reads, once the mix has played.
  get meterTap() {
    return this.graph?.meter ?? null;
  }

  // Whether the mix plays `drawn`'s media from a <video> it has made or
  // will make, which the compositor draws in place of its own.
  playsVideoOf(drawn: DrawnClip) {
    return (
      this.videoElementFor(drawn) !== undefined ||
      this.videoClips
        .placedLike(drawn)
        .some((clip) => clip.amplitude > 0 && !this.needsDecoded(clip))
    );
  }

  // The <video> playing `drawn`'s media for the mix, once it is made.
  videoElementFor(drawn: DrawnClip) {
    return this.videoClips.elementFor(drawn, (id) => this.voices.get(id));
  }

  // Every <video> the mixer has made.
  videoElements() {
    return [...this.voices.values()].flatMap((voice) =>
      voice.player?.video ? [voice.player.element as HTMLVideoElement] : [],
    );
  }

  sync(playback: AudioMixPlayback) {
    const shouldPlay = playback.isPlaying || playback.isAudibleScrubbing;
    const driftTolerance = playbackDriftTolerance(playback);
    // Plain playback, as opposed to a scrub, lets seeks land and leads them.
    const steady = playback.isPlaying && !playback.isScrubbing;
    const now = playback.playheadSeconds;
    const loop = (steady && playback.loop) || undefined;
    this.decodedClock.holdWhile(steady);
    this.applyMode();
    this.graph?.syncScrub(playback);
    // With chains, the mix comes out this late, so its media plays this far
    // ahead of the playhead to stay with the video, and the chains are told
    // the timeline time of what they are fed, as export tells them.
    const ahead = this.chainLatencySeconds();
    const leadAt = loopedSeconds(now, now + ahead, loop);
    this.chains?.syncTransport(leadAt, shouldPlay, loop);
    const frame: VoiceFrame = {
      now,
      leadAt,
      ahead,
      shouldPlay,
      steady,
      loop,
      driftTolerance,
      bpm: this.mix.bpm,
    };
    const tail = this.chains ? (this.timing?.tailSeconds ?? 0) : 0;
    const host = this.voiceHost();
    for (const clip of this.mix.clips) {
      this.syncClip(clip, frame, tail, host);
    }

    if (shouldPlay) {
      this.resume();
    }
  }

  // How late the mix comes out of its chains, if it runs them.
  private chainLatencySeconds() {
    return this.chains && this.graph && this.timing
      ? this.timing.latencyFrames / this.graph.context.sampleRate
      : 0;
  }

  // What the voices read and do through the mixer during a sync.
  private voiceHost(): VoiceHost {
    const clipById = new Map(this.mix.clips.map((clip) => [clip.id, clip]));
    return {
      voices: this.voices,
      plays: (clipId, at) => {
        const other = clipById.get(clipId);
        return Boolean(other && clipMediaTimeAt(other, at, this.mix.bpm));
      },
      seek: (player, mediaTime, tolerance, steady, mediaDurationSeconds) =>
        this.seek(player, mediaTime, tolerance, steady, mediaDurationSeconds),
    };
  }

  // Makes, plays or releases `clip`'s voice for `frame`; `tail` is how long
  // the chains keep sounding past a clip's end.
  private syncClip(
    clip: AudioMixClip,
    frame: VoiceFrame,
    tail: number,
    host: VoiceHost,
  ) {
    const start = clip.startSeconds;
    const end = clip.startSeconds + clip.durationSeconds;
    const decoded = this.needsDecoded(clip);
    if (!nearPlayhead(frame.now, start, end, decoded, tail, frame.loop)) {
      this.release(clip.id);
      return;
    }
    // A silent clip makes no element until its Gain is turned up.
    const voice =
      this.voices.get(clip.id) ??
      (clip.amplitude > 0 ? this.createVoice(clip) : undefined);
    if (!voice) {
      return;
    }
    if (this.chains?.retireDue(voice)) {
      this.chains.dropChain(voice, clip);
    }
    playVoice(voice, clip, frame, host);
  }

  // Browsers start an AudioContext suspended until a user gesture, and the
  // mix stays silent until it resumes. iOS only lets it resume inside the
  // gesture, so a tap on Play creates the context first (`create`).
  resume(create = false) {
    const context = create ? this.ensureGraph().context : this.graph?.context;
    if (context?.state === "suspended") {
      context.resume().catch(() => {});
    }
  }

  // Stops every clip, as when playback stops. Chains keep running, so
  // their tails fade out.
  pause() {
    for (const voice of this.voices.values()) {
      pauseVoice(voice);
    }
    this.chains?.pause();
  }

  dispose() {
    this.unwatch();
    this.unlist();
    this.teardownChains();
    this.graph?.context.close().catch(() => {});
    this.graph = null;
  }

  private urlOf(clip: AudioMixClip) {
    return clip.synth ? clip.mediaId : this.urlById.get(clip.mediaId);
  }

  private needsDecoded(clip: AudioMixClip) {
    return playsDecoded(
      clip,
      this.registry,
      this.preferDecoded,
      this.videoClips,
    );
  }

  // Whether the mix needs its chains run, beyond Gain; update caches it.
  private mixNeedsChains() {
    const { registry } = this;
    return (
      hasProcessingStages(registry, this.mix.master) ||
      this.mix.buses.some((bus) => hasProcessingStages(registry, bus.stages)) ||
      this.mix.clips.some((clip) => hasProcessingStages(registry, clip.stages))
    );
  }

  // Runs the mix in the worklet when it needs chains and the worklet has
  // loaded, else through native gains, rebuilding the voices on a change.
  // While the worklet loads, a mix that needs it makes no voices.
  private applyMode() {
    const wantsChains = this.needsChains && this.worklet !== "failed";
    if (wantsChains && this.worklet === "idle" && this.graph) {
      this.loadWorklet(this.graph.context);
    }
    const chained = wantsChains && this.worklet === "ready";
    if (chained === Boolean(this.chains)) {
      return;
    }
    this.teardownChains();
    if (chained && this.graph) {
      this.chains = new MixChains(
        this.graph.context,
        this.registry,
        this.chainSource,
        this.graph.master,
      );
      this.graph.master.gain.value = 1;
    } else if (this.graph) {
      this.graph.master.gain.value = this.mix.masterAmplitude;
    }
  }

  private loadWorklet(context: AudioContext) {
    if (!this.workletUrl || !context.audioWorklet) {
      this.worklet = "failed";
      return;
    }
    this.worklet = "loading";
    context.audioWorklet.addModule(this.workletUrl).then(
      () => {
        this.worklet = "ready";
        this.applyMode();
      },
      (error) => {
        console.warn("The preview plays audio without its effects.", error);
        this.worklet = "failed";
        this.applyMode();
      },
    );
  }

  // Releases every voice and the chain nodes; the next sync makes the
  // voices again.
  private teardownChains() {
    for (const clipId of [...this.voices.keys()]) {
      this.release(clipId);
    }
    this.chains?.disconnect();
    this.chains = null;
  }

  // The clip chains the voices play through.
  private voiceChains() {
    return [...this.voices.values()].flatMap((voice) =>
      voice.chain ? [voice.chain] : [],
    );
  }

  private broadcast(message: ChainMessage) {
    this.chains?.broadcast(message);
  }

  private ensureGraph() {
    if (this.graph) {
      return this.graph;
    }
    this.graph = createMixGraph(this.mix.masterAmplitude, this.volume);
    const { context } = this.graph;
    this.timing = audioMixTiming(this.mix, context.sampleRate, this.registry);
    this.applyMode();
    return this.graph;
  }

  private createVoice(clip: AudioMixClip) {
    const media = this.mediaOf(clip);
    const { url } = media;
    if (!url) {
      return undefined;
    }
    try {
      const graph = this.ensureGraph();
      if (this.needsChains && this.worklet === "loading") {
        return undefined;
      }
      const { context } = graph;
      const gain = context.createGain();
      const voice: MixVoice = {
        url,
        player: null,
        decoded: null,
        gain,
        chain: this.connectVoice(gain, clip, graph),
        retireAt: null,
      };
      attachVoiceSource(voice, clip, media, {
        context,
        bpm: this.mix.bpm,
        preferDecoded: this.preferDecoded,
        decodedClock: this.decodedClock,
        onSeekLanded: (seconds) => {
          this.seekLatency = seconds;
        },
      });
      this.voices.set(clip.id, voice);
      if (voice.player?.video) {
        this.onVideoElementsChange?.();
      }
      return voice;
    } catch (error) {
      console.warn("The preview cannot play clip audio.", error);
      return undefined;
    }
  }

  // Routes a new voice's `gain` for `clip` into the mix, returning the clip
  // chain it plays through, if any.
  private connectVoice(gain: GainNode, clip: AudioMixClip, graph: MixGraph) {
    if (this.chains) {
      return this.chains.connectVoice(gain, clip);
    }
    gain.gain.value = clip.amplitude;
    gain.connect(graph.master);
    return null;
  }

  private seek(
    player: Player,
    mediaTime: number,
    tolerance: number,
    steady: boolean,
    mediaDurationSeconds: number,
  ) {
    seekPlayer(
      player,
      mediaTime,
      tolerance,
      steady,
      mediaDurationSeconds,
      this.graph?.context,
      this.seekLatency,
    );
  }

  private release(clipId: string) {
    const voice = this.voices.get(clipId);
    if (!voice) {
      return;
    }
    releaseVoice(voice);
    this.voices.delete(clipId);
    if (voice.player?.video) {
      this.onVideoElementsChange?.();
    }
  }
}
