// The compositor behind the preview and export: it keeps the media near the
// playhead, plays and measures the audio mix, and draws each frame.

import { CHAIN_WORKLET_URL } from "./audio-mix/chain-worklet-url.ts";
import { PreviewAudioMixer } from "./audio-mix/preview-mixer.ts";
import { SILENT_AUDIO_MIX } from "./audio-mix/resolve.ts";
import {
  type ActiveClip,
  type ArrangementClip,
  computeActiveClips,
  effectUsesAudio,
  GROUP_TRACK_ID,
  liveBandsAnalyser,
  type MediaItem,
  quartersToSeconds,
  resolveAnimatedOrder,
  resolveFrameEffects,
  type SessionEffect,
} from "./composition-active-clips.ts";
import { syncCanvasSurface } from "./composition-canvas.ts";
import {
  type ActiveClipTiming,
  type ClipRetimes,
  computeActiveClipTimings,
  isGeneratedClip,
  mediaSourceTimings,
} from "./composition-clip-timing.ts";
import { EXPORT_CONTEXT_ATTRIBUTES } from "./composition-context.ts";
import {
  disposeWebGlResources,
  drawComposition,
  ensureWebGlResources,
  type FrameContext,
  type WebGlResources,
} from "./composition-draw.ts";
import {
  type EffectIndex,
  indexEffects,
  stackEffects,
} from "./composition-effect-index.ts";
import { OfflineBandsCache } from "./composition-offline-bands.ts";
import { getGroupClipProgress } from "./composition-progress.ts";
import type {
  CompositionPlaybackState,
  CompositionRendererState,
} from "./composition-renderer-state.ts";
import { findClipRetimes } from "./composition-retime.ts";
import { findTransitionClips } from "./composition-transition.ts";
import { loadBlendedImages, loadFrameAssets } from "./frame-assets.ts";
import { recordHeardOnsets } from "./fx-animation-onsets.ts";
import {
  LiveAudioBands,
  SILENT_AUDIO_BANDS,
} from "./fx-shaders/audio-bands.ts";
import type { FrameAnalysisHub } from "./fx-shaders/frame-analysis.ts";
import { resolveEffectChain } from "./fx-shaders/registry.ts";
import { getRenderedEffects } from "./fx-stack.ts";
import { listenForVideoFrames } from "./media-element.ts";
import { seekMediaElement, syncPlaybackElement } from "./media-seek.ts";
import {
  drawnClipOf,
  MediaElementPool,
  mediaWindowAt,
} from "./media-window.ts";

// "live" plays the audio mix and measures it as it plays (preview).
// "offline" renders the mix and measures it at each rendered frame (export).
export type AudioAnalysisMode = "live" | "offline";

export class CompositionRenderer {
  readonly canvas: HTMLCanvasElement;

  private resources: WebGlResources | null = null;
  // Video elements for the media near the playhead (see mediaWindowAt).
  private media = new MediaElementPool();
  // The mixer's video elements active clips draw instead, by source key,
  // so an audible video clip's media is opened once.
  private sharedElements = new Map<string, HTMLVideoElement>();
  private windowPlayheadQ = 0;
  // Plays the audio mix in "live" mode.
  private mixer: PreviewAudioMixer | null = null;
  private removeVideoFrameReadyListeners: (() => void) | null = null;
  private videoFrameReadyListener: (() => void) | null = null;
  private state: CompositionRendererState;
  private activeClips: ActiveClip[] = [];
  // Derived from the state once per change rather than at every frame.
  private mediaById = new Map<string, MediaItem>();
  private lanePriority = new Map<string, number>();
  // Effects on layers whose FX switch is off are left out, clips included.
  private renderedEffects: EffectIndex<SessionEffect> = indexEffects([]);
  private sessionEffectIndex: EffectIndex<SessionEffect> = indexEffects([]);
  // FX clips with a Transition, which draw clips beyond their ends.
  private transitionClips: ArrangementClip[] = [];
  // Media clips a Retime plays at another speed, from elements of their own.
  private retimes: ClipRetimes = findClipRetimes([], indexEffects([]), 0);
  private readonly audioAnalysis: AudioAnalysisMode;
  private readonly contextAttributes: WebGLContextAttributes;
  private readonly frameAnalysis: FrameAnalysisHub | null;
  private liveAudioBands = new LiveAudioBands();
  private offlineAudioBands = new OfflineBandsCache();

