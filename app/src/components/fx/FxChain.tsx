import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { EffectAnimation } from "../../fx-animation-defaults";
import {
  addableEffectsFor,
  canStartFxChainPan,
  deviceLayerOptions,
  FX_CHAIN_SECTIONS,
  type FxChainGroups,
  type FxLayerOption,
  groupChainDevices,
  isFixedDevice,
  readCollapsedDevices,
  toggleCollapsedDevice,
  writeCollapsedDevices,
} from "../../fx-chain";
import type { EffectModulation } from "../../fx-modulation-defaults";
import type { FxEffectScope } from "../../fx-registry";
import type { FxDevice, FxDeviceGroup } from "../../fx-stack";
import { useDragScroll } from "../../use-drag-scroll";
import { ContextMenu } from "../ContextMenu";
import { usePrefersReducedMotion } from "../MediaSyncSkeleton";
import { AddDeviceMenu } from "./AddDeviceMenu";
import { getChainClipboard } from "./chain-clipboard";
import { type FxChainMenuState, getDeviceMenuEntries } from "./device-menu";
import {
  addMenuLabel,
  getChainActions,
  movableSectionsFor,
  sectionLabel,
} from "./FxChain-actions.ts";
import { FxChainDevice, type FxChainDeviceContext } from "./FxChain-device.tsx";
import type { FxEditMode, FxSetParameter } from "./types";
import { useDeviceDrag } from "./use-device-drag";
import { useWheelScrollX } from "./use-wheel-scroll-x";
import "./fx-chain.css";
import "./fx-device-selected.css";
import "./fx-device-title.css";
import "./key-map.css";

export type FxChainProps = {
  devices: FxDevice[];
  kind: string | undefined;
  // Track id of the selected layer's stack; undefined when none is.
  layerTrackId: string | undefined;
  // Name of the selected layer, such as "Layer 3"; undefined when none is.
  layerName: string | undefined;
  // What the layer-level section is called: "Track" for a source track.
  layerLabel?: string;
  // Shown ahead of the chain's sections, such as a source track's Record
  // device and the selected source clip's properties. It gets the chain's collapse state so it can fold
  // like a device and have that remembered with theirs.
  leading?: (collapse: FxCollapseState) => ReactNode;
  // Track id of the selected clip's own stack; undefined when no clip is
  // selected, which hides the Clip section.
  clipTrackId?: string;
  // Shown at the head of the Clip section, such as the source effects the
  // clip inherits.
  clipLeading?: ReactNode;
  // The scope the Clip section's add menu offers: "fxClip" for an FX clip.
  clipScope?: FxEffectScope;
  // False when the selected layer's FX badge bypasses its whole stack.
  layerFxEnabled?: boolean;
  // Every layer, in timeline order: the Global Order's Layers menu lists
  // them all, and a Mask's Target menu all but the selected layer.
  layers?: readonly FxLayerOption[];
  // The layers beneath the selected FX clip, which its Order's menu lists.
  clipLayers?: readonly FxLayerOption[];
  onSetLayerFxEnabled?: (enabled: boolean) => void;
  onSetEnabled: (device: FxDevice, enabled: boolean) => void;
  // Turns a device's Animation modifier on or off.
  onSetAnimationEnabled?: (device: FxDevice, enabled: boolean) => void;
  // Changes a device's animation settings. Knob drags send `transient`
  // updates and a `commit` at the end.
  onSetAnimation?: (
    device: FxDevice,
    animation: EffectAnimation,
    mode: FxEditMode,
  ) => void;
  // Turns an audio device's Modulation modifier on or off.
  onSetModulationEnabled?: (device: FxDevice, enabled: boolean) => void;
  // Changes an audio device's modulation settings, as onSetAnimation does.
  onSetModulation?: (
    device: FxDevice,
    modulation: EffectModulation,
    mode: FxEditMode,
  ) => void;
  onSetParameter: FxSetParameter;
  onMove: (device: FxDevice, toIndex: number) => void;
  // Moves a device onto another stack, ahead of `beforeId` or else at its
  // end.
  onMoveToStack: (
    device: FxDevice,
    trackId: string,
    scope: FxEffectScope,
    beforeId: string | undefined,
  ) => void;
  onAdd: (trackId: string, effectName: string, id: string) => void;
  onRemove: (device: FxDevice) => void;
  onDuplicate: (device: FxDevice, id: string) => void;
  onReset: (device: FxDevice) => void;
  // The effect of the cut or copied device, which a stack's Paste adds;
  // undefined until a device is cut or copied.
  clipboardEffectName?: string;
  onCut: (device: FxDevice) => void;
  onCopy: (device: FxDevice) => void;
  // Adds the cut or copied device to the end of the `trackId` stack.
  onPaste: (trackId: string, scope: FxEffectScope, id: string) => void;
  onClearAll: (devices: readonly FxDevice[]) => void;
  // The device selected for other features to target, if the chain shows it.
  selectedDeviceId?: string;
  onSelectDevice?: (device: FxDevice) => void;
};

