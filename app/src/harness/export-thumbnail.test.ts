import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  drawThumbnail,
  encodeThumbnail,
  getThumbnailFrameIndex,
  getThumbnailSize,
} from "./export-thumbnail.ts";

type ContextCall = [string, ...unknown[]];

class FakeContext {
  calls: ContextCall[] = [];
  fillStyleAtFill: unknown;
  fillStyle: unknown = "";
  fillRect(...args: unknown[]) {
    this.fillStyleAtFill = this.fillStyle;
    this.calls.push(["fillRect", ...args]);
  }
  drawImage(...args: unknown[]) {
    this.calls.push(["drawImage", ...args]);
  }
}

class FakeCanvas {
  width = 0;
  height = 0;
  context: FakeContext | null = new FakeContext();
  contextTypes: string[] = [];
  getContext(type: string) {
    this.contextTypes.push(type);
    return this.context;
  }
}

describe("getThumbnailFrameIndex", () => {
  it("picks the frame about one second in", () => {
    assert.equal(getThumbnailFrameIndex(240, 24), 24);
    assert.equal(getThumbnailFrameIndex(600, 29.97), 30);
  });

  it("picks the middle frame of exports shorter than two seconds", () => {
    assert.equal(getThumbnailFrameIndex(24, 24), 12);
    assert.equal(getThumbnailFrameIndex(5, 30), 2);
    assert.equal(getThumbnailFrameIndex(1, 30), 0);
  });

  it("stays in range for empty exports", () => {
    assert.equal(getThumbnailFrameIndex(0, 30), 0);
  });
});

describe("getThumbnailSize", () => {
  it("scales the long edge down to 640 px", () => {
    assert.deepEqual(getThumbnailSize(1920, 1080), { width: 640, height: 360 });
    assert.deepEqual(getThumbnailSize(1080, 1920), { width: 360, height: 640 });
    assert.deepEqual(getThumbnailSize(4000, 10), { width: 640, height: 2 });
  });

  it("never upscales", () => {
    assert.deepEqual(getThumbnailSize(320, 180), { width: 320, height: 180 });
  });

  it("keeps at least one pixel", () => {
    assert.deepEqual(getThumbnailSize(10_000, 1), { width: 640, height: 1 });
    assert.deepEqual(getThumbnailSize(0, 0), { width: 1, height: 1 });
  });
});

describe("drawThumbnail", () => {
  const originalDocument = Object.getOwnPropertyDescriptor(
    globalThis,
    "document",
  );
  let created: FakeCanvas[];
  let nextContext: FakeContext | null | undefined;

  beforeEach(() => {
    created = [];
    nextContext = undefined;
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: {
        createElement(tag: string) {
          assert.equal(tag, "canvas");
          const canvas = new FakeCanvas();
          if (nextContext !== undefined) canvas.context = nextContext;
          created.push(canvas);
          return canvas;
        },
      },
    });
  });

  afterEach(() => {
    if (originalDocument) {
      Object.defineProperty(globalThis, "document", originalDocument);
    } else {
      delete (globalThis as { document?: unknown }).document;
    }
  });

  it("draws the source scaled onto a black thumbnail canvas", () => {
    const source = { width: 1920, height: 1080 } as HTMLCanvasElement;
    const thumbnail = drawThumbnail(source) as unknown as FakeCanvas;

    assert.equal(created.length, 1);
    assert.equal(thumbnail, created[0]);
    assert.equal(thumbnail.width, 640);
    assert.equal(thumbnail.height, 360);
    assert.deepEqual(thumbnail.contextTypes, ["2d"]);
    const context = thumbnail.context as FakeContext;
    assert.equal(context.fillStyleAtFill, "black");
    assert.deepEqual(context.calls, [
      ["fillRect", 0, 0, 640, 360],
      ["drawImage", source, 0, 0, 640, 360],
    ]);
  });

  it("keeps small sources at their own size", () => {
    const source = { width: 320, height: 180 } as HTMLCanvasElement;
    const thumbnail = drawThumbnail(source) as unknown as FakeCanvas;

    assert.equal(thumbnail.width, 320);
    assert.equal(thumbnail.height, 180);
    assert.deepEqual((thumbnail.context as FakeContext).calls[1], [
      "drawImage",
      source,
      0,
      0,
      320,
      180,
    ]);
  });

  it("throws when the 2D context is unavailable", () => {
    nextContext = null;
    const source = { width: 100, height: 100 } as HTMLCanvasElement;

    assert.throws(() => drawThumbnail(source), {
      message: "Canvas 2D context is unavailable.",
    });
  });
});

describe("encodeThumbnail", () => {
  function canvasYielding(blob: Blob | null) {
    const requests: [string, number][] = [];
    const canvas = {
      toBlob(callback: BlobCallback, type: string, quality: number) {
        requests.push([type, quality]);
        queueMicrotask(() => callback(blob));
      },
    } as unknown as HTMLCanvasElement;
    return { canvas, requests };
  }

  it("encodes the thumbnail as a JPEG and returns its bytes", async () => {
    const { canvas, requests } = canvasYielding(
      new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], {
        type: "image/jpeg",
      }),
    );

    const bytes = await encodeThumbnail(canvas);

    assert.deepEqual(requests, [["image/jpeg", 0.85]]);
    assert.ok(bytes instanceof Uint8Array);
    assert.deepEqual([...bytes], [0xff, 0xd8, 0xff, 0xd9]);
  });

  it("rejects when the canvas yields no blob", async () => {
    const { canvas } = canvasYielding(null);

    await assert.rejects(encodeThumbnail(canvas), {
      message: "Cannot encode the export thumbnail.",
    });
  });

  it("rejects when the canvas yields an empty blob", async () => {
    const { canvas } = canvasYielding(new Blob([]));

    await assert.rejects(encodeThumbnail(canvas), {
      message: "Cannot encode the export thumbnail.",
    });
  });
});
