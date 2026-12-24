import {
  decodeWaveformPeaks,
  type WaveformPeaksResult,
} from "./waveform-peaks";

export type WaveformPeaksRequest = { id: number; blob: Blob };

type ResultResponse = { id: number; result: WaveformPeaksResult };
type ErrorResponse = { id: number; error: string };
export type WaveformPeaksResponse = ResultResponse | ErrorResponse;

self.onmessage = async (event: MessageEvent<WaveformPeaksRequest>) => {
  const { id, blob } = event.data;
  try {
    const result = await decodeWaveformPeaks(blob);
    const transfer =
      result.status === "ready"
        ? [result.peaks.min.buffer, result.peaks.max.buffer]
        : [];
    self.postMessage({ id, result } satisfies WaveformPeaksResponse, {
      transfer,
    });
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    } satisfies WaveformPeaksResponse);
  }
};
