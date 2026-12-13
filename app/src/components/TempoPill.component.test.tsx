import { useState } from "react";
import { describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { INITIAL_PROJECT_STATE } from "../app/constants.ts";
import type { ProjectState } from "../app/types.ts";
import { DesktopShell } from "../component-test/shells.tsx";
import { TempoPill } from "./TempoPill";

// A fractional tempo, as imported from a Live set or a session file, survives
// confirming the BPM editor without typing (#1696).

async function renderPill(initialBpm: number) {
  const commits: string[] = [];
  let current: ProjectState = { ...INITIAL_PROJECT_STATE, bpm: initialBpm };
  function Harness() {
    const [project, setProject] = useState(current);
    return (
      <TempoPill
        bpm={project.bpm}
        commitProjectChange={(label, updater) => {
          commits.push(label);
          current = updater(current);
          setProject(current);
        }}
      />
    );
  }
  const screen = await render(
    <DesktopShell>
      <Harness />
    </DesktopShell>,
  );
  const readout = () =>
    screen.container.querySelector(".tempo-pill__readout") as HTMLElement;
  const input = screen.getByRole("textbox", { name: "Tempo in BPM" });
  const bpm = () => current.bpm;
  return { screen, readout, input, commits, bpm };
}

describe("TempoPill", () => {
  test("shows a fractional tempo with one decimal", async () => {
    const { readout } = await renderPill(127.5);
    expect(readout().textContent).toBe("127.5 BPM");
    expect(readout().getAttribute("aria-label")).toBe(
      "Tempo 127.5 BPM. Edit value",
    );
  });

  test("confirming the editor unchanged with Enter keeps the tempo and adds no undo step", async () => {
    const { readout, input, commits, bpm } = await renderPill(127.5);
    readout().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveFocus();
    await expect.element(input).toHaveValue("127.5");
    await userEvent.keyboard("{Enter}");
    await expect.element(input).not.toBeInTheDocument();
    expect(bpm()).toBe(127.5);
    expect(commits).toEqual([]);
    expect(readout().textContent).toBe("127.5 BPM");
  });

  test("blurring the editor unchanged keeps the tempo", async () => {
    const { readout, input, commits, bpm } = await renderPill(127.25);
    readout().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveFocus();
    await expect.element(input).toHaveValue("127.3");
    (input.element() as HTMLInputElement).blur();
    await expect.element(input).not.toBeInTheDocument();
    expect(bpm()).toBe(127.25);
    expect(commits).toEqual([]);
  });

  test("a typed tempo still rounds and commits one undo step", async () => {
    const { readout, input, commits, bpm } = await renderPill(127.5);
    readout().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveFocus();
    await userEvent.keyboard("140.4{Enter}");
    await expect.poll(() => readout().textContent).toBe("140 BPM");
    expect(bpm()).toBe(140);
    expect(commits).toEqual(["Adjust BPM"]);
  });
});
