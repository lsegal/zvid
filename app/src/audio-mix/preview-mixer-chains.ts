// The chain worklet nodes of a preview mix that runs its chains (see
// preview-mixer.ts): the master chain, a chain per track bus, and the clip
// chains its voices play through, with the clip voices routed into them.
import type { AudioChainSettings } from "./chain.ts";
import {
  type ChainMessage,
  type ChainReport,
  type ChainTransport,
  createChainNode,
  nextTransport,
  postChainMessage,
  timelineAt,
} from "./chain-node.ts";
import { type AudioMixTiming, audioMixTempo } from "./mix.ts";
import type { DecodedClipVoice } from "./preview-buffer-voice.ts";
import { setSmoothly } from "./preview-graph.ts";
import type { Player } from "./preview-player.ts";
import type { AudioProcessorRegistry } from "./processor.ts";
import type { AudioMix, AudioMixClip } from "./resolve.ts";
import { hasProcessingStages, steadyGainAmplitude } from "./stages.ts";
import {
  receiveTransientReport,
  watchedTransients,
} from "./transient-monitor.ts";
import type { PlaybackLoop } from "./voice-window.ts";

// How long past its tail a clip chain no longer needed waits to be dropped,
// so its last stage crossfade and Gain ramps finish first.
const RETIRE_MARGIN_SECONDS = 0.1;

// How long a mix of `timing` keeps sounding past its clips, through its
// chains' tails and latency, at `sampleRate`; 0 without a timing.
export function mixTailSeconds(timing: AudioMixTiming | null, sampleRate = 1) {
  return timing ? timing.tailSeconds + timing.latencyFrames / sampleRate : 0;
}

// The chain worklet's module, loaded into the mix's context the first time
// a mix needs its chains, which calls `onSettled` once it has loaded or
// failed to.
export class ChainWorklet {
  private state: "idle" | "loading" | "ready" | "failed" = "idle";
  private readonly url: string | undefined;
  private readonly onSettled: () => void;

  constructor(url: string | undefined, onSettled: () => void) {
    this.url = url;
    this.onSettled = onSettled;
  }

  get loading() {
    return this.state === "loading";
  }

  // Whether a mix that `needsChains` runs them now: once the worklet has
  // loaded, which this starts in `context`, once there is one, the first
  // time.
  runs(needsChains: boolean, context: AudioContext | undefined) {
    const wantsChains = needsChains && this.state !== "failed";
    if (wantsChains && this.state === "idle" && context) {
      this.load(context);
    }
    return wantsChains && this.state === "ready";
  }

  private load(context: AudioContext) {
    if (!this.url || !context.audioWorklet) {
      this.state = "failed";
      return;
    }
    this.state = "loading";
    context.audioWorklet.addModule(this.url).then(
      () => {
        this.state = "ready";
        this.onSettled();
      },
      (error) => {
        console.warn("The preview plays audio without its effects.", error);
        this.state = "failed";
        this.onSettled();
      },
    );
  }
}

// A clip's voice in the preview mix.
export type MixVoice = {
  url: string;
  // Its media element, or for a clip read other than forwards, its decoded
  // buffer.
  player: Player | null;
  decoded: DecodedClipVoice | null;
  gain: GainNode;
  // Its clip chain, when the mix runs in the worklet and its clip needs one.
  chain: AudioWorkletNode | null;
  // The audio clock time its chain, no longer needed, has faded out and
  // drained, when it is dropped.
  retireAt: number | null;
};

// What the chains read of the mixer: its mix, the mix's timing and its
// voices' clip chains.
export type MixChainsSource = {
  mix: () => AudioMix;
  timing: () => AudioMixTiming | null;
  voiceChains: () => readonly AudioWorkletNode[];
};

