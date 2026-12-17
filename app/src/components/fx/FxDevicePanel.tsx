import { ChevronLeftIcon, XMarkIcon } from "@heroicons/react/24/solid";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { useRef } from "react";
import {
  type FxLayerOption,
  splitDeviceParameters,
  splitKnobRows,
} from "../../fx-chain";
import type { FxDevice } from "../../fx-stack";
import type { FxChainProps } from "./FxChain";
import { FxDevicePanelBody } from "./FxDevicePanelBody";
import {
  DeviceDomainBadge,
  DeviceModifierToggle,
  DevicePowerButton,
} from "./FxDevicePanelButtons";
import {
  getLayoutCount,
  getPanelClassName,
  getTitleLabel,
  getTitleShortcuts,
  getUnsupportedTitle,
} from "./fx-device-panel-labels.ts";
import { useDeviceFit } from "./use-device-fit";
import "./fx-device-audio.css";
import "./fx-device-layouts.css";
import "./fx-device-pinned.css";

type FxDevicePanelProps = {
  device: FxDevice;
  // True while its Animation or Modulation section is attached to its right
  // edge; the wrapper around the pair is then the stack's panel.
  attached?: boolean;
  collapsed: boolean;
  dragging: boolean;
  // Dims the device while its layer's FX are off; its own bypass is kept.
  layerBypassed?: boolean;
  // Whether it is the one effect selected for other features to target.
  selected?: boolean;
  // Absent while attached, when the wrapper takes the clicks.
  onClick?: (event: ReactMouseEvent<HTMLElement>) => void;
  onToggleCollapsed: () => void;
  onStripClick: () => void;
  onRemove: () => void;
  onTitlePointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onTitleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onSetEnabled: FxChainProps["onSetEnabled"];
  onSetAnimationEnabled?: FxChainProps["onSetAnimationEnabled"];
  onSetModulationEnabled?: FxChainProps["onSetModulationEnabled"];
  layers: readonly FxLayerOption[];
  onSetParameter: FxChainProps["onSetParameter"];
};

export function FxDevicePanel({
  device,
  attached = false,
  collapsed,
  dragging,
  layerBypassed = false,
  selected = false,
  onClick,
  onToggleCollapsed,
  onStripClick,
  onRemove,
  onTitlePointerDown,
  onTitleKeyDown,
  onContextMenu,
  onSetEnabled,
  onSetAnimationEnabled,
  onSetModulationEnabled,
  onSetParameter,
  layers,
}: FxDevicePanelProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const { controls, knobs } = splitDeviceParameters(device.parameters);
  const knobRows = splitKnobRows(knobs, device.knobRows);
  const layout = useDeviceFit(
    sectionRef,
    `${device.parameters.map((parameter) => parameter.key).join()}|${Boolean(device.warning)}`,
    getLayoutCount(device, knobRows !== undefined),
    !collapsed,
  );
  const style = { "--fx-accent": device.accent } as CSSProperties;
  const className = getPanelClassName(device, {
    collapsed,
    layerBypassed,
    dragging,
    attached,
    selected,
  });
  const power = (
    <DevicePowerButton device={device} onSetEnabled={onSetEnabled} />
  );
  const animationToggle = (
    <DeviceModifierToggle
      device={device}
      onSetAnimationEnabled={onSetAnimationEnabled}
      onSetModulationEnabled={onSetModulationEnabled}
    />
  );
  const audioBadge = <DeviceDomainBadge device={device} />;
  // While attached, the wrapper around the device and its Animation or
  // Modulation section is the stack's panel.
  const groupAttribute = attached ? {} : { "data-fx-group": device.group };

  if (collapsed) {
    return (
      // biome-ignore lint/a11y/useKeyWithClickEvents: the strip button handles the keyboard
      <section
        aria-label={device.name}
        className={className}
        {...groupAttribute}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onPointerDown={onTitlePointerDown}
        style={style}
      >
        {power}
        {animationToggle}
        <button
          aria-current={selected || undefined}
          aria-expanded={false}
          aria-keyshortcuts={getTitleShortcuts(device)}
          aria-label={`Expand ${device.name}`}
          className="fx-device-panel__strip"
          data-fx-focus={device.id}
          onClick={onStripClick}
          onKeyDown={onTitleKeyDown}
          title={`Expand ${device.name}`}
          type="button"
        >
          <span>{device.name}</span>
        </button>
        {audioBadge}
      </section>
    );
  }

  // Double-clicking the title bar folds the device, except on its buttons.
  function handleTitleDoubleClick(event: ReactMouseEvent<HTMLElement>) {
    if (!(event.target as HTMLElement).closest("[data-fx-no-drag]")) {
      onToggleCollapsed();
    }
  }

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the name button handles the keyboard
    <section
      aria-label={device.name}
      className={className}
      data-fx-layout={layout || undefined}
      onClick={onClick}
      ref={sectionRef}
      {...groupAttribute}
      style={style}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: double-click and dragging are pointer shortcuts; the name button has the keyboard equivalents */}
      <header
        className="fx-device-panel__title"
        onContextMenu={onContextMenu}
        onDoubleClick={handleTitleDoubleClick}
        onPointerDown={onTitlePointerDown}
        title={device.description}
      >
        {power}
        {animationToggle}
        <button
          aria-current={selected || undefined}
          aria-keyshortcuts={getTitleShortcuts(device)}
          aria-label={getTitleLabel(device)}
          className="fx-device-panel__name"
          data-fx-focus={device.id}
          onKeyDown={onTitleKeyDown}
          type="button"
        >
          {device.name}
        </button>
        {audioBadge}
        {device.unsupported ? (
          <span
            className="fx-device-panel__unsupported"
            title={getUnsupportedTitle(device)}
          >
            Not supported here
          </span>
        ) : null}
        {device.layerDefault ? null : (
          <button
            aria-label={`Remove ${device.name}`}
            className="fx-device-panel__remove"
            data-fx-no-drag
            onClick={onRemove}
            title={`Remove ${device.name}`}
            type="button"
          >
            <XMarkIcon aria-hidden="true" />
          </button>
        )}
        <button
          aria-expanded
          aria-label={`Collapse ${device.name}`}
          className="fx-device-panel__collapse"
          data-fx-no-drag
          onClick={onToggleCollapsed}
          title={`Collapse ${device.name}`}
          type="button"
        >
          <ChevronLeftIcon aria-hidden="true" />
        </button>
      </header>
      {device.warning ? (
        <p className="fx-device-panel__warning" role="status">
          {device.warning}
        </p>
      ) : null}
      <FxDevicePanelBody
        controls={controls}
        device={device}
        knobRows={knobRows}
        knobs={knobs}
        layers={layers}
        layout={layout}
        onSetParameter={onSetParameter}
      />
    </section>
  );
}
