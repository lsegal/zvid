// Where one knob of an FX device is under each moving mode, for
// fx-live-values.ts: Modulation's LFO and Transient swing, and Animation's
// Clip, LFO and Reactive modes resolved as the compositor resolves them.

import type { AudioStageModulation } from "./audio-mix/modulation.ts";
import { lfoSwing, modulatedValue } from "./audio-mix/modulation.ts";
import { DEFAULT_TIME_SIGNATURE } from "./audio-mix/processor.ts";
import type { AnimatedParameter } from "./fx-animation.ts";
import { resolveClipAnimatedParameters } from "./fx-animation-clip.ts";
import {
  DEFAULT_REACTIVE_RANGE_SCALE,
  reactiveOffset,
} from "./fx-animation-impulse.ts";
import { resolveLfoParameters } from "./fx-animation-lfo.ts";
import { resolveReactiveParameters } from "./fx-animation-reactive.ts";
import type { LiveDevice, LiveDriver, LiveTime } from "./fx-live-values.ts";

// Where Modulation moves the knob `key` set at `base`, or undefined when it
// doesn't move that knob.
export function modulatedKnobValue(
  deviceId: string,
  modulation: AudioStageModulation,
  key: string,
  base: number,
  at: LiveTime,
): number | undefined {
  const parameter = modulation.parameters.find((knob) => knob.key === key);
  if (!parameter) {
    return undefined;
  }
  const swing =
    modulation.mode === "lfo"
      ? lfoSwing(modulation, deviceId, key, at.time, {
          bpm: at.bpm,
          signature: at.signature ?? DEFAULT_TIME_SIGNATURE,
        })
      : at.transient
        ? reactiveOffset(deviceId, key, at.transient.hit) *
          at.transient.level *
          DEFAULT_REACTIVE_RANGE_SCALE
        : 0;
  return modulatedValue(base, swing, parameter);
}

type AnimatedEffect = Parameters<typeof resolveLfoParameters>[0];

// Clip mode's parameters at `at`, or `parameters` as set outside the clip
// it animates.
function clipParameters(
  effect: AnimatedEffect,
  parameters: AnimatedParameter[],
  at: LiveTime,
): AnimatedParameter[] {
  const span = at.clipSpan;
  const elapsedSeconds = span ? at.time - span.startSeconds : -1;
  if (!span || elapsedSeconds < 0 || elapsedSeconds >= span.durationSeconds) {
    return parameters;
  }
  return resolveClipAnimatedParameters(
    effect,
    {
      clipId: "",
      laneId: "",
      progress: elapsedSeconds / span.durationSeconds,
      elapsedSeconds,
      durationSeconds: span.durationSeconds,
      sessionEdges: span.sessionEdges,
    },
    { playheadQ: 0, bpm: at.bpm, fps: at.fps },
  );
}

// The parameters Animation's `driver` mode resolves at `at`.
function animatedParameters(
  device: LiveDevice,
  driver: LiveDriver,
  parameters: AnimatedParameter[],
  at: LiveTime,
): AnimatedParameter[] {
  const effect = {
    id: device.id,
    effectName: device.effectName,
    parameters,
    animation: device.animation,
  };
  const { lfo, reactive } = device.animation ?? {};
  if (driver.kind === "clip") {
    return clipParameters(effect, parameters, at);
  }
  if (driver.kind === "lfo" && lfo) {
    return resolveLfoParameters(effect, lfo, {
      time: at.time,
      bpm: at.bpm,
      signature: at.signature,
    });
  }
  if (driver.kind === "reactive" && reactive) {
    return resolveReactiveParameters(effect, reactive, {
      time: at.time,
      fps: at.fps,
      onsets: at.onsets ?? [],
    });
  }
  return parameters;
}

// Where Animation's `driver` mode moves the knob `key` at `at`.
export function animatedKnobValue(
  device: LiveDevice,
  driver: LiveDriver,
  parameters: AnimatedParameter[],
  key: string,
  at: LiveTime,
): number {
  const resolved = animatedParameters(device, driver, parameters, at);
  const moved = resolved.find((parameter) => parameter.key === key);
  return moved?.numericValue ?? Number.parseFloat(moved?.value ?? "");
}