export class MixChains {
  readonly master: AudioWorkletNode;
  private readonly buses = new Map<string, AudioWorkletNode>();
  // Each chain node's settings as last posted, to skip repeats.
  private readonly posted = new WeakMap<AudioWorkletNode, string>();
  // Where the chains were last told the timeline is.
  private transport: ChainTransport | null = null;
  private readonly context: AudioContext;
  private readonly registry: AudioProcessorRegistry;
  private readonly source: MixChainsSource;

  // Makes the master chain, feeding `output`.
  constructor(
    context: AudioContext,
    registry: AudioProcessorRegistry,
    source: MixChainsSource,
    output: AudioNode,
  ) {
    this.context = context;
    this.registry = registry;
    this.source = source;
    this.master = this.node(this.masterSettings());
    this.master.connect(output);
  }

  // Posts `message` to every chain: the master's, the buses' and the
  // voices'.
  broadcast(message: ChainMessage) {
    postChainMessage(this.master, message);
    for (const node of this.buses.values()) {
      postChainMessage(node, message);
    }
    for (const node of this.source.voiceChains()) {
      postChainMessage(node, message);
    }
  }

  // Tells the chains where the timeline is when that changes: on play,
  // pause or drift. A seek also resets them.
  syncTransport(now: number, playing: boolean, loop?: PlaybackLoop) {
    const next = nextTransport(
      this.transport,
      this.context.currentTime,
      now,
      playing,
      loop,
    );
    if (!next) {
      return;
    }
    if (next.reset) {
      this.broadcast({ type: "reset" });
    }
    this.transport = next.transport;
    this.broadcast({ type: "transport", ...this.transport });
  }

  // Tells the chains the timeline has stopped where it is.
  pause() {
    if (this.transport) {
      this.syncTransport(
        timelineAt(this.transport, this.context.currentTime),
        false,
      );
    }
  }

  disconnect() {
    for (const bus of this.buses.values()) {
      bus.disconnect();
    }
    this.master.disconnect();
  }

  // How late the mix comes out of its chains.
  latencySeconds() {
    const timing = this.source.timing();
    return timing ? timing.latencyFrames / this.context.sampleRate : 0;
  }

  // The longest any clip keeps sounding past its end through the chains.
  tailSeconds() {
    return this.source.timing()?.tailSeconds ?? 0;
  }

  // Configures the master and bus chains for the mix, dropping buses it no
  // longer has.
  configureAll() {
    this.configure(this.master, this.masterSettings());
    const busIds = new Set(this.source.mix().buses.map((bus) => bus.id));
    for (const [busId, node] of this.buses) {
      if (busIds.has(busId)) {
        this.configure(node, this.busSettings(busId));
      } else {
        node.disconnect();
        this.buses.delete(busId);
      }
    }
  }

  // Routes a new voice's `gain` for `clip`: through a chain of its own when
  // it needs one, which it returns, else straight to its bus.
  connectVoice(gain: GainNode, clip: AudioMixClip) {
    if (!this.clipNeedsChain(clip)) {
      gain.gain.value = this.directAmplitude(clip);
      gain.connect(this.bus(clip.busId));
      return null;
    }
    const chain = this.node(this.clipSettings(clip));
    gain.connect(chain);
    chain.connect(this.bus(clip.busId));
    return chain;
  }

  // Applies `clip`'s edit to its voice: a chain it no longer needs is
  // dropped once the old mix's tail, `tail` seconds, has passed.
  retune(voice: MixVoice, clip: AudioMixClip, tail: number) {
    if (voice.chain) {
      this.configure(voice.chain, this.clipSettings(clip));
      voice.retireAt = this.clipNeedsChain(clip)
        ? null
        : (voice.retireAt ??
          this.context.currentTime + tail + RETIRE_MARGIN_SECONDS);
    } else if (this.clipNeedsChain(clip)) {
      this.insertChain(voice, clip);
    } else {
      setSmoothly(voice.gain.gain, this.directAmplitude(clip), this.context);
    }
  }

