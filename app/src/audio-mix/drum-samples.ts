// The Drum Rack's samples: each fetched and decoded the first time a clip
// plays its pad, once per URL and sample rate, and averaged to mono.

// Decoded samples, by sample rate and URL. A failed read is forgotten, so
// the next render tries again.
const decoded = new Map<
  string,
  Promise<Float32Array<ArrayBuffer> | undefined>
>();

// `buffer`'s channels averaged into one.
function downmix(buffer: AudioBuffer) {
  const out = new Float32Array(buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < out.length; index++) {
      out[index] += data[index] / buffer.numberOfChannels;
    }
  }
  return out;
}

async function decodeSample(url: string, sampleRate: number) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`The sample could not be read (${response.status}).`);
  }
  const data = await response.arrayBuffer();
  // Decoding on a context at `sampleRate` resamples to it.
  const context = new OfflineAudioContext(1, 1, sampleRate);
  return downmix(await context.decodeAudioData(data));
}

/**
 * The sample at `url`, mono at `sampleRate`, fetched and decoded the first
 * time it is asked for; undefined when it can't be read.
 */
export function loadDrumSample(url: string, sampleRate: number) {
  const key = `${sampleRate}:${url}`;
  let entry = decoded.get(key);
  if (!entry) {
    entry = decodeSample(url, sampleRate).catch((error: unknown) => {
      decoded.delete(key);
      console.warn("[zvid] Could not load drum sample.", {
        url,
        message: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    });
    decoded.set(key, entry);
  }
  return entry;
}
