import { ChevronLeftIcon } from "@heroicons/react/24/solid";
import { type CSSProperties, type ReactNode, useRef } from "react";
import type { FxDevice } from "../../fx-stack";
import { useDeviceFit } from "./use-device-fit";

// A section's layouts for a short panel: its usual two rows, then one.
export const SECTION_LAYOUT_COUNT = 2;

// The frame of a section attached to a device's right edge (Animation or
// Modulation): collapsed, a strip that expands it; expanded, a header with
// its name, graph and collapse button over its controls. It folds like a
// device does.
export function FxSectionFrame({
  device,
  name,
  layoutKey,
  collapsed,
  bypassed,
  onToggleCollapsed,
  graph,
  children,
}: {
  device: FxDevice;
  name: string;
  // Changes whenever the section's controls change, so it fits them again.
  layoutKey: string;
  collapsed: boolean;
  // Dims the section along with its bypassed device.
  bypassed: boolean;
  onToggleCollapsed: () => void;
  graph: ReactNode;
  children: ReactNode;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const layout = useDeviceFit(
    sectionRef,
    layoutKey,
    SECTION_LAYOUT_COUNT,
    !collapsed,
  );
  const style = { "--fx-accent": device.accent } as CSSProperties;
  const label = `${device.name} ${name.toLowerCase()}`;
  const className = [
    "fx-animation-panel",
    collapsed ? "fx-animation-panel--collapsed" : "",
    bypassed ? "fx-animation-panel--bypassed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  if (collapsed) {
    return (
      <section aria-label={label} className={className} style={style}>
        <button
          aria-expanded={false}
          aria-label={`Expand ${label}`}
          className="fx-device-panel__strip"
          onClick={onToggleCollapsed}
          title={`Expand ${label}`}
          type="button"
        >
          <span>{name}</span>
        </button>
      </section>
    );
  }

  return (
    <section
      aria-label={label}
      className={className}
      data-fx-layout={layout || undefined}
      ref={sectionRef}
      style={style}
    >
      <header className="fx-animation-panel__title">
        <span className="fx-animation-panel__name">{name}</span>
        {graph}
        <button
          aria-expanded
          aria-label={`Collapse ${label}`}
          className="fx-device-panel__collapse"
          onClick={onToggleCollapsed}
          title={`Collapse ${label}`}
          type="button"
        >
          <ChevronLeftIcon aria-hidden="true" />
        </button>
      </header>
      <div className="fx-animation-panel__body">{children}</div>
    </section>
  );
}