  // Whether `voice`'s chain, no longer needed, has drained.
  retireDue(voice: MixVoice) {
    return (
      voice.retireAt !== null && this.context.currentTime >= voice.retireAt
    );
  }

  // Routes `voice` straight to its bus once its chain, now steady Gain
  // alone, has drained.
  dropChain(voice: MixVoice, clip: AudioMixClip) {
    voice.gain.disconnect();
    voice.chain?.disconnect();
    voice.chain = null;
    voice.retireAt = null;
    voice.gain.gain.cancelScheduledValues?.(this.context.currentTime);
    voice.gain.gain.value = this.directAmplitude(clip);
    voice.gain.connect(this.bus(clip.busId));
  }

  // Routes `voice` through a new chain for `clip`. The chain starts with
  // the stages that do more than Gain bypassed, so it sounds as the
  // GainNode did, then crossfades them in.
  private insertChain(voice: MixVoice, clip: AudioMixClip) {
    const settings = this.clipSettings(clip);
    const chain = this.node({
      ...settings,
      stages: settings.stages.map((stage) =>
        hasProcessingStages(this.registry, [stage])
          ? { ...stage, enabled: false }
          : stage,
      ),
    });
    this.configure(chain, settings);
    voice.gain.disconnect();
    voice.gain.gain.cancelScheduledValues?.(this.context.currentTime);
    voice.gain.gain.value = 1;
    voice.gain.connect(chain);
    chain.connect(this.bus(clip.busId));
    voice.chain = chain;
    voice.retireAt = null;
  }

  // Whether `clip` needs its own chain: its stack does more than steady
  // Gain, or its path is delayed to line up with slower ones.
  private clipNeedsChain(clip: AudioMixClip) {
    return (
      hasProcessingStages(this.registry, clip.stages) ||
      this.clipSettings(clip).delayFrames > 0
    );
  }

  // The amplitude `clip`'s chain would apply, as its GainNode does in its
  // place; silent without a Gain on its path.
  private directAmplitude(clip: AudioMixClip) {
    return clip.hasGain ? steadyGainAmplitude(this.registry, clip.stages) : 0;
  }

  // A chain node starting with `settings` at the current transport.
  private node(settings: AudioChainSettings) {
    const { transport } = this;
    const node = createChainNode(this.context, {
      settings,
      tempo: audioMixTempo(this.source.mix()),
      ...(transport ? { transport } : {}),
      watch: watchedTransients(),
    });
    node.port.onmessage = (event: MessageEvent<ChainReport>) => {
      receiveTransientReport(event.data);
    };
    this.posted.set(node, JSON.stringify(settings));
    return node;
  }

  private configure(node: AudioWorkletNode, settings: AudioChainSettings) {
    const key = JSON.stringify(settings);
    if (this.posted.get(node) === key) {
      return;
    }
    this.posted.set(node, key);
    postChainMessage(node, {
      type: "configure",
      settings,
      tempo: audioMixTempo(this.source.mix()),
    });
  }

  private bus(busId: string) {
    let node = this.buses.get(busId);
    if (!node) {
      node = this.node(this.busSettings(busId));
      node.connect(this.master);
      this.buses.set(busId, node);
    }
    return node;
  }

  private clipSettings(clip: AudioMixClip): AudioChainSettings {
    return {
      stages: clip.stages,
      inputGain: clip.hasGain ? 1 : 0,
      delayFrames: this.source.timing()?.clipDelayFrames.get(clip.id) ?? 0,
    };
  }

  private masterSettings(): AudioChainSettings {
    return { stages: this.source.mix().master, inputGain: 1, delayFrames: 0 };
  }

  private busSettings(busId: string): AudioChainSettings {
    const bus = this.source
      .mix()
      .buses.find((candidate) => candidate.id === busId);
    return { stages: bus?.stages ?? [], inputGain: 1, delayFrames: 0 };
  }
}
