import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { FontFace } from "./text-fonts.ts";
import {
  createTextCanvas,
  drawText,
  layoutTextStyle,
  type TextCanvas,
} from "./text-render.ts";
import type { TextStyle } from "./text-style.ts";

// A fake Canvas 2D context that records every draw call and property write,
// measuring each character as 10 pixels wide at any font size.

type Call = [name: string, ...args: unknown[]];

class FakeGradient {
  kind: string;
  args: number[];
  stops: Array<[number, string]> = [];
  constructor(kind: string, args: number[]) {
    this.kind = kind;
    this.args = args;
  }
  addColorStop(offset: number, color: string) {
    this.stops.push([offset, color]);
  }
}

class FakeContext {
  calls: Call[] = [];
  font = "";
  fillStyle: unknown = "";
  strokeStyle: unknown = "";
  lineWidth = 1;
  lineJoin = "";
  lineCap = "";
  lineDashOffset = 0;
  textAlign = "";
  textBaseline = "";
  shadowColor = "";
  shadowBlur = 0;
  shadowOffsetX = 0;
  shadowOffsetY = 0;
  dash: number[] = [];
  fontBox: { ascent: number; descent: number } | undefined;
  fonts: string[] = [];

  record(name: string, ...args: unknown[]) {
    this.calls.push([name, ...args]);
  }
  named(name: string) {
    return this.calls.filter((call) => call[0] === name);
  }
  measureText(text: string) {
    this.fonts.push(this.font);
    return {
      width: [...text].length * 10,
      fontBoundingBoxAscent: this.fontBox?.ascent ?? 0,
      fontBoundingBoxDescent: this.fontBox?.descent ?? 0,
    };
  }
  clearRect(...args: number[]) {
    this.record("clearRect", ...args);
  }
  fillText(text: string, x: number, y: number) {
    this.record("fillText", text, x, y, this.fillStyle, this.shadowColor);
  }
  strokeText(text: string, x: number, y: number) {
    this.record("strokeText", text, x, y, this.shadowColor, [...this.dash]);
  }
  fillRect(...args: number[]) {
    this.record("fillRect", ...args);
  }
  strokeRect(...args: number[]) {
    this.record("strokeRect", ...args);
  }
  setLineDash(dash: number[]) {
    this.dash = dash;
    this.record("setLineDash", dash, this.lineDashOffset);
  }
  createLinearGradient(...args: number[]) {
    return new FakeGradient("linear", args);
  }
  createRadialGradient(...args: number[]) {
    return new FakeGradient("radial", args);
  }
  setTransform(...args: number[]) {
    this.record("setTransform", ...args);
  }
  rotate(angle: number) {
    this.record("rotate", angle);
  }
  beginPath() {
    this.record("beginPath");
  }
  arc(...args: number[]) {
    this.record("arc", ...args);
  }
  stroke() {
    this.record("stroke", this.lineWidth, this.strokeStyle, this.shadowColor);
  }
}

class SpacingContext extends FakeContext {
  letterSpacing = "0px";
}

function fakeCanvas(context: FakeContext | null, width = 200, height = 100) {
  return {
    width,
    height,
    getContext: (type: string) => (type === "2d" ? context : null),
  } as unknown as TextCanvas;
}

const face: FontFace = {
  value: "bundled:Inter",
  cssFamily: "Inter",
  weight: 400,
  italic: false,
};

const white = { r: 255, g: 255, b: 255, a: 1 };
const black = { r: 0, g: 0, b: 0, a: 1 };

function textStyle(overrides: Partial<TextStyle> = {}): TextStyle {
  return {
    text: "Hi",
    font: "bundled:Inter",
    weight: 400,
    italic: false,
    underline: false,
    strikethrough: false,
    allCaps: false,
    fontSize: 20,
    resizeToFit: false,
    align: "left",
    verticalAlign: "top",
    lineHeight: 1,
    letterSpacing: 0,
    paint: { kind: "solid", color: white },
    padding: 0,
    path: "none",
    pathRadius: 50,
    ...overrides,
  };
}

function draw(
  context: FakeContext,
  style: TextStyle,
  width = 200,
  height = 100,
  scale = 1,
) {
  return drawText(
    fakeCanvas(context, width, height),
    style,
    face,
    width,
    height,
    scale,
  );
}

