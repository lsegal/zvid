import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";
import type { LoopRegion } from "./app/loop-region.ts";
import type { AudioMix } from "./audio-mix/resolve.ts";
import type {
  ArrangementClip,
  Lane,
  MediaItem,
  SessionEffect,
} from "./composition-active-clips.ts";
import { PREVIEW_CONTEXT_ATTRIBUTES } from "./composition-context.ts";
import { CompositionRenderer } from "./composition-renderer.ts";
import { subscribeFrameAssets } from "./frame-assets.ts";
import type { MasterMeterTap } from "./fx-shaders/audio-bands.ts";
import type { FrameAnalysisHub } from "./fx-shaders/frame-analysis.ts";
import { usePreviewPixelRatio } from "./hooks/usePreviewPixelRatio.ts";
import type { PlayheadSignal } from "./playhead-signal";
import type { MeterSignature } from "./timeline-format.ts";
import { usePausedPlayheadFollow } from "./use-paused-playhead-follow.ts";
import { usePlaybackState } from "./use-playback-state.ts";

export {
  type AudioAnalysisMode,
  CompositionRenderer,
} from "./composition-renderer.ts";

type CompositionPlayerProps = {
  mediaItems: MediaItem[];
  clips: ArrangementClip[];
  lanes: Lane[];
  effects: SessionEffect[];
  bpm: number;
  // The session's frame rate, which effect animations are timed in.
  fps: number;
  // The session's time signature, which synced LFO animations follow.
  signature?: MeterSignature;
  // The session's length, where Clip-mode animations stop animating out.
  projectDurationFrames?: number;
  isPlaying: boolean;
  isScrubbing: boolean;
  isAudibleScrubbing: boolean;
  isContinuousScrubbing: boolean;
  canvasWidth: number;
  canvasHeight: number;
  // The playhead the player draws and plays from. Playback and drag-scrubbing
  // move it every frame without re-rendering the player; seeks move it with
  // the playhead state.
  playheadSignal: PlayheadSignal;
  // The loop playback wraps at, if any, which the audio mix plays into.
  loopRegion?: LoopRegion | null;
  // The clips the preview hears (see resolveAudioClips).
  audioMix?: AudioMix;
  // A text clip being typed on in the preview, whose text the on-canvas
  // editor shows instead.
  hiddenTextClipId?: string;
  // Where view-only effects such as Scopes publish the picture at their
  // position, for their panels. Only the main preview passes one.
  frameAnalysis?: FrameAnalysisHub;
};

export type CompositionPlayerHandle = {
  getCanvas(): HTMLCanvasElement | null;
  renderFrameAt(playheadQ: number, playheadSeconds: number): Promise<void>;
  setVolume(volume: number, muted: boolean): void;
  getMasterMeterTap(): MasterMeterTap | null;
  unlockAudio(): void;
};

export const CompositionPlayer = forwardRef<
  CompositionPlayerHandle,
  CompositionPlayerProps
