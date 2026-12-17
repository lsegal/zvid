import type { ProjectState } from "../app/types.ts";
import type { KeyMapButtonProps } from "../components/fx/key-map-context.ts";
import {
  findKeyMapping,
  type KeyMapTarget,
  keyLabel,
  keyMapTargetId,
} from "../key-map.ts";

// Stops the press in the capture phase, so the button neither activates nor
// starts a drag of its device.
const swallow = (event: { stopPropagation: () => void }) =>
  event.stopPropagation();

// What a mappable button gets while mapping mode is on: its key, whether it
// is the selected one, and a click that selects it instead.
export function mappingButtonProps(
  target: KeyMapTarget,
  mapping: {
    keyMappings: ProjectState["keyMappings"];
    selectedId: string | null;
    select: (target: KeyMapTarget) => void;
  },
): KeyMapButtonProps {
  const key = findKeyMapping(mapping.keyMappings, target)?.key;
  return {
    ...(key === undefined
      ? {}
      : { "aria-keyshortcuts": key, "data-key-map-key": keyLabel(key) }),
    "data-key-map":
      keyMapTargetId(target) === mapping.selectedId ? "selected" : "mappable",
    onClickCapture: (event) => {
      swallow(event);
      mapping.select(target);
    },
    onPointerDownCapture: swallow,
  };
}