  constructor(
    state: CompositionRendererState,
    options: {
      canvas?: HTMLCanvasElement;
      audioAnalysis?: AudioAnalysisMode;
      // The preview passes its own; export keeps the default.
      contextAttributes?: WebGLContextAttributes;
      // Unset, as for export, view-only effects read nothing back.
      frameAnalysis?: FrameAnalysisHub;
    } = {},
  ) {
    this.canvas = options.canvas ?? document.createElement("canvas");
    this.audioAnalysis = options.audioAnalysis ?? "live";
    this.contextAttributes =
      options.contextAttributes ?? EXPORT_CONTEXT_ATTRIBUTES;
    this.frameAnalysis = options.frameAnalysis ?? null;
    if (this.audioAnalysis === "live") {
      this.mixer = new PreviewAudioMixer({
        workletUrl: CHAIN_WORKLET_URL,
        onVideoElementsChange: () => this.refreshVideoFrameReadyListeners(),
      });
    }
    this.state = state;
    this.update(state);
  }

  update(state: CompositionRendererState) {
    this.state = state;
    this.mediaById = new Map(state.mediaItems.map((item) => [item.id, item]));
    this.lanePriority = new Map(
      state.lanes.map((lane, index) => [lane.id, index]),
    );
    this.renderedEffects = indexEffects(
      getRenderedEffects(state.effects, state.lanes, state.clips),
    );
    this.sessionEffectIndex = indexEffects(state.effects);
    this.transitionClips = findTransitionClips(
      state.clips,
      this.renderedEffects,
    );
    this.retimes = findClipRetimes(
      state.clips,
      this.renderedEffects,
      state.fps,
    );
    this.mixer?.update(state.audioMix ?? SILENT_AUDIO_MIX, state.mediaItems);
    this.syncMediaWindow(this.windowPlayheadQ);
  }

  destroy() {
    this.clearVideoFrameReadyListeners();
    this.mixer?.dispose();
    this.mixer = null;
    this.offlineAudioBands.clear();
    if (this.resources) {
      disposeWebGlResources(this.resources);
      this.resources = null;
    }
    this.media.clear();
  }

  // The preview playback volume, which export renders never set.
  setVolume(volume: number, muted: boolean) {
    this.mixer?.setVolume({ volume, muted });
  }

  // Starts the preview mix from inside a tap or click, which iOS requires.
  unlockAudio() {
    this.mixer?.resume(true);
  }

  // The program mix for the transport VU meter, before the preview volume.
  getMasterMeterTap() {
    return this.mixer?.meterTap ?? null;
  }

  // While playing, animating text and fills may be drawn from a nearby
  // raster; a paused preview, being edited, draws them exactly. Given a
  // `playback` state, the media is synced to it from the same active clips,
  // so a playback frame resolves them once.
  renderPreviewFrame(
    playheadQ: number,
    pixelRatio: number,
    playing = true,
    playback?: CompositionPlaybackState,
  ) {
    const audio = this.sampleLiveAudioBands(playing ? playheadQ : undefined);
    // The mixer syncs first, so clips it plays from video elements draw
    // from them.
    if (playback) {
      this.mixer?.sync(playback);
    }
    this.activeClips = this.computeActiveClips(playheadQ, audio);
    if (playback) {
      this.syncMedia(this.activeClips, playback);
    }
    this.draw(this.activeClips, playheadQ, pixelRatio, {
      time: quartersToSeconds(playheadQ, this.state.bpm),
      audio,
      groupClipProgress: this.groupClipProgressAt(playheadQ),
      preview: playing,
    });
  }