>(function CompositionPlayer(
  {
    mediaItems,
    clips,
    lanes,
    effects,
    bpm,
    fps,
    signature,
    projectDurationFrames,
    isPlaying,
    isScrubbing,
    isAudibleScrubbing,
    isContinuousScrubbing,
    canvasWidth,
    canvasHeight,
    playheadSignal,
    loopRegion,
    audioMix,
    hiddenTextClipId,
    frameAnalysis,
  },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<CompositionRenderer | null>(null);
  const renderRequestRef = useRef<number>(0);
  const rendererState = useMemo(
    () => ({
      mediaItems,
      clips,
      lanes,
      effects,
      bpm,
      fps,
      signature,
      projectDurationFrames,
      canvasWidth,
      canvasHeight,
      audioMix,
      hiddenTextClipId,
    }),
    [
      audioMix,
      bpm,
      canvasHeight,
      canvasWidth,
      clips,
      effects,
      fps,
      hiddenTextClipId,
      lanes,
      mediaItems,
      projectDurationFrames,
      signature,
    ],
  );
  const rendererStateRef = useRef(rendererState);
  rendererStateRef.current = rendererState;

  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const redrawIfPaused = useCallback(() => {
    if (!isPlayingRef.current) {
      scheduleDrawRef.current();
    }
  }, []);
  // A paused preview draws a frame when a view-only effect's panel needs
  // a new picture; playback draws them anyway.
  const frameAnalysisRef = useRef(frameAnalysis);
  useEffect(
    () => frameAnalysis?.onFrameRequest(redrawIfPaused),
    [frameAnalysis, redrawIfPaused],
  );
  const previewPixelRatio = usePreviewPixelRatio(
    canvasRef,
    { width: canvasWidth, height: canvasHeight },
    redrawIfPaused,
  );

  // Reads the playhead from the signal rather than a prop, so a playhead
  // commit doesn't recreate the draw callbacks and restart the effects that
  // depend on them, such as the playback loop.
  const drawCurrentFrame = useCallback(
    (pixelRatio: number) => {
      rendererRef.current?.renderPreviewFrame(
        playheadSignal.get(),
        pixelRatio,
        isPlayingRef.current,
      );
    },
    [playheadSignal],
  );

  const scheduleDraw = useCallback(
    (pixelRatio = previewPixelRatio()) => {
      if (renderRequestRef.current) {
        window.cancelAnimationFrame(renderRequestRef.current);
      }

      renderRequestRef.current = window.requestAnimationFrame(() => {
        renderRequestRef.current = 0;
        drawCurrentFrame(pixelRatio);
      });
    },
    [drawCurrentFrame, previewPixelRatio],
  );
  const scheduleDrawRef = useRef(scheduleDraw);
  scheduleDrawRef.current = scheduleDraw;
  const readPlaybackState = usePlaybackState(
    {
      isPlaying,
      isScrubbing,
      isAudibleScrubbing,
      isContinuousScrubbing,
      bpm,
      loopRegion,
    },
    playheadSignal,
  );

  useImperativeHandle(
    ref,
    () => ({
      getCanvas: () => canvasRef.current,
      renderFrameAt: async (nextPlayheadQ, nextPlayheadSeconds) => {
        await rendererRef.current?.renderFrameAt(
          nextPlayheadQ,
          nextPlayheadSeconds,
          1,
        );
      },
      setVolume: (volume, muted) =>
        rendererRef.current?.setVolume(volume, muted),
      getMasterMeterTap: () => rendererRef.current?.getMasterMeterTap() ?? null,
      unlockAudio: () => rendererRef.current?.unlockAudio(),
    }),
    [],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    rendererRef.current = new CompositionRenderer(rendererStateRef.current, {
      canvas,
      contextAttributes: PREVIEW_CONTEXT_ATTRIBUTES,
      frameAnalysis: frameAnalysisRef.current,
    });

    return () => {
      if (renderRequestRef.current) {
        window.cancelAnimationFrame(renderRequestRef.current);
      }
      rendererRef.current?.destroy();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    rendererRef.current?.update(rendererState);
    // A paused preview only redraws on request, so edits such as effect or
    // layer FX bypasses would otherwise not show until the playhead moves.
    // Edits such as one to a layer clip's source clip also move its media's
    // time at the playhead, so seek there too; the new frame redraws again.
    if (!isPlayingRef.current) {
      rendererRef.current?.syncPlayback(readPlaybackState());
      scheduleDrawRef.current();
    }
  }, [readPlaybackState, rendererState]);

  useEffect(() => {
    if (isPlaying) {
      return;
    }

    scheduleDraw();
  }, [isPlaying, scheduleDraw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !rendererRef.current) {
      return;
    }

    const render = () => {
      const renderer = rendererRef.current;
      if (!canvasRef.current || !renderer) {
        return;
      }

      const pixelRatio = previewPixelRatio();
      if (!isPlaying) {
        drawCurrentFrame(pixelRatio);
        return;
      }

      // Playback only moves the live playhead; the same frame's active clips
      // keep the media in sync with it and draw it.
      const playback = readPlaybackState();
      renderer.renderPreviewFrame(playback.playheadQ, pixelRatio, true, {
        ...playback,
        isPlaying,
      });
    };

    render();
    // Each playback frame draws once usePlayback has moved the playhead for
    // it. A frame callback of this child's own would run before the
    // parent's, a frame behind: on a slow device, far enough behind that the
    // audio mix re-seeks its media (#1192).
    return isPlaying ? playheadSignal.subscribe(render) : undefined;
  }, [
    drawCurrentFrame,
    isPlaying,
    playheadSignal,
    previewPixelRatio,
    readPlaybackState,
  ]);

  // While paused, seeks and drag-scrubbing move the live playhead.
  usePausedPlayheadFollow(playheadSignal, isPlaying, () => {
    const playback = readPlaybackState();
    rendererRef.current?.renderPreviewFrame(
      playback.playheadQ,
      previewPixelRatio(),
      false,
      playback,
    );
  });

  useEffect(() => {
    return rendererRef.current?.addVideoFrameReadyListeners(scheduleDraw);
  }, [scheduleDraw]);

  // A paused preview redraws once an image, font or Custom shape SVG loads.
  useEffect(() => subscribeFrameAssets(redrawIfPaused), [redrawIfPaused]);

  // The playback loop syncs every frame while playing.
  useEffect(() => {
    void [isAudibleScrubbing, isContinuousScrubbing, isScrubbing];
    if (!isPlaying) {
      rendererRef.current?.syncPlayback(readPlaybackState());
    }
  }, [
    isAudibleScrubbing,
    isContinuousScrubbing,
    isPlaying,
    isScrubbing,
    readPlaybackState,
  ]);

  return (
    <div className="composition-player">
      <canvas className="composition-player__canvas" ref={canvasRef} />
    </div>
  );
});