describe("createTextCanvas", () => {
  const saved = {
    offscreen: Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas"),
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
  };
  afterEach(() => {
    for (const [key, name] of [
      ["offscreen", "OffscreenCanvas"],
      ["document", "document"],
    ] as const) {
      const descriptor = saved[key];
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor);
      } else {
        delete (globalThis as Record<string, unknown>)[name];
      }
    }
  });

  it("prefers an OffscreenCanvas when there is one", () => {
    class FakeOffscreen {
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
      }
    }
    Object.assign(globalThis, { OffscreenCanvas: FakeOffscreen });
    const canvas = createTextCanvas(30, 40);
    assert.ok(canvas instanceof FakeOffscreen);
    assert.equal(canvas.width, 30);
    assert.equal(canvas.height, 40);
  });

  it("falls back to a document canvas element", () => {
    delete (globalThis as Record<string, unknown>).OffscreenCanvas;
    const created: string[] = [];
    Object.assign(globalThis, {
      document: {
        createElement: (tag: string) => {
          created.push(tag);
          return { width: 0, height: 0 };
        },
      },
    });
    const canvas = createTextCanvas(12, 34);
    assert.deepEqual(created, ["canvas"]);
    assert.deepEqual(
      { width: canvas?.width, height: canvas?.height },
      { width: 12, height: 34 },
    );
  });

  it("returns undefined without either", () => {
    delete (globalThis as Record<string, unknown>).OffscreenCanvas;
    delete (globalThis as Record<string, unknown>).document;
    assert.equal(createTextCanvas(1, 1), undefined);
  });
});

describe("layoutTextStyle", () => {
  it("measures in the face at each size and upper-cases All Caps text", () => {
    const context = new SpacingContext();
    context.letterSpacing = "5px";
    const layout = layoutTextStyle(
      context as unknown as CanvasRenderingContext2D,
      textStyle({ text: "ab", allCaps: true, fontSize: 10 }),
      face,
      200,
      100,
      2,
    );
    assert.equal(context.letterSpacing, "0px");
    assert.equal(layout.fontSize, 20);
    assert.equal(layout.lines[0].text, "AB");
    assert.ok(context.fonts.every((font) => font.includes("20px")));
  });
});

