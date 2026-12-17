import { useEffect, useRef, useState } from "react";
import { frameFailureIsFatal } from "../playback.ts";
import { Spinner } from "./Status.tsx";

/** A host-decoded frame `offsetSec` into the file, as an object URL. */
export type LoadFrame = (
  offsetSec: number,
  signal: AbortSignal,
) => Promise<string>;

/**
 * Shows the host-decoded frame nearest `positionSec`, asking for the next
 * one as soon as the last has arrived.
 */
export function HostFrames({
  positionSec,
  loadFrame,
  onError,
}: {
  positionSec: number;
  loadFrame: LoadFrame;
  onError: (message: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const wanted = useRef(positionSec);
  wanted.current = positionSec;
  const callbacks = useRef({ loadFrame, onError });
  callbacks.current = { loadFrame, onError };

  useEffect(() => {
    const controller = new AbortController();
    let shown: string | null = null;
    let loaded: number | null = null;
    let failures = 0;
    const idle = () => new Promise((resolve) => setTimeout(resolve, 16));
    void (async () => {
      while (!controller.signal.aborted) {
        const at = wanted.current;
        if (at === loaded) {
          await idle();
          continue;
        }
        try {
          const next = await callbacks.current.loadFrame(at, controller.signal);
          if (controller.signal.aborted) {
            URL.revokeObjectURL(next);
            return;
          }
          if (shown) URL.revokeObjectURL(shown);
          shown = next;
          loaded = at;
          failures = 0;
          setUrl(next);
        } catch (error) {
          if (controller.signal.aborted) return;
          // Keep showing the last frame past one that won't decode.
          loaded = at;
          failures += 1;
          if (shown && !frameFailureIsFatal(error, failures)) continue;
          callbacks.current.onError(
            error instanceof Error
              ? `This take couldn't be decoded: ${error.message}`
              : "This take couldn't be decoded.",
          );
          return;
        }
      }
    })();
    return () => {
      controller.abort();
      if (shown) URL.revokeObjectURL(shown);
    };
  }, []);

  return url ? (
    <img className="take-preview-video" src={url} alt="" />
  ) : (
    <p className="take-preview-message">
      <Spinner />
      Loading take…
    </p>
  );
}
