import {
  MusicalNoteIcon,
  PowerIcon,
  SpeakerWaveIcon,
} from "@heroicons/react/24/solid";
import type { FxDevice } from "../../fx-stack";
import { MotionIcon } from "../MotionIcon";
import type { FxChainProps } from "./FxChain";
import { useKeyMapControls } from "./key-map-context";

// The device's power button, which bypasses or enables it.
export function DevicePowerButton({
  device,
  onSetEnabled,
}: {
  device: FxDevice;
  onSetEnabled: FxChainProps["onSetEnabled"];
}) {
  const keyMap = useKeyMapControls();
  const powerLabel = `${device.enabled ? "Bypass" : "Enable"} ${device.name}`;
  return (
    <button
      aria-label={powerLabel}
      aria-pressed={device.enabled}
      className="fx-device-panel__power"
      data-fx-no-drag
      onClick={() => onSetEnabled(device, !device.enabled)}
      title={powerLabel}
      type="button"
      {...keyMap.buttonProps({ kind: "power", effectId: device.id })}
    >
      <PowerIcon aria-hidden="true" />
    </button>
  );
}

// Video effects carry Animation and audio effects Modulation. Layout,
// Reverse, and effects the app doesn't know, have neither.
function deviceModifier(
  device: FxDevice,
  onSetAnimationEnabled: FxChainProps["onSetAnimationEnabled"],
  onSetModulationEnabled: FxChainProps["onSetModulationEnabled"],
) {
  if (device.supportsAnimation) {
    return {
      name: "Animation",
      on: device.animation?.enabled === true,
      setEnabled: onSetAnimationEnabled,
    };
  }
  if (device.supportsModulation) {
    return {
      name: "Modulation",
      on: device.modulation?.enabled === true,
      setEnabled: onSetModulationEnabled,
    };
  }
  return undefined;
}

// Turns the device's Animation or Modulation on or off, if it has either.
export function DeviceModifierToggle({
  device,
  onSetAnimationEnabled,
  onSetModulationEnabled,
}: {
  device: FxDevice;
  onSetAnimationEnabled?: FxChainProps["onSetAnimationEnabled"];
  onSetModulationEnabled?: FxChainProps["onSetModulationEnabled"];
}) {
  const keyMap = useKeyMapControls();
  const modifier = deviceModifier(
    device,
    onSetAnimationEnabled,
    onSetModulationEnabled,
  );
  if (!modifier) {
    return null;
  }
  const modifierLabel = `Turn ${modifier.name} ${modifier.on ? "Off" : "On"} for ${device.name}`;
  return (
    <button
      aria-label={modifierLabel}
      aria-pressed={modifier.on}
      className="fx-device-panel__animate"
      data-fx-no-drag
      onClick={() => modifier.setEnabled?.(device, !modifier.on)}
      title={modifierLabel}
      type="button"
      {...keyMap.buttonProps({ kind: "modifier", effectId: device.id })}
    >
      <MotionIcon />
    </button>
  );
}

const DOMAIN_LABELS: Record<string, string> = {
  audio: "Audio effect",
  midi: "MIDI effect",
};

// Tells audio devices, such as Gain, and MIDI ones, such as Synth, from
// the video ones beside them.
export function DeviceDomainBadge({ device }: { device: FxDevice }) {
  const domainLabel = DOMAIN_LABELS[device.domain];
  if (!domainLabel) {
    return null;
  }
  return (
    <span
      aria-label={domainLabel}
      className="fx-device-panel__audio"
      role="img"
      title={domainLabel}
    >
      {device.domain === "midi" ? (
        <MusicalNoteIcon aria-hidden="true" />
      ) : (
        <SpeakerWaveIcon aria-hidden="true" />
      )}
    </span>
  );
}