describe("drawText", () => {
  it("returns undefined when the canvas has no 2D context", () => {
    assert.equal(
      drawText(fakeCanvas(null), textStyle(), face, 10, 10, 1),
      undefined,
    );
  });

  it("clears the canvas and fills each line with a solid paint", () => {
    const context = new FakeContext();
    const layout = draw(context, textStyle({ text: "Hi" }));
    assert.deepEqual(context.calls[0], ["clearRect", 0, 0, 200, 100]);
    assert.equal(layout?.fontSize, 20);
    const fills = context.named("fillText");
    assert.equal(fills.length, 1);
    assert.equal(fills[0][1], "Hi");
    assert.equal(fills[0][4], "rgba(255,255,255,1)");
    // Without font box metrics, ascent 0.8em and descent 0.2em fill the line.
    assert.equal(fills[0][3], 16);
    assert.equal(context.shadowColor, "transparent");
    assert.equal(context.textAlign, "left");
    assert.equal(context.textBaseline, "alphabetic");
    assert.equal(context.named("strokeText").length, 0);
  });

  it("centres lines on the font's own ascent and descent", () => {
    const context = new FakeContext();
    context.fontBox = { ascent: 10, descent: 4 };
    draw(context, textStyle({ text: "Hi" }));
    assert.equal(context.named("fillText")[0][3], 13);
  });

  it("draws characters one at a time when the context can't space letters", () => {
    const context = new FakeContext();
    draw(context, textStyle({ text: "abc", letterSpacing: 0.5 }));
    const fills = context.named("fillText");
    assert.deepEqual(
      fills.map((call) => [call[1], call[2]]),
      [
        ["a", 0],
        ["b", 20],
        ["c", 40],
      ],
    );
  });

  it("lets a context with letterSpacing space whole runs itself", () => {
    const context = new SpacingContext();
    draw(context, textStyle({ text: "abc", letterSpacing: 0.5 }));
    assert.equal(context.letterSpacing, "10px");
    assert.deepEqual(
      context.named("fillText").map((call) => call[1]),
      ["abc"],
    );
  });

  it("draws justified lines word by word", () => {
    const context = new FakeContext();
    const layout = draw(
      context,
      textStyle({ text: "aa bb cc dd", align: "justify" }),
      70,
      100,
    );
    assert.ok(layout && "lines" in layout);
    const [first, ...rest] = layout.lines;
    assert.ok(first.words);
    const fills = context.named("fillText").map((call) => [call[1], call[2]]);
    // The justified line's words, then the unjustified last line whole.
    assert.deepEqual(fills, [
      ...first.words.map((word) => [word.text, word.x]),
      ...rest.map((line) => [line.text, line.x]),
    ]);
    assert.ok(first.words.length > 1);
  });

  it("underlines and strikes through each non-empty line", () => {
    const context = new FakeContext();
    draw(
      context,
      textStyle({ text: "ab\n\ncd", underline: true, strikethrough: true }),
    );
    const rects = context.named("fillRect");
    // Two decorations for each of the two non-empty lines.
    assert.equal(rects.length, 4);
    const [underline, strike] = rects;
    // Underline sits below the baseline (16), strikethrough above it.
    assert.ok((underline[2] as number) > 16);
    assert.ok((strike[2] as number) < 16);
    assert.equal(underline[3], 20);
    assert.equal(underline[4], 1.2);
  });

  it("strokes under the fill and casts the shadow from the stroke only", () => {
    const context = new FakeContext();
    draw(
      context,
      textStyle({
        text: "ab",
        underline: true,
        stroke: {
          color: black,
          width: 2,
          dash: { length: 4, gap: 3, offset: 1 },
        },
        shadow: { color: black, blur: 5, offsetX: 1, offsetY: 2 },
      }),
      200,
      100,
      2,
    );
    const names = context.calls.map((call) => call[0]);
    assert.ok(names.indexOf("strokeText") < names.indexOf("fillText"));
    const [stroke] = context.named("strokeText");
    assert.equal(stroke[4], "rgba(0,0,0,1)");
    assert.deepEqual(stroke[5], [8, 6]);
    const [fill] = context.named("fillText");
    assert.equal(fill[5], "transparent");
    assert.equal(context.named("strokeRect").length, 1);
    assert.equal(context.named("fillRect").length, 1);
    assert.deepEqual(
      context.named("setLineDash").map((call) => call.slice(1)),
      [
        [[8, 6], 0],
        [[], 2],
      ],
    );
    assert.equal(context.lineDashOffset, 0);
    assert.equal(context.lineWidth, 8);
    assert.equal(context.lineJoin, "round");
    assert.equal(context.strokeStyle, "rgba(0,0,0,1)");
  });

  it("casts the shadow from the fill without a stroke", () => {
    const context = new FakeContext();
    draw(
      context,
      textStyle({
        shadow: {
          color: { r: 1, g: 2, b: 3, a: 0.5 },
          blur: 4,
          offsetX: 3,
          offsetY: 6,
        },
      }),
      200,
      100,
      0.5,
    );
    assert.equal(context.named("fillText")[0][5], "rgba(1,2,3,0.5)");
    // Turned off again once drawn.
    assert.equal(context.shadowColor, "transparent");
    assert.equal(context.shadowBlur, 0);
    assert.equal(context.shadowOffsetX, 0);
    assert.equal(context.shadowOffsetY, 0);
  });

  it("strokes with a solid line when the stroke isn't dashed", () => {
    const context = new FakeContext();
    draw(context, textStyle({ stroke: { color: black, width: 1 } }));
    assert.deepEqual(context.named("strokeText")[0][5], []);
  });

  it("fills with a linear gradient across the box", () => {
    const context = new FakeContext();
    draw(
      context,
      textStyle({
        paint: {
          kind: "linear",
          angleDeg: 90,
          stops: [
            { offset: 0, color: white },
            { offset: 1, color: black },
          ],
        },
      }),
    );
    const gradient = context.named("fillText")[0][4] as FakeGradient;
    assert.equal(gradient.kind, "linear");
    // 90deg runs left to right through the center.
    assert.deepEqual(
      gradient.args.map((value) => Math.round(value)),
      [0, 50, 200, 50],
    );
    assert.deepEqual(gradient.stops, [
      [0, "rgba(255,255,255,1)"],
      [1, "rgba(0,0,0,1)"],
    ]);
  });

  it("fills with a radial gradient reaching the far corner", () => {
    const context = new FakeContext();
    draw(
      context,
      textStyle({
        paint: { kind: "radial", stops: [{ offset: 0.5, color: black }] },
      }),
      60,
      80,
    );
    const gradient = context.named("fillText")[0][4] as FakeGradient;
    assert.equal(gradient.kind, "radial");
    assert.deepEqual(gradient.args, [30, 40, 0, 30, 40, 50]);
    assert.deepEqual(gradient.stops, [[0.5, "rgba(0,0,0,1)"]]);
  });
});

