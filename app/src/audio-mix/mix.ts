// The audio mix itself: each contributing clip's media through its own
// chain, summed into its track's bus chain, summed into the master chain,
// then a soft limiter (see resolve.ts). Export and the offline audio bands
// render it here from decoded samples, block by block; the preview builds
// the same graph in Web Audio (see preview-mixer.ts), running the same
// chains in a worklet and the same limiter curve, so the two agree.
import {
  AudioChain,
  BLOCK_FRAMES,
  chainLatencyFrames,
  chainTailSeconds,
  createBuffers,
} from "./chain.ts";
import { ClipReader } from "./clip-reader.ts";
import type {
  AudioProcessorRegistry,
  AudioStage,
  AudioTempo,
} from "./processor.ts";
import { AUDIO_PROCESSORS } from "./processors.ts";
import type { AudioMix } from "./resolve.ts";

export {
  type ClipMediaTime,
  ClipReader,
  clipMediaTimeAt,
  clipReadSeconds,
} from "./clip-reader.ts";

// Below the knee the limiter passes the mix through untouched. Above it, the
// mix bends smoothly towards full scale (0 dBFS) and never exceeds it.
export const LIMITER_KNEE = 0.9;

// The Web Audio limiter scales its input by 1 / headroom so a WaveShaper,
// whose curve spans −1..1, sees mixes up to this many times full scale.
export const LIMITER_HEADROOM = 8;
export const LIMITER_CURVE_POINTS = 8193;

export function softLimit(sample: number) {
  const magnitude = Math.abs(sample);
  if (magnitude <= LIMITER_KNEE) {
    return sample;
  }
  const room = 1 - LIMITER_KNEE;
  return (
    Math.sign(sample) *
    (LIMITER_KNEE + room * Math.tanh((magnitude - LIMITER_KNEE) / room))
  );
}

// The WaveShaper curve for an input scaled by 1 / LIMITER_HEADROOM.
export function limiterCurve(points = LIMITER_CURVE_POINTS) {
  const curve = new Float32Array(points);
  for (let index = 0; index < points; index++) {
    const input = (index / (points - 1)) * 2 - 1;
    curve[index] = softLimit(input * LIMITER_HEADROOM);
  }
  return curve;
}

export type DecodedAudio = {
  sampleRate: number;
  channels: Float32Array[];
};

export type AudioMixRenderOptions = {
  sampleRate: number;
  numberOfChannels: number;
  // The timeline second the first sample is at.
  startSeconds: number;
  // Samples per channel.
  length: number;
};

export function audioMixTempo(mix: AudioMix): AudioTempo {
  return { bpm: mix.bpm, signature: mix.signature };
}

// How the mix's paths line up: each clip's chain is delayed so every clip
// reaches the master as late as the slowest path (a clip's chain and its
// bus's), and the whole mix comes out `latencyFrames` late, master
// included.
export type AudioMixTiming = {
  clipDelayFrames: ReadonlyMap<string, number>;
  latencyFrames: number;
  // The longest any clip keeps sounding past its end, through its chain,
  // its bus's and the master's.
  tailSeconds: number;
};

export function audioMixTiming(
  mix: AudioMix,
  sampleRate: number,
  registry: AudioProcessorRegistry = AUDIO_PROCESSORS,
): AudioMixTiming {
  const tempo = audioMixTempo(mix);
  const latency = (stages: readonly AudioStage[]) =>
    chainLatencyFrames(registry, stages, sampleRate);
  const tail = (stages: readonly AudioStage[]) =>
    chainTailSeconds(registry, stages, tempo);
  const busById = new Map(mix.buses.map((bus) => [bus.id, bus]));
  const paths = mix.clips.map((clip) => {
    const bus = busById.get(clip.busId)?.stages ?? [];
    return {
      clip,
      latency: latency(clip.stages) + latency(bus),
      tail: tail(clip.stages) + tail(bus),
    };
  });
  const slowest = Math.max(0, ...paths.map((path) => path.latency));
  return {
    clipDelayFrames: new Map(
      paths.map((path) => [path.clip.id, slowest - path.latency]),
    ),
    latencyFrames: slowest + latency(mix.master),
    tailSeconds:
      Math.max(0, ...paths.map((path) => path.tail)) + tail(mix.master),
  };
}

function addInto(
  target: Float32Array[],
  source: readonly Float32Array[],
  frames: number,
) {
  for (let channel = 0; channel < target.length; channel++) {
    const to = target[channel];
    const from = source[channel];
    for (let index = 0; index < frames; index++) {
      to[index] += from[index];
    }
  }
}

