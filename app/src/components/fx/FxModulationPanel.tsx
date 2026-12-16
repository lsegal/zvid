import {
  createDefaultModulation,
  type EffectModulation,
  getModulatableParameters,
  MIDI_MODULATION_MODE_LABELS,
  MODULATION_MODE_LABELS,
  MODULATION_MODES,
} from "../../fx-modulation-defaults";
import type { FxDevice } from "../../fx-stack";
import {
  FxAnimationSegmented,
  FxLfoControls,
  FxReactiveControls,
} from "./FxAnimationPanel";
import type { FxChainProps } from "./FxChain";
import { FxModulationGraph } from "./FxModulationGraph";
import { FxSectionFrame } from "./FxSectionFrame";
import type { FxEditMode } from "./types";

type FxModulationPanelProps = {
  device: FxDevice;
  modulation: EffectModulation;
  collapsed: boolean;
  // Dims the section along with its bypassed device.
  bypassed: boolean;
  onToggleCollapsed: () => void;
  onSetModulation?: FxChainProps["onSetModulation"];
};

// The Modulation section attached to an audio or MIDI device's right edge while its
// Modulation toggle is on: the audio side's Animation section, built the
// same way. Transient moves the knobs on hits as Animation's Reactive mode
// does; LFO moves them over time with Animation's LFO controls.
export function FxModulationPanel({
  device,
  modulation,
  collapsed,
  bypassed,
  onToggleCollapsed,
  onSetModulation,
}: FxModulationPanelProps) {
  return (
    <FxSectionFrame
      bypassed={bypassed}
      collapsed={collapsed}
      device={device}
      graph={<FxModulationGraph device={device} modulation={modulation} />}
      layoutKey={[modulation.mode, modulation.lfo.sync].join()}
      name="Modulation"
      onToggleCollapsed={onToggleCollapsed}
    >
      <FxModulationControls
        device={device}
        modulation={modulation}
        onSetModulation={onSetModulation}
      />
    </FxSectionFrame>
  );
}

// The expanded Modulation section's controls: its Mode, then Transient's
// controls (Animation's Reactive ones) or the LFO's.
function FxModulationControls({
  device,
  modulation,
  onSetModulation,
}: Pick<FxModulationPanelProps, "device" | "modulation" | "onSetModulation">) {
  const defaults = createDefaultModulation(device.effectName);
  const available = getModulatableParameters(device.effectName);
  const set = (next: EffectModulation, mode: FxEditMode = "commit") =>
    onSetModulation?.(device, next, mode);
  const { transient, lfo } = modulation;
  const setTransient = (
    patch: Partial<EffectModulation["transient"]>,
    mode: FxEditMode = "commit",
  ) => set({ ...modulation, transient: { ...transient, ...patch } }, mode);
  const setLfo = (
    patch: Partial<EffectModulation["lfo"]>,
    mode: FxEditMode = "commit",
  ) => set({ ...modulation, lfo: { ...lfo, ...patch } }, mode);

  return (
    <>
      <FxAnimationSegmented
        label="Mode"
        onChange={(mode) => set({ ...modulation, mode })}
        optionLabel={(mode) =>
          (device.domain === "midi"
            ? MIDI_MODULATION_MODE_LABELS
            : MODULATION_MODE_LABELS)[mode]
        }
        options={MODULATION_MODES}
        value={modulation.mode}
      />
      {modulation.mode === "transient" ? (
        <FxReactiveControls
          available={available}
          defaults={defaults?.transient}
          device={device}
          onChange={setTransient}
          reactive={transient}
        />
      ) : (
        <FxLfoControls
          available={available}
          defaults={defaults?.lfo}
          device={device}
          lfo={lfo}
          onChange={setLfo}
        />
      )}
    </>
  );
}
