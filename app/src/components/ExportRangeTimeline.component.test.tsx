import { useState } from "react";
import { describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { ExportRange } from "../export-options.ts";
import { ExportRangeTimeline } from "./ExportRangeTimeline";

// 15 fps at 120 bpm: a beat is one quarter, a frame 1/7.5 of one.
const FRAME_Q = 2 / 15;

function TimelineHost({ initial }: { initial: ExportRange }) {
  const [range, setRange] = useState(initial);
  return (
    <div style={{ width: 600 }}>
      <ExportRangeTimeline
        audioPeaks={undefined}
        beatQ={1}
        bpm={120}
        clips={[]}
        fps={15}
        lanes={[]}
        mediaItems={[]}
        minimumQ={FRAME_Q}
        onRangeChange={setRange}
        onScrub={() => {}}
        onScrubbingChange={() => {}}
        playheadQ={0}
        range={range}
        totalQ={10}
      />
    </div>
  );
}

async function press(kind: "In" | "Out", key: string) {
  const marker = page.getByRole("slider", { name: `${kind} marker` });
  (marker.element() as HTMLElement).focus();
  await userEvent.keyboard(key);
  return Number(marker.element().getAttribute("aria-valuenow"));
}

describe("ExportRangeTimeline marker arrow keys", () => {
  test("step an off-beat In to the adjacent beat, never past it", async () => {
    await render(<TimelineHost initial={{ inQ: 1.2, outQ: 7.4 }} />);
    expect(await press("In", "{ArrowLeft}")).toBe(1);
    expect(await press("In", "{ArrowLeft}")).toBe(0);
  });

  test("step an off-beat In right to the next beat", async () => {
    await render(<TimelineHost initial={{ inQ: 1.6, outQ: 7.4 }} />);
    expect(await press("In", "{ArrowRight}")).toBe(2);
    expect(await press("In", "{ArrowRight}")).toBe(3);
  });

  test("step an off-beat Out left to the previous beat", async () => {
    await render(<TimelineHost initial={{ inQ: 0, outQ: 7.4 }} />);
    expect(await press("Out", "{ArrowLeft}")).toBe(7);
  });

  test("Shift steps a marker one frame", async () => {
    await render(<TimelineHost initial={{ inQ: 1.2, outQ: 7.4 }} />);
    const q = await press("In", "{Shift>}{ArrowRight}{/Shift}");
    expect(q).toBeCloseTo(1.2 + FRAME_Q, 6);
  });
});
