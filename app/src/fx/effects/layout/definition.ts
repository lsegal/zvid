import type { FxEffectDefinition } from "../../types.ts";
import { parseLayoutAnchor } from "./layout.ts";

// Positions `parseLayoutAnchor` understands.
export const LAYOUT_POSITIONS = ["Center", "Top", "Bottom"] as const;

// Where the effect sits in the add menus, lowest first.
export const menuOrder = 60;

export const definition: FxEffectDefinition = {
  effectName: "Layout",
  displayName: "Layout",
  description: "Anchors the frame inside the canvas.",
  accent: "#5fd3e6",
  category: "transform",
  known: true,
  // Every layer has one; a clip's own overrides its layer's.
  scopes: ["layer", "clip"],
  layerDefault: true,
  parameters: [
    {
      kind: "enum",
      key: "Position",
      label: "Position",
      options: LAYOUT_POSITIONS,
      readOption: (value, numericValue) => {
        const anchor = parseLayoutAnchor(value, numericValue);
        return LAYOUT_POSITIONS.find(
          (position) => position.toLowerCase() === anchor,
        );
      },
      defaultValue: "Center",
    },
  ],
};