function clearBuffers(buffers: Float32Array[]) {
  for (const buffer of buffers) {
    buffer.fill(0);
  }
}

// Renders `mix` from its clips' decoded media: every clip through its
// chain, summed into its bus's chain, summed into the master chain, then
// the limiter. Clips whose media is missing, or whose amplitude is 0, add
// nothing. It starts early enough for tails from before `startSeconds` to
// ring into the range, and compensates the mix's latency, so the range
// sounds as it does when played through.
export function renderAudioMix(
  mix: AudioMix,
  mediaById: ReadonlyMap<string, DecodedAudio>,
  options: AudioMixRenderOptions,
  registry: AudioProcessorRegistry = AUDIO_PROCESSORS,
) {
  const { sampleRate, numberOfChannels: channels, length } = options;
  const output = createBuffers(channels, length);
  const timing = audioMixTiming(mix, sampleRate, registry);
  const tempo = audioMixTempo(mix);
  const preRoll = Math.max(
    0,
    Math.min(
      Math.floor(options.startSeconds * sampleRate),
      Math.ceil(timing.tailSeconds * sampleRate) + timing.latencyFrames,
    ),
  );
  const originSeconds = options.startSeconds - preRoll / sampleRate;
  const skip = preRoll + timing.latencyFrames;
  const total = skip + length;
  const chainOf = (stages: AudioStage[], inputGain = 1, delayFrames = 0) => {
    const chain = new AudioChain(registry, sampleRate, channels);
    chain.configure({ stages, inputGain, delayFrames }, tempo);
    return chain;
  };

  const buses = new Map(
    mix.buses.map((bus) => [
      bus.id,
      {
        chain: chainOf(bus.stages),
        input: createBuffers(channels, BLOCK_FRAMES),
      },
    ]),
  );
  const voices = mix.clips.flatMap((clip) => {
    const media = mediaById.get(clip.mediaId);
    const bus = buses.get(clip.busId);
    if (!media || !bus || !(clip.amplitude > 0)) {
      return [];
    }
    const chain = chainOf(
      clip.stages,
      clip.hasGain ? 1 : 0,
      timing.clipDelayFrames.get(clip.id),
    );
    const reader = new ClipReader(
      clip,
      media,
      mix.bpm,
      sampleRate,
      originSeconds,
      registry,
    );
    return [{ chain, reader, bus }];
  });
  const master = chainOf(mix.master);
  const voiceInput = createBuffers(channels, BLOCK_FRAMES);
  const chainOutput = createBuffers(channels, BLOCK_FRAMES);
  const masterInput = createBuffers(channels, BLOCK_FRAMES);
  const masterOutput = createBuffers(channels, BLOCK_FRAMES);

  for (let block = 0; block < total; block += BLOCK_FRAMES) {
    const frames = Math.min(BLOCK_FRAMES, total - block);
    const timeSeconds = originSeconds + block / sampleRate;
    for (const bus of buses.values()) {
      clearBuffers(bus.input);
    }
    for (const { chain, reader, bus } of voices) {
      if (
        block + frames <= reader.firstFrame ||
        block >= reader.endFrame + chain.tailFrames
      ) {
        continue;
      }
      reader.read(voiceInput, block, frames);
      chain.process(voiceInput, chainOutput, frames, timeSeconds);
      addInto(bus.input, chainOutput, frames);
    }
    clearBuffers(masterInput);
    for (const bus of buses.values()) {
      bus.chain.process(bus.input, chainOutput, frames, timeSeconds);
      addInto(masterInput, chainOutput, frames);
    }
    master.process(masterInput, masterOutput, frames, timeSeconds);
    for (let channel = 0; channel < channels; channel++) {
      const from = masterOutput[channel];
      const to = output[channel];
      for (let index = Math.max(0, skip - block); index < frames; index++) {
        to[block + index - skip] = softLimit(from[index]);
      }
    }
  }
  return output;
}

// Whether any clip in `mix` can make a sound.
export function isAudibleMix(mix: AudioMix) {
  return (
    mix.masterAmplitude > 0 && mix.clips.some((clip) => clip.amplitude > 0)
  );
}

// The timeline second the last clip in `mix` ends at.
export function audioMixEndSeconds(mix: AudioMix) {
  return mix.clips.reduce(
    (end, clip) => Math.max(end, clip.startSeconds + clip.durationSeconds),
    0,
  );
}
