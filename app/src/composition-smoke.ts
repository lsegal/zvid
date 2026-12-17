// Pixel check for the compositor's multi-layer layout in a real WebGL
// context. Start the dev server (`pnpm dev`), open
// http://localhost:1420/composition-smoke.html and click "Run layout checks",
// or append `?autorun` to run on load. The first status line reads
// "PASSED n/n cases" or lists every failing slot. Layers are checked stacked
// in bands and, through the Order global effect, in columns and grid cells
// with and without spacing. Needs a browser with WebGL and a VP9 encoder to
// build the test sources.
import { CompositionRenderer } from "./CompositionPlayer";
import type { LayoutAnchor } from "./composition-layout.ts";
import {
  type CompositionOrder,
  DEFAULT_COMPOSITION_ORDER,
} from "./composition-order.ts";
import {
  checkEdges,
  checkGaps,
  expectedThird,
  matches,
  readPixel,
  slotRect,
  slotsHaveContent,
} from "./composition-smoke-pixels.ts";
import {
  buildState,
  createSourceVideo,
  type EffectMode,
  LAYER_COLORS,
  type SourceVideo,
  THIRDS,
} from "./composition-smoke-scene.ts";

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing smoke test element: ${selector}`);
  return element;
}

const statusElement = required<HTMLElement>("#status");
const runButton = required<HTMLButtonElement>("#run");

async function runCase(
  sources: SourceVideo[],
  anchor: LayoutAnchor,
  effectMode: EffectMode,
  order: CompositionOrder = DEFAULT_COMPOSITION_ORDER,
) {
  const canvas = document.createElement("canvas");
  const renderer = new CompositionRenderer(
    buildState(sources, anchor, effectMode, order),
    { canvas, audioAnalysis: "offline" },
  );
  const failures: string[] = [];
  try {
    const gl = canvas.getContext("webgl");
    if (!gl) throw new Error("WebGL is unavailable.");
    // A new video element may not have decoded its first frame yet, so render
    // until every slot shows something other than the empty canvas.
    for (let attempt = 0; attempt < 20; attempt++) {
      await renderer.renderFrameAt(0.5, 0.25);
      if (slotsHaveContent(gl, sources.length, order)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    for (let slot = 0; slot < sources.length; slot++) {
      // Slot 0 is the top (left) slot and holds the first lane.
      const layer = slot;
      const { left, right, top, bottom, aspect } = slotRect(
        slot,
        sources.length,
        order,
      );
      const centerX = (left + right) / 2;
      const third = expectedThird(anchor, sources[0], aspect, effectMode);
      const center = readPixel(gl, centerX, (top + bottom) / 2);
      if (!matches(center, LAYER_COLORS[layer][third])) {
        failures.push(
          `slot ${slot} center is rgb(${center.join(", ")}), expected layer ${layer + 1} ${THIRDS[third]} rgb(${LAYER_COLORS[layer][third].join(", ")})`,
        );
      }
      failures.push(...checkEdges(gl, slot, { top, bottom, centerX }));
    }
    failures.push(...checkGaps(gl, sources.length, order));
  } finally {
    renderer.destroy();
  }

  return failures;
}

// Arrangements the Order effect adds, each checked with 1-3 layers.
const ORDER_CASES: Array<[string, CompositionOrder]> = [
  ["horizontal", { arrangement: "horizontal", gridSize: 2, spacing: 0 }],
  [
    "horizontal, spacing 10",
    { arrangement: "horizontal", gridSize: 2, spacing: 10 },
  ],
  [
    "vertical, spacing 10",
    { arrangement: "vertical", gridSize: 2, spacing: 10 },
  ],
  ["grid 2", { arrangement: "grid", gridSize: 2, spacing: 0 }],
  ["grid 2, spacing 10", { arrangement: "grid", gridSize: 2, spacing: 10 }],
  ["grid 3, spacing 6", { arrangement: "grid", gridSize: 3, spacing: 6 }],
];

// Every Order case with 1-3 layers, two anchors and three effect modes.
function* orderCaseMatrix() {
  for (const [orderName, order] of ORDER_CASES) {
    for (let count = 1; count <= 3; count++) {
      for (const anchor of ["top", "center"] as const) {
        for (const effectMode of ["none", "all-layers", "global"] as const) {
          yield { orderName, order, count, anchor, effectMode };
        }
      }
    }
  }
}

async function run() {
  runButton.disabled = true;
  const lines: string[] = [];
  let failed = 0;
  let total = 0;
  const check = async (name: string, runChecks: () => Promise<string[]>) => {
    total++;
    statusElement.textContent = `Rendering ${name}...`;
    const failures = await runChecks();
    if (failures.length) {
      failed++;
      lines.push(`FAIL ${name}`, ...failures.map((line) => `  ${line}`));
    } else {
      lines.push(`ok   ${name}`);
    }
  };
  try {
    for (const orientation of ["portrait", "landscape"] as const) {
      statusElement.textContent = `Encoding ${orientation} sources...`;
      const sources = await Promise.all(
        LAYER_COLORS.map((_, layer) => createSourceVideo(layer, orientation)),
      );
      for (let count = 1; count <= 3; count++) {
        for (const anchor of THIRDS.map((third) =>
          third === "middle" ? "center" : third,
        ) as LayoutAnchor[]) {
          for (const effectMode of [
            "none",
            "first-layer",
            "all-layers",
            "global",
            "zoom",
          ] as const) {
            await check(
              `${count} layer(s), ${orientation}, ${anchor}, effects: ${effectMode}`,
              () => runCase(sources.slice(0, count), anchor, effectMode),
            );
          }
        }
      }
      for (const {
        orderName,
        order,
        count,
        anchor,
        effectMode,
      } of orderCaseMatrix()) {
        await check(
          `${orderName}, ${count} layer(s), ${orientation}, ${anchor}, effects: ${effectMode}`,
          () => runCase(sources.slice(0, count), anchor, effectMode, order),
        );
      }
      for (const source of sources) URL.revokeObjectURL(source.url);
    }
    lines.unshift(
      failed
        ? `FAILED ${failed}/${total} cases`
        : `PASSED ${total}/${total} cases`,
    );
  } catch (error) {
    lines.unshift(`Error: ${error}`);
  } finally {
    statusElement.textContent = lines.join("\n");
    statusElement.dataset.done = "true";
    runButton.disabled = false;
  }
}

runButton.addEventListener("click", () => {
  void run();
});
if (new URLSearchParams(location.search).has("autorun")) void run();