export type FxCollapseState = {
  collapsed: ReadonlySet<string>;
  toggleCollapsed: (key: string) => void;
};

function getStorage() {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

// Presses inside the chain's own DOM that start a pan. React also bubbles
// events from its portalled menus through the chain, which must not pan it.
function canStartChainPan(event: ReactMouseEvent<HTMLElement>) {
  return (
    event.currentTarget.contains(event.target as Node) &&
    canStartFxChainPan(event)
  );
}

const NO_LAYERS: readonly FxLayerOption[] = [];

function menuLabelOf(menu: FxChainMenuState | null, layerLabel: string) {
  if (menu?.type === "device") {
    return `${menu.device.name} actions`;
  }
  return menu?.type === "surface"
    ? `${sectionLabel(menu.group, layerLabel)} stack actions`
    : "Device actions";
}

// Whether the "FX off" notice shows: the layer's FX are off and it or its
// clip has devices they turn off.
function showsLayerOff(
  layerFxEnabled: boolean,
  groups: FxChainGroups,
  showClip: boolean,
) {
  if (layerFxEnabled) {
    return false;
  }
  return groups.layer.length > 0 || (showClip && groups.clip.length > 0);
}

export function FxChain({
  devices,
  kind,
  layerTrackId,
  layerName,
  layerLabel = "Layer",
  leading,
  clipTrackId,
  clipLeading,
  clipScope = "clip",
  layerFxEnabled = true,
  layers = NO_LAYERS,
  clipLayers = NO_LAYERS,
  onSetLayerFxEnabled,
  onSetEnabled,
  onSetAnimationEnabled,
  onSetAnimation,
  onSetModulationEnabled,
  onSetModulation,
  onSetParameter,
  onMove,
  onMoveToStack,
  onAdd,
  onRemove,
  onDuplicate,
  onReset,
  clipboardEffectName,
  onCut,
  onCopy,
  onPaste,
  onClearAll,
  selectedDeviceId,
  onSelectDevice,
}: FxChainProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // Title bar (or add button) to focus once the next render lands, so
  // keyboard focus follows a moved, added or removed device. Menus close
  // after that render and would return focus to their trigger, so they read
  // the same target from menuFocusRef when they finish closing.
  const pendingFocusRef = useRef<string | null>(null);
  const menuFocusRef = useRef<string | null>(null);
  const menuDeviceIdRef = useRef<string | null>(null);
  const [collapsed, setCollapsed] = useState(() =>
    readCollapsedDevices(getStorage()),
  );
  const [menu, setMenu] = useState<FxChainMenuState | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const groups = groupChainDevices(devices, kind);
  const canEdit = layerTrackId !== undefined;
  const showClip = canEdit && clipTrackId !== undefined;
  const movableSections = movableSectionsFor(canEdit, layerName, showClip);
  const actions = getChainActions({
    groups,
    kind,
    layerTrackId,
    layerName,
    layerLabel,
    clipTrackId,
    clipScope,
    movableSections,
    requestFocus,
    setAnnouncement,
    onMove,
    onMoveToStack,
    onAdd,
    onRemove,
    onDuplicate,
    onReset,
  });
  const { moveDevice, canMoveDevice, scopeOf } = actions;
  const { drag, beginDrag, suppressClickRef } = useDeviceDrag({
    scrollRef,
    moveDevice,
    canMoveDevice,
    setAnnouncement,
  });
  const layerOptions = useMemo(
    () => ({
      global: layers,
      layer: deviceLayerOptions(
        "layer",
        clipScope,
        layers,
        clipLayers,
        layerTrackId,
      ),
      clip: deviceLayerOptions(
        "clip",
        clipScope,
        layers,
        clipLayers,
        layerTrackId,
      ),
    }),
    [clipLayers, clipScope, layerTrackId, layers],
  );
  // Dragging the chain's background, or middle-dragging anywhere in it,
  // pans it sideways.
  const prefersReducedMotion = usePrefersReducedMotion();
  const chainDragScroll = useDragScroll({
    scrollRef,
    canStart: canStartChainPan,
    axis: "x",
    momentum: !prefersReducedMotion,
  });

  useWheelScrollX(scrollRef);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after every device change to restore focus
  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) {
      return;
    }

    pendingFocusRef.current = null;
    scrollRef.current
      ?.querySelector<HTMLElement>(`[data-fx-focus="${CSS.escape(target)}"]`)
      ?.focus();
  }, [devices]);

  function focusTitle(deviceId: string) {
    scrollRef.current
      ?.querySelector<HTMLElement>(`[data-fx-focus="${CSS.escape(deviceId)}"]`)
      ?.focus();
  }

  function requestFocus(target: string) {
    pendingFocusRef.current = target;
    menuFocusRef.current = target;
  }

  // Moves focus to the requested device once a menu has closed. Returns
  // false when no action asked for focus.
  function focusAfterMenu() {
    const target = menuFocusRef.current;
    menuFocusRef.current = null;
    pendingFocusRef.current = null;
    if (!target) {
      return false;
    }

    focusTitle(target);
    return true;
  }

  function toggleCollapsed(deviceId: string) {
    setCollapsed((current) => {
      const next = toggleCollapsedDevice(current, deviceId);
      writeCollapsedDevices(getStorage(), next);
      return next;
    });
  }

  function openContextMenu(
    event: ReactMouseEvent<HTMLElement>,
    device: FxDevice,
    index: number,
  ) {
    event.preventDefault();
    // The context-menu key and Shift+F10 report no pointer position.
    let { clientX: x, clientY: y } = event;
    if (!x && !y) {
      const rect = event.currentTarget.getBoundingClientRect();
      x = rect.left;
      y = rect.bottom;
    }
    menuDeviceIdRef.current = device.id;
    menuFocusRef.current = null;
    setMenu({ type: "device", device, index, x, y });
  }

  const clipboard = getChainClipboard({
    groups,
    editableSections: movableSections,
    kind,
    clipboardEffectName,
    scopeOf,
    trackIdOf: actions.trackIdOf,
    sectionName: (group) => sectionLabel(group, layerLabel),
    requestFocus,
    setAnnouncement,
    onCut,
    onCopy,
    onPaste,
    onClearAll,
  });

  function openSurfaceMenu(event: ReactMouseEvent<HTMLElement>) {
    const surfaceMenu = clipboard.getSurfaceMenu(event);
    if (!surfaceMenu) {
      return;
    }

    event.preventDefault();
    menuDeviceIdRef.current = null;
    menuFocusRef.current = null;
    setMenu(surfaceMenu);
  }

  const deviceContext: FxChainDeviceContext = {
    collapsed,
    draggingDeviceId: drag?.deviceId,
    selectedDeviceId,
    layerFxEnabled,
    clipScope,
    layerOptions,
    onSetEnabled,
    onSetAnimationEnabled,
    onSetAnimation,
    onSetModulationEnabled,
    onSetModulation,
    onSetParameter,
    onSelectDevice,
    toggleCollapsed,
    onStripClick: (device) => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      toggleCollapsed(device.id);
    },
    removeDevice: actions.removeDevice,
    onTitleKeyDown: actions.handleTitleKeyDown,
    onTitlePointerDown: beginDrag,
    onContextMenu: openContextMenu,
  };

  function renderStack(group: FxDeviceGroup) {
    return groups[group].map((device, index) => (
      <FxChainDevice
        ctx={deviceContext}
        device={device}
        index={index}
        key={device.id}
      />
    ));
  }

  function renderAddMenu(group: FxDeviceGroup) {
    const label = addMenuLabel(group, layerLabel);
    return (
      <AddDeviceMenu
        effects={addableEffectsFor(scopeOf(group), kind, groups[group])}
        focusKey={`add-${group}`}
        label={label}
        onAdd={(effectName) => actions.addDevice(group, effectName)}
        onCloseAutoFocus={(event) => {
          if (focusAfterMenu()) {
            event.preventDefault();
          }
        }}
        onOpen={() => {
          menuFocusRef.current = null;
        }}
      />
    );
  }

  function renderDivider(group: FxDeviceGroup) {
    return (
      <div className="fx-chain__divider" data-fx-divider={group}>
        <span>{sectionLabel(group, layerLabel)}</span>
      </div>
    );
  }

  function menuEntries() {
    if (menu?.type !== "device") {
      return menu ? clipboard.getSurfaceEntries(menu) : [];
    }
    return getDeviceMenuEntries(menu, {
      collapsed,
      fixed: isFixedDevice(menu.device),
      toggleCollapsed,
      onSetEnabled,
      moveDevice,
      canMoveDevice,
      // The menu's moves land at the end of the target stack.
      stackTargets: FX_CHAIN_SECTIONS.map((group) => ({
        group,
        label: sectionLabel(group, layerLabel),
        index: groups[group].length,
      })),
      resetDevice: actions.resetDevice,
      cutDevice: clipboard.cutDevice,
      copyDevice: clipboard.copyDevice,
      duplicateDevice: actions.duplicateDevice,
      removeDevice: actions.removeDevice,
    });
  }

  const layerEmpty = !groups.layer.length;
  const showGlobal = groups.global.length > 0 || canEdit;
  const showLayerAdd = canEdit && (!!layerName || !layerEmpty);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right-clicking a stack's empty space is a pointer shortcut; the context-menu key and Shift+F10 on a stack's add button open the same menu
    <div
      className={`fx-chain ${drag ? "fx-chain--dragging" : ""} ${
        chainDragScroll.isGrabbing ? "fx-chain--grab-scrolling" : ""
      }`}
      onContextMenu={openSurfaceMenu}
      ref={scrollRef}
      {...chainDragScroll.handlers}
    >
      {leading?.({ collapsed, toggleCollapsed })}
      {showGlobal ? (
        <>
          {renderDivider("global")}
          {renderStack("global")}
          {canEdit ? renderAddMenu("global") : null}
        </>
      ) : null}
      {layerName ? renderDivider("layer") : null}
      {layerName ? null : (
        <div className="fx-chain__empty">
          <p>Select a layer to see its effects</p>
        </div>
      )}
      {showsLayerOff(layerFxEnabled, groups, showClip) ? (
        <div className="fx-chain__layer-off">
          <span>{layerLabel} FX off</span>
          <button onClick={() => onSetLayerFxEnabled?.(true)} type="button">
            On
          </button>
        </div>
      ) : null}
      {renderStack("layer")}
      {showLayerAdd ? renderAddMenu("layer") : null}
      {showClip ? (
        <>
          {renderDivider("clip")}
          {clipLeading}
          {renderStack("clip")}
          {renderAddMenu("clip")}
        </>
      ) : null}
      {drag?.markerX != null ? (
        <div
          aria-hidden="true"
          className="fx-chain__marker"
          style={{ left: drag.markerX }}
        />
      ) : null}
      <div aria-live="polite" className="fx-chain__status" role="status">
        {announcement}
      </div>
      <ContextMenu
        anchor={menu}
        entries={menuEntries()}
        label={menuLabelOf(menu, layerLabel)}
        onClose={() => setMenu(null)}
        onCloseFocus={() => {
          if (!focusAfterMenu() && menuDeviceIdRef.current) {
            focusTitle(menuDeviceIdRef.current);
          }
          return true;
        }}
      />
    </div>
  );
}