describe("drawText on a circle", () => {
  const circle = (overrides: Partial<TextStyle> = {}) =>
    textStyle({ path: "circle", pathRadius: 50, text: "abc", ...overrides });

  it("draws each glyph rotated round the box center", () => {
    const context = new SpacingContext();
    context.letterSpacing = "3px";
    const layout = draw(
      context,
      circle({ allCaps: true, verticalAlign: "top" }),
    );
    assert.ok(layout && "glyphs" in layout);
    assert.equal(context.letterSpacing, "0px");
    const fills = context.named("fillText");
    assert.deepEqual(
      fills.map((call) => call[1]),
      ["A", "B", "C"],
    );
    // Top sits on the circle: the baseline is the radius out.
    assert.equal(fills[0][2], -5);
    assert.equal(fills[0][3], -50);
    assert.equal(context.named("rotate").length, 3);
    const transforms = context.named("setTransform");
    assert.deepEqual(transforms[0], ["setTransform", 1, 0, 0, 1, 100, 50]);
    assert.deepEqual(transforms.at(-1), ["setTransform", 1, 0, 0, 1, 0, 0]);
    assert.equal(context.named("arc").length, 0);
  });

  it("places Middle and Bottom against the circle", () => {
    const middle = new FakeContext();
    draw(middle, circle({ verticalAlign: "middle" }));
    // Ascent 16, descent 4 at 20px: centered is radius - 6.
    assert.equal(middle.named("fillText")[0][3], -44);
    const bottom = new FakeContext();
    draw(bottom, circle({ verticalAlign: "bottom" }));
    assert.equal(bottom.named("fillText")[0][3], -34);
  });

  it("maps a gradient into each glyph's rotated frame", () => {
    const context = new FakeContext();
    draw(
      context,
      circle({
        paint: {
          kind: "linear",
          angleDeg: 0,
          stops: [{ offset: 0, color: white }],
        },
      }),
    );
    const fills = context.named("fillText");
    const rotations = context.named("rotate").map((call) => call[1] as number);
    fills.forEach((call, index) => {
      const gradient = call[4] as FakeGradient;
      const [x0, y0] = gradient.args;
      // Box point (100, 100) is straight below the center; in a frame
      // rotated by `rotation` it lands at (sin, cos) × 50.
      assert.ok(Math.abs(x0 - Math.sin(rotations[index]) * 50) < 1e-9);
      assert.ok(Math.abs(y0 - Math.cos(rotations[index]) * 50) < 1e-9);
    });
    // Decorations, if any, use an unrotated gradient.
    assert.equal(
      (context.strokeStyle as FakeGradient).args.join(),
      "100,100,100,0",
    );
  });

  it("arcs underline and strikethrough along the text", () => {
    const context = new FakeContext();
    const layout = draw(
      context,
      circle({ underline: true, strikethrough: true, pathRadius: 1 }),
    );
    assert.ok(layout && "startAngle" in layout);
    const arcs = context.named("arc");
    assert.equal(arcs.length, 2);
    for (const arc of arcs) {
      assert.equal(arc[1], 100);
      assert.equal(arc[2], 50);
      assert.equal(arc[4], layout.startAngle);
      assert.equal(arc[5], layout.startAngle + layout.sweep);
    }
    // A decoration inside the center clamps to a zero radius.
    assert.equal(arcs[0][3], 0);
    assert.ok((arcs[1][3] as number) > 0);
    assert.equal(context.lineCap, "butt");
    const strokes = context.named("stroke");
    assert.ok(strokes.every((call) => call[1] === 1.2));
    assert.ok(strokes.every((call) => call[3] === "transparent"));
  });

  it("strokes glyphs and decorations first, casting the shadow from them", () => {
    const context = new FakeContext();
    draw(
      context,
      circle({
        underline: true,
        stroke: {
          color: black,
          width: 2,
          dash: { length: 5, gap: 2, offset: 3 },
        },
        shadow: { color: black, blur: 2, offsetX: 1, offsetY: 1 },
      }),
    );
    const names = context.calls.map((call) => call[0]);
    assert.ok(names.indexOf("strokeText") < names.indexOf("fillText"));
    const strokes = context.named("strokeText");
    assert.equal(strokes.length, 3);
    assert.ok(strokes.every((call) => call[4] === "rgba(0,0,0,1)"));
    assert.deepEqual(strokes[0][5], [5, 2]);
    assert.ok(
      context.named("fillText").every((call) => call[5] === "transparent"),
    );
    const arcStrokes = context.named("stroke");
    assert.equal(arcStrokes.length, 2);
    // The outline arc widens by the stroke on both sides; the fill arc doesn't.
    assert.equal(arcStrokes[0][1], 1.2 + 4);
    assert.equal(arcStrokes[0][3], "rgba(0,0,0,1)");
    assert.equal(arcStrokes[1][1], 1.2);
    assert.equal(arcStrokes[1][3], "transparent");
    assert.deepEqual(context.dash, []);
    assert.equal(context.lineJoin, "round");
    assert.equal(context.shadowColor, "transparent");
  });
});
