import type { ReactNode } from "react";
import { isMoveEffectName } from "../../fx/effects/move/move.ts";
import {
  type FxLayerOption,
  knobColumnCount,
  usesColumnLayout,
} from "../../fx-chain";
import type { FxDevice, FxDeviceParameter } from "../../fx-stack";
import type { FxChainProps } from "./FxChain";
import { FxParameterControl } from "./FxParameterControl";
import { shrinksInPlace } from "./fx-device-panel-labels.ts";
import { MoveDeviceBody } from "./MoveDeviceBody";

type KnobRow = { label: string; knobs: FxDeviceParameter[] };

type FxDevicePanelBodyProps = {
  device: FxDevice;
  // The device's layout for a short panel (useDeviceFit), 0 for its usual one.
  layout: number;
  controls: FxDeviceParameter[];
  knobs: FxDeviceParameter[];
  knobRows: KnobRow[] | undefined;
  layers: readonly FxLayerOption[];
  onSetParameter: FxChainProps["onSetParameter"];
};

// Too many controls for a row each, or too short a panel: they fill
// columns instead, with the knobs beside them. Called rather than rendered
// as a component, so the panel's elements match the inline layout's.
function renderColumnsBody({
  controls,
  knobs,
  renderControl,
}: {
  controls: FxDeviceParameter[];
  knobs: FxDeviceParameter[];
  renderControl: (parameter: FxDeviceParameter) => ReactNode;
}) {
  return (
    <div className="fx-device-panel__body fx-device-panel__body--columns">
      {controls.length ? (
        <div className="fx-device-panel__controls">
          {controls.map(renderControl)}
        </div>
      ) : null}
      {knobs.length ? (
        <div className="fx-device-panel__knobs">{knobs.map(renderControl)}</div>
      ) : null}
    </div>
  );
}

// The controls beside the labeled rows, which then sit side by side.
function renderRowsBesideBody({
  controls,
  knobRows,
  layout,
  knobRowsGrid,
  renderControl,
}: {
  controls: FxDeviceParameter[];
  knobRows: KnobRow[];
  layout: number;
  knobRowsGrid: ReactNode;
  renderControl: (parameter: FxDeviceParameter) => ReactNode;
}) {
  return (
    <div className="fx-device-panel__body fx-device-panel__body--columns">
      {controls.length ? (
        <div className="fx-device-panel__controls">
          {controls.map(renderControl)}
        </div>
      ) : null}
      <div
        className="fx-device-panel__rows"
        style={{
          gridTemplateColumns: (layout > 1 ? knobRows : knobRows.slice(0, 1))
            .map((row) => `auto repeat(${row.knobs.length}, auto)`)
            .join(" "),
        }}
      >
        {knobRowsGrid}
      </div>
    </div>
  );
}

// The body of an expanded device's panel: its controls and knobs, laid out
// for the panel's layout and whether the knobs come in labeled rows.
export function FxDevicePanelBody({
  device,
  layout,
  controls,
  knobs,
  knobRows,
  layers,
  onSetParameter,
}: FxDevicePanelBodyProps) {
  const renderControl = (parameter: FxDeviceParameter) => (
    <FxParameterControl
      key={parameter.key}
      device={device}
      layers={layers}
      layout={layout}
      onSetParameter={onSetParameter}
      parameter={parameter}
    />
  );
  if (
    usesColumnLayout(controls.length) ||
    (layout > 0 && !knobRows && !shrinksInPlace(device))
  ) {
    return renderColumnsBody({ controls, knobs, renderControl });
  }
  if (!knobRows) {
    // Every control in one grid, for a device without labeled knob rows.
    return (
      <div
        className="fx-device-panel__body"
        style={{
          gridTemplateColumns: `repeat(${device.knobColumns ?? knobColumnCount(knobs.length)}, auto)`,
        }}
      >
        {device.parameters.length ? (
          [...controls, ...knobs].map(renderControl)
        ) : (
          <p className="fx-device-panel__empty">No settings</p>
        )}
      </div>
    );
  }
  if (isMoveEffectName(device.effectName)) {
    return (
      <MoveDeviceBody
        beside={layout > 0}
        device={device}
        controls={controls}
        knobRows={knobRows}
        layers={layers}
        onSetParameter={onSetParameter}
      />
    );
  }
  const knobRowsGrid = knobRows.map((row) => (
    <fieldset className="fx-device-panel__knob-row" key={row.label}>
      <legend className="fx-device-panel__row-label">{row.label}</legend>
      {row.knobs.map(renderControl)}
    </fieldset>
  ));
  if (layout > 0) {
    return renderRowsBesideBody({
      controls,
      knobRows,
      layout,
      knobRowsGrid,
      renderControl,
    });
  }
  // Labeled knob rows, each led by its label.
  return (
    <div
      className="fx-device-panel__body"
      style={{
        gridTemplateColumns: `auto repeat(${knobRows[0].knobs.length}, auto)`,
      }}
    >
      {controls.map(renderControl)}
      {knobRowsGrid}
    </div>
  );
}
