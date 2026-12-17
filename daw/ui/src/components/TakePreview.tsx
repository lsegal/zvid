import { useEffect, useRef, useState } from "react";
import { formatDuration, formatTakeDate } from "../format.ts";
import type { TakeInfo } from "../ipc/types.ts";
import { Close, Pause, Play } from "./icons.tsx";
import { StatusDot } from "./Status.tsx";
import { HostFrames, type LoadFrame } from "./TakeHostFrames.tsx";
import { TakeVideo } from "./TakeVideo.tsx";
import { useTakePlayback } from "./useTakePlayback.ts";

type Props = {
  take: TakeInfo;
  /** The take's file, played by the webview when it can decode it. */
  src: string;
  /** A host-decoded frame `offsetSec` into the file, as an object URL. */
  loadFrame: LoadFrame;
  onClose: () => void;
};

/**
 * Plays one take in a modal, limited to the take's range of its file. When
 * the webview can't decode the take, the host decodes frames instead.
 */
export function TakePreview({ take, src, loadFrame, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const start = take.fileOffsetSec;
  const duration = take.durationSec;
  const date = formatTakeDate(take.createdAt);
  const {
    video,
    source,
    playing,
    setPlaying,
    position,
    setPosition,
    toggle,
    switchToHostFrames,
    seek,
  } = useTakePlayback(start, duration);

  useEffect(() => {
    // Unmounting takes the dialog out of the top layer; closing it here
    // would fire `close` and dismiss a remounted preview.
    if (dialog.current?.open) return;
    dialog.current?.showModal();
    // The main action takes focus rather than the first button, Close.
    playButton.current?.focus();
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog natively; the click is for the backdrop
    <dialog
      ref={dialog}
      className="take-preview"
      aria-labelledby="take-preview-title"
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog itself.
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="take-preview-body">
        <header className="take-preview-header">
          <h2 id="take-preview-title">Take from {date}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close preview"
            onClick={() => dialog.current?.close()}
          >
            <Close />
          </button>
        </header>
        <div className="take-preview-media">
          {failure ? (
            <p className="take-preview-message" role="alert">
              <StatusDot tone="warning" />
              {failure}
            </p>
          ) : source === "video" ? (
            <TakeVideo
              video={video}
              src={src}
              start={start}
              duration={duration}
              onPlayingChange={setPlaying}
              onPosition={setPosition}
              onNeedsHostFrames={switchToHostFrames}
              onFailure={setFailure}
            />
          ) : (
            <HostFrames
              positionSec={start + position}
              loadFrame={loadFrame}
              onError={(message) => setFailure(message)}
            />
          )}
        </div>
        <div className="take-preview-controls">
          <button
            ref={playButton}
            type="button"
            className="icon-button"
            aria-label={playing ? "Pause" : "Play"}
            aria-disabled={failure !== null}
            onClick={() => {
              if (failure === null) toggle();
            }}
          >
            {playing ? <Pause /> : <Play />}
          </button>
          <input
            type="range"
            className="take-preview-seek"
            aria-label="Playhead"
            min={0}
            max={duration}
            step={0.01}
            value={position}
            disabled={failure !== null}
            onChange={(event) => seek(Number(event.currentTarget.value))}
          />
          <span className="mono take-preview-time">
            {formatDuration(position)} / {formatDuration(duration)}
          </span>
        </div>
      </div>
    </dialog>
  );
}