  async renderFrameAt(
    playheadQ: number,
    playheadSeconds: number,
    pixelRatio = 1,
  ) {
    this.ensureResources();
    syncCanvasSurface(
      this.canvas,
      this.state.canvasWidth,
      this.state.canvasHeight,
      pixelRatio,
    );

    const audio = await this.sampleAudioBandsAt(playheadSeconds);
    await loadBlendedImages(this.state.clips, this.mediaById, this.retimes);
    // Exact frames draw only from the compositor's own elements.
    const nextActiveClips = this.computeActiveClips(playheadQ, audio, false);
    this.syncMediaWindow(playheadQ);
    const pendingSeeks = new Map<string, Promise<void>>();

    for (const entry of mediaSourceTimings(nextActiveClips)) {
      if (!entry.isInBounds) {
        continue;
      }

      const mediaElement = this.media.elements.get(entry.sourceKey);
      if (!(mediaElement instanceof HTMLVideoElement)) {
        continue;
      }

      pendingSeeks.set(
        entry.sourceKey,
        seekMediaElement(mediaElement, entry.mediaTime),
      );
    }

    if (pendingSeeks.size) {
      await Promise.all(pendingSeeks.values());
    }

    // Exact frames wait for their text fonts and Custom shape SVGs.
    await loadFrameAssets(nextActiveClips, this.state.effects);

    this.activeClips = nextActiveClips;
    this.draw(nextActiveClips, playheadQ, pixelRatio, {
      time: playheadSeconds,
      audio,
      groupClipProgress: this.groupClipProgressAt(playheadQ),
    });
  }

  // Media sync needs only the clips' timing, not their effects.
  syncPlayback(playback: CompositionPlaybackState) {
    const timings = this.timingsAt(playback.playheadQ);
    this.mixer?.sync(playback);
    this.ensureClipElements(timings);
    this.syncMedia(timings, playback);
  }

  private syncMedia(
    timings: readonly ActiveClipTiming[],
    playback: CompositionPlaybackState,
  ) {
    const activeClipBySourceKey = new Map(
      mediaSourceTimings(timings).map((entry) => [entry.sourceKey, entry]),
    );
    this.syncMediaWindow(playback.playheadQ);
    for (const [sourceKey, element] of this.media.elements) {
      // One whose clip draws the mixer's, or a Transition holds, is paused.
      const entry = this.sharedElements.has(sourceKey)
        ? undefined
        : activeClipBySourceKey.get(sourceKey);
      syncPlaybackElement(
        element,
        entry,
        entry?.held ? { ...playback, isPlaying: false } : playback,
      );
    }
  }

  addVideoFrameReadyListeners(scheduleDraw: () => void) {
    this.videoFrameReadyListener = scheduleDraw;
    this.refreshVideoFrameReadyListeners();

    return () => {
      if (this.videoFrameReadyListener === scheduleDraw) {
        this.videoFrameReadyListener = null;
        this.clearVideoFrameReadyListeners();
      }
    };
  }

  private ensureResources() {
    if (!this.resources) {
      this.resources = ensureWebGlResources(
        this.canvas,
        this.contextAttributes,
      );
      this.resources.effectChain.analysis = this.frameAnalysis;
    }
  }

  private computeActiveClips(
    playheadQ: number,
    audio = SILENT_AUDIO_BANDS,
    share = true,
  ) {
    const activeClips = computeActiveClips(
      this.state.clips,
      this.mediaById,
      playheadQ,
      this.state.bpm,
      this.lanePriority,
      this.renderedEffects,
      this.state.fps,
      audio,
      this.state.projectDurationFrames,
      this.state.signature,
    );

    for (const entry of activeClips) {
      if (entry.text && entry.clip.id === this.state.hiddenTextClipId) {
        entry.text = { ...entry.text, text: "" };
      }
    }
    this.ensureClipElements(activeClips, share);
    return activeClips;
  }

