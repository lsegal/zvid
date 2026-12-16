import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  animationCollapseKey,
  canSelectFxDevice,
  type FxLayerOption,
  modulationCollapseKey,
} from "../../fx-chain";
import type { FxEffectScope } from "../../fx-registry";
import { type FxDevice, isContentEffectName } from "../../fx-stack";
import { FxAnimationPanel } from "./FxAnimationPanel";
import type { FxChainProps } from "./FxChain";
import { FxDevicePanel } from "./FxDevicePanel";
import { FxModulationPanel } from "./FxModulationPanel";

// What every device of the chain shares: the chain's state and handlers.
export type FxChainDeviceContext = Pick<
  FxChainProps,
  | "onSetEnabled"
  | "onSetAnimationEnabled"
  | "onSetAnimation"
  | "onSetModulationEnabled"
  | "onSetModulation"
  | "onSetParameter"
  | "onSelectDevice"
  | "selectedDeviceId"
> & {
  collapsed: ReadonlySet<string>;
  draggingDeviceId: string | undefined;
  layerFxEnabled: boolean;
  clipScope: FxEffectScope;
  layerOptions: Record<FxDevice["group"], readonly FxLayerOption[]>;
  toggleCollapsed: (key: string) => void;
  // Toggles a device's collapse from its strip, unless a drag just ended.
  onStripClick: (device: FxDevice) => void;
  removeDevice: (device: FxDevice) => void;
  onTitleKeyDown: (
    event: ReactKeyboardEvent<HTMLElement>,
    device: FxDevice,
    index: number,
  ) => void;
  onTitlePointerDown: (
    event: ReactPointerEvent<HTMLElement>,
    device: FxDevice,
    index: number,
  ) => void;
  onContextMenu: (
    event: ReactMouseEvent<HTMLElement>,
    device: FxDevice,
    index: number,
  ) => void;
};

// The layer's FX switch turns off its own stack and the clip's, apart
// from the content effects that define a clip; an FX clip applies
// nothing.
function isLayerBypassed(
  device: FxDevice,
  layerFxEnabled: boolean,
  clipScope: FxEffectScope,
) {
  if (layerFxEnabled || device.group === "global") {
    return false;
  }
  if (device.group === "clip" && clipScope === "fxClip") {
    return true;
  }
  return !isContentEffectName(device.effectName);
}

function enabledAnimation(device: FxDevice) {
  return device.supportsAnimation && device.animation?.enabled
    ? device.animation
    : undefined;
}

function enabledModulation(device: FxDevice) {
  return device.supportsModulation && device.modulation?.enabled
    ? device.modulation
    : undefined;
}

// Clicks in a portalled menu bubble through the device too; those, and its
// controls, leave the selection alone.
function handleDeviceClick(
  event: ReactMouseEvent<HTMLElement>,
  device: FxDevice,
  onSelectDevice: FxChainProps["onSelectDevice"],
) {
  if (
    event.currentTarget.contains(event.target as Node) &&
    canSelectFxDevice(event.target)
  ) {
    onSelectDevice?.(device);
  }
}

function unitClassName(dragging: boolean, selected: boolean) {
  return `fx-device-unit${dragging ? " fx-device-unit--dragging" : ""}${selected ? " fx-device-unit--selected" : ""}`;
}

// One device of a stack, with its Animation or Modulation section attached
// to its right edge when it has one turned on.
export function FxChainDevice({
  device,
  index,
  ctx,
}: {
  device: FxDevice;
  index: number;
  ctx: FxChainDeviceContext;
}) {
  const { collapsed, toggleCollapsed } = ctx;
  const animation = enabledAnimation(device);
  const modulation = enabledModulation(device);
  const layerBypassed = isLayerBypassed(
    device,
    ctx.layerFxEnabled,
    ctx.clipScope,
  );
  const dragging = ctx.draggingDeviceId === device.id;
  const selected = device.id === ctx.selectedDeviceId;
  const attached = animation !== undefined || modulation !== undefined;
  const onClick = (event: ReactMouseEvent<HTMLElement>) =>
    handleDeviceClick(event, device, ctx.onSelectDevice);
  const panel = (
    <FxDevicePanel
      attached={attached}
      collapsed={collapsed.has(device.id)}
      device={device}
      dragging={dragging}
      onClick={attached ? undefined : onClick}
      onContextMenu={(event) => ctx.onContextMenu(event, device, index)}
      onRemove={() => ctx.removeDevice(device)}
      layerBypassed={layerBypassed}
      selected={selected}
      onSetEnabled={ctx.onSetEnabled}
      onSetAnimationEnabled={ctx.onSetAnimationEnabled}
      onSetModulationEnabled={ctx.onSetModulationEnabled}
      layers={ctx.layerOptions[device.group]}
      onSetParameter={ctx.onSetParameter}
      onStripClick={() => ctx.onStripClick(device)}
      onTitleKeyDown={(event) => ctx.onTitleKeyDown(event, device, index)}
      onTitlePointerDown={(event) =>
        ctx.onTitlePointerDown(event, device, index)
      }
      onToggleCollapsed={() => toggleCollapsed(device.id)}
    />
  );
  if (!attached) {
    return panel;
  }

  // The Animation or Modulation section is attached to the device's
  // right edge, and the pair is one panel of the stack.
  const animationKey = animationCollapseKey(device.id);
  const modulationKey = modulationCollapseKey(device.id);
  const bypassed = !device.enabled || layerBypassed;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: selecting is a pointer shortcut here; the device's name button is the keyboard equivalent
    // biome-ignore lint/a11y/useKeyWithClickEvents: as above
    <div
      className={unitClassName(dragging, selected)}
      data-fx-group={device.group}
      onClick={onClick}
      style={{ "--fx-accent": device.accent } as CSSProperties}
    >
      {panel}
      {animation ? (
        <FxAnimationPanel
          animation={animation}
          bypassed={bypassed}
          collapsed={collapsed.has(animationKey)}
          device={device}
          onSetAnimation={ctx.onSetAnimation}
          onSetParameter={ctx.onSetParameter}
          onToggleCollapsed={() => toggleCollapsed(animationKey)}
        />
      ) : modulation ? (
        <FxModulationPanel
          bypassed={bypassed}
          collapsed={collapsed.has(modulationKey)}
          device={device}
          modulation={modulation}
          onSetModulation={ctx.onSetModulation}
          onToggleCollapsed={() => toggleCollapsed(modulationKey)}
        />
      ) : null}
    </div>
  );
}