  // A clip the mixer plays from a video element draws from it, unless not
  // to `share`. Clips sharing a media at this playhead draw from extra
  // elements, made the first time they are needed. Fill, text and FX clips
  // draw no media.
  private ensureClipElements(
    timings: readonly ActiveClipTiming[],
    share = true,
  ) {
    let addedElement = false;
    this.sharedElements.clear();
    for (const entry of mediaSourceTimings(timings)) {
      if (isGeneratedClip(entry.clip) || entry.media.kind !== "video") {
        continue;
      }
      const shared =
        share && !entry.held && !entry.retimed
          ? this.mixer?.videoElementFor(drawnClipOf(entry.clip, this.state.bpm))
          : undefined;
      if (shared) {
        this.sharedElements.set(entry.sourceKey, shared);
      } else if (this.media.ensure(entry.sourceKey, entry.media, "auto")) {
        addedElement = true;
      }
    }
    if (addedElement) {
      this.refreshVideoFrameReadyListeners();
    }
  }

  private groupClipProgressAt(playheadQ: number) {
    return getGroupClipProgress(this.state.clips, playheadQ, this.state.bpm);
  }

  // The mix is measured only while some effect reacts to it. Its hits are
  // recorded for the Animation graph while playing at `heardAtQ`.
  private sampleLiveAudioBands(heardAtQ?: number) {
    const analyser = liveBandsAnalyser(
      this.renderedEffects.effects,
      this.mixer?.analyser ?? null,
    );
    const bands = this.liveAudioBands.sample(analyser, performance.now());
    return recordHeardOnsets(bands, heardAtQ, this.state.bpm);
  }

  private async sampleAudioBandsAt(playheadSeconds: number) {
    if (this.audioAnalysis === "live") {
      return this.sampleLiveAudioBands();
    }

    if (!this.renderedEffects.effects.some(effectUsesAudio)) {
      return SILENT_AUDIO_BANDS;
    }
    return this.offlineAudioBands.at(this.state, playheadSeconds);
  }

  private draw(
    activeClips: ActiveClip[],
    playheadQ: number,
    pixelRatio: number,
    frameContext: FrameContext,
  ) {
    this.ensureResources();
    syncCanvasSurface(
      this.canvas,
      this.state.canvasWidth,
      this.state.canvasHeight,
      pixelRatio,
    );
    // The Global chain and Order span every layer, so they animate with
    // the topmost clip. Only the Global stack is drawn from these.
    const effects = resolveFrameEffects(
      stackEffects(this.sessionEffectIndex, GROUP_TRACK_ID),
      activeClips,
      playheadQ,
      this.state.bpm,
      this.state.fps,
      this.state.signature,
    );
    drawComposition(
      this.resources as WebGlResources,
      this.canvas,
      activeClips,
      this.media.drawnWith(this.sharedElements),
      resolveEffectChain(effects, GROUP_TRACK_ID),
      frameContext,
      resolveAnimatedOrder(effects, GROUP_TRACK_ID, this.state.fps),
    );
  }

  // The clips drawn at `playheadQ` and the media time of each.
  private timingsAt(playheadQ: number) {
    return computeActiveClipTimings(
      this.state.clips,
      this.mediaById,
      playheadQ,
      this.state.bpm,
      this.lanePriority,
      this.transitionClips,
      this.retimes,
    );
  }

  // Keeps video elements only for the media near `playheadQ`.
  private syncMediaWindow(playheadQ: number) {
    this.windowPlayheadQ = playheadQ;
    const { clips, bpm } = this.state;
    const window = mediaWindowAt(
      clips,
      this.mediaById,
      quartersToSeconds(playheadQ, bpm),
      bpm,
      (clip) =>
        !this.retimes.byClip.has(clip.id) &&
        Boolean(this.mixer?.playsVideoOf(drawnClipOf(clip, bpm))),
      this.transitionClips.length ? this.timingsAt(playheadQ) : [],
    );
    if (this.media.sync(window, this.mediaById)) {
      this.refreshVideoFrameReadyListeners();
    }
  }

  private refreshVideoFrameReadyListeners() {
    this.clearVideoFrameReadyListeners();
    if (this.videoFrameReadyListener) {
      this.removeVideoFrameReadyListeners = listenForVideoFrames(
        [
          ...this.media.elements.values(),
          ...(this.mixer?.videoElements() ?? []),
        ],
        this.videoFrameReadyListener,
      );
    }
  }

  private clearVideoFrameReadyListeners() {
    this.removeVideoFrameReadyListeners?.();
    this.removeVideoFrameReadyListeners = null;
  }
}
