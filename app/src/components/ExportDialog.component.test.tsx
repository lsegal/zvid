import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { INITIAL_PROJECT_STATE, signatureById } from "../app/constants.ts";
import type { ProjectState } from "../app/types.ts";
import { setViewport } from "../component-test/viewport.ts";
import { createFillClip } from "../fill-clip.ts";
import type { Harness, SaveTarget } from "../harness/contracts.ts";
import { useExport, useExportState } from "../hooks/useExport.ts";
import {
  MAX_CANVAS_DIMENSION,
  MIN_CANVAS_DIMENSION,
} from "../session-settings.ts";
import { ExportDialog } from "./ExportDialog";

// Export opens a dialog pre-filled with the Session Settings, where the
// output can be overridden for this export only. The overrides are kept for
// the next Export while the Session Settings stay as they were.

// The default 1920x1080, 30 fps session with one fill clip, so it has
// something to export.
const PROJECT: ProjectState = {
  ...INITIAL_PROJECT_STATE,
  clips: [
    createFillClip({
      id: "fill-1",
      laneId: INITIAL_PROJECT_STATE.lanes[0].id,
      startQ: 0,
      durationQ: 8,
      bpm: INITIAL_PROJECT_STATE.bpm,
      tint: "#334",
      accent: "#f80",
    }),
  ],
};

// The app's wiring of the Export button to useExport and the dialog.
function ExportHost({ project = PROJECT }: { project?: ProjectState }) {
  const exportState = useExportState();
  const [isPlaying, setIsPlaying] = useState(false);
  const [, setStatus] = useState("");
  const { openExportDialog, exportDialog } = useExport({
    ...exportState,
    project,
    mediaItems: [],
    audioPeaks: undefined,
    signature: signatureById(project.signatureId),
    beatUnit: 1,
    isPlaying,
    setIsPlaying,
    setStatus,
  });
  return (
    <>
      <button onClick={openExportDialog} type="button">
        Export
      </button>
      <ExportDialog model={exportDialog} />
    </>
  );
}

async function openExportDialog() {
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  return dialog;
}

// Picks an option from one of the dialog's dropdowns, then waits for it to
// close: while its listbox is open the dialog is hidden from the
// accessibility tree, so reading the dialog right away can miss it.
async function pick(dialog: Locator, name: string, option: string) {
  await dialog.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
}

function frameRate(dialog: Locator) {
  return dialog.getByRole("combobox", { name: "Frame rate" });
}

function modifiedDots(dialog: Locator) {
  return dialog.getByRole("img", { name: "Changed from Session Settings" });
}

function modifiedDot(dialog: Locator, field: string) {
  return dialog
    .element()
    .querySelector(
      `[data-export-field="${field}"] [aria-label="Changed from Session Settings"]`,
    );
}

describe("ExportDialog", () => {
  // The dialog's preview renders the session live, so each step is slower
  // than in a static dialog.
  test("opens pre-filled with Session Settings, and overrides leave them unchanged", {
    timeout: 60_000,
  }, async () => {
    // Tall enough for the whole dialog.
    await setViewport({ width: 1600, height: 1200 });
    await render(<ExportHost />);

    let dialog = await openExportDialog();
    await expect.element(dialog.getByLabelText("Width")).toHaveValue(1920);
    await expect.element(dialog.getByLabelText("Height")).toHaveValue(1080);
    await expect.element(frameRate(dialog)).toHaveTextContent("30 fps");
    await expect
      .element(dialog.getByLabelText("File name"))
      .toHaveValue(expect.stringMatching(/\.mp4$/));
    expect(modifiedDots(dialog).elements()).toHaveLength(0);

    // Override the size, frame rate and codec for this export.
    await pick(dialog, "Resolution preset", "720p 16:9");
    await pick(dialog, "Frame rate", "60 fps");
    await pick(dialog, "Video codec", "Auto (best available)");
    expect(modifiedDot(dialog, "resolution")).not.toBeNull();
    expect(modifiedDot(dialog, "fps")).not.toBeNull();

    // Closing keeps the overrides for the next Export.
    await dialog.getByRole("button", { name: "Dismiss dialog" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    dialog = await openExportDialog();
    await expect.element(frameRate(dialog)).toHaveTextContent("60 fps");
    await expect.element(dialog.getByLabelText("Width")).toHaveValue(1280);

    // A WebM codec switches the file name to .webm.
    await pick(dialog, "Video codec", "VP9 (WebM)");
    await expect
      .element(dialog.getByLabelText("File name"))
      .toHaveValue(expect.stringMatching(/\.webm$/));

    // Reset restores the Session Settings, which never changed.
    await dialog
      .getByRole("button", { name: "Reset to session settings" })
      .click();
    await expect.element(frameRate(dialog)).toHaveTextContent("30 fps");
    await expect.element(dialog.getByLabelText("Width")).toHaveValue(1920);
    await expect.element(dialog.getByLabelText("Height")).toHaveValue(1080);
    await expect
      .element(dialog.getByLabelText("File name"))
      .toHaveValue(expect.stringMatching(/\.mp4$/));
    expect(modifiedDots(dialog).elements()).toHaveLength(0);
  });

  test("bounds Width and Height to the canvas sizes validation accepts", {
    timeout: 60_000,
  }, async () => {
    await setViewport({ width: 1600, height: 1200 });
    await render(<ExportHost />);

    const dialog = await openExportDialog();
    for (const label of ["Width", "Height"]) {
      const input = dialog.getByLabelText(label, { exact: true });
      await expect
        .element(input)
        .toHaveAttribute("min", String(MIN_CANVAS_DIMENSION));
      await expect
        .element(input)
        .toHaveAttribute("max", String(MAX_CANVAS_DIMENSION));
    }
  });

  test("rejects a custom bitrate below 0.5 Mbps", {
    timeout: 60_000,
  }, async () => {
    await setViewport({ width: 1600, height: 1200 });
    await render(<ExportHost />);

    const dialog = await openExportDialog();
    await pick(dialog, "Quality", "Custom");
    const bitrate = dialog.getByLabelText("Video bitrate (Mbps)");
    const exportButton = dialog.getByRole("button", {
      name: "Export",
      exact: true,
    });

    await bitrate.fill("0.001");
    await expect
      .element(dialog.getByText("Bitrate must be at least 0.5 Mbps."))
      .toBeVisible();
    await expect.element(exportButton).toBeDisabled();
    // The hint never echoes an invalid bitrate as "0 Mbps".
    await expect.element(dialog.getByText("0 Mbps")).not.toBeInTheDocument();

    await bitrate.fill("0.5");
    await expect
      .element(dialog.getByText("Bitrate must be at least 0.5 Mbps."))
      .not.toBeInTheDocument();
    await expect.element(exportButton).toBeEnabled();
    await expect.element(dialog.getByText("0.5 Mbps")).toBeVisible();
  });

  test("rejects a custom bitrate above 200 Mbps", {
    timeout: 60_000,
  }, async () => {
    await setViewport({ width: 1600, height: 1200 });
    await render(<ExportHost />);

    const dialog = await openExportDialog();
    await pick(dialog, "Quality", "Custom");
    const bitrate = dialog.getByLabelText("Video bitrate (Mbps)");
    const exportButton = dialog.getByRole("button", {
      name: "Export",
      exact: true,
    });
    await expect.element(bitrate).toHaveAttribute("max", "200");

    await bitrate.fill("1000");
    await expect
      .element(dialog.getByText("Bitrate must be at most 200 Mbps."))
      .toBeVisible();
    await expect.element(exportButton).toBeDisabled();
    await expect.element(dialog.getByText("1000 Mbps")).not.toBeInTheDocument();
    // No file size is estimated from an invalid bitrate.
    await expect.element(dialog.getByText(/≈/)).not.toBeInTheDocument();

    await bitrate.fill("200");
    await expect
      .element(dialog.getByText("Bitrate must be at most 200 Mbps."))
      .not.toBeInTheDocument();
    await expect.element(exportButton).toBeEnabled();
    await expect.element(dialog.getByText("200 Mbps")).toBeVisible();
    await expect.element(dialog.getByText(/≈/)).toBeVisible();
  });

  // Letters typed into a dropdown are its type-ahead, so they leave In and
  // Out alone, and Space plays the preview without opening the list (#1976).
  test("its dropdowns keep their keys from the range shortcuts", {
    timeout: 60_000,
  }, async () => {
    await setViewport({ width: 1600, height: 1200 });
    await render(<ExportHost />);
    const dialog = await openExportDialog();
    const inField = dialog.getByLabelText("In timecode");
    const outField = dialog.getByLabelText("Out timecode");
    await inField.fill("1");
    await userEvent.keyboard("{Enter}");
    const inValue = (inField.element() as HTMLInputElement).value;
    const outValue = (outField.element() as HTMLInputElement).value;
    expect(inValue).not.toBe("00:00:00");

    // A focused dropdown, with its list closed.
    const codec = dialog.getByRole("combobox", { name: "Video codec" });
    (codec.element() as HTMLElement).focus();
    await userEvent.keyboard("o");
    await userEvent.keyboard("i");
    await expect.element(outField).toHaveValue(outValue);
    await expect.element(inField).toHaveValue(inValue);

    // Space plays the preview and leaves the list closed.
    const body = dialog.element().querySelector(".export-dialog__body");
    (codec.element() as HTMLElement).focus();
    await userEvent.keyboard(" ");
    await expect.poll(() => body?.getAttribute("data-playing")).toBe("true");
    expect(page.getByRole("listbox").elements()).toHaveLength(0);
    await userEvent.keyboard(" ");
    await expect.poll(() => body?.getAttribute("data-playing")).toBe("false");

    // An open list's type-ahead.
    await frameRate(dialog).click();
    await expect.element(page.getByRole("listbox")).toBeVisible();
    await userEvent.keyboard("o");
    await userEvent.keyboard("i");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("listbox")).not.toBeInTheDocument();
    await expect.element(outField).toHaveValue(outValue);
    await expect.element(inField).toHaveValue(inValue);
  });

  describe("Share", () => {
    const EXPORTED = new Blob(["mp4 bytes"], { type: "video/mp4" });
    let saved: { blob: Blob; target: SaveTarget }[] = [];
    let restore: (() => void)[] = [];

    afterEach(() => {
      for (const undo of restore.reverse()) {
        undo();
      }
      restore = [];
      saved = [];
    });

    // A web harness whose export finishes at once with `exported`, saved
    // through a download.
    function stubHarness(exported = EXPORTED) {
      const previous = window.harness;
      window.harness = {
        id: "web",
        capabilities: {},
        prepareSave: async (filename: string) => ({
          kind: "download",
          filename,
        }),
        saveBlob: async (blob: Blob, target: SaveTarget) => {
          saved.push({ blob, target });
          return "download";
        },
        exportVideo: async (request) => {
          saved.push({ blob: exported, target: request.saveTarget });
          return {
            encoding: {},
            summary: "1920×1080 · 30 fps",
            bytes: exported.size,
            mimeType: exported.type,
            muxedWith: "zvidlib",
            saveMethod: "download",
            blob: exported,
          };
        },
      } as Partial<Harness> as Harness;
      restore.push(() => {
        window.harness = previous;
      });
    }

    // Replaces the browser's Web Share API for the test.
    function stubWebShare(stub: Pick<Navigator, "canShare" | "share">) {
      for (const key of ["canShare", "share"] as const) {
        const own = Object.getOwnPropertyDescriptor(navigator, key);
        Object.defineProperty(navigator, key, {
          configurable: true,
          value: stub[key],
        });
        restore.push(() => {
          if (own) {
            Object.defineProperty(navigator, key, own);
          } else {
            delete (navigator as Partial<Navigator>)[key];
          }
        });
      }
    }

    const SHARE = "Share the video to apps such as Instagram and TikTok";

    async function exportVideo(project = PROJECT) {
      await setViewport({ width: 1600, height: 1200 });
      await render(<ExportHost project={project} />);
      const dialog = await openExportDialog();
      await dialog.getByRole("button", { name: "Export", exact: true }).click();
      await expect
        .element(dialog.getByRole("button", { name: "Close", exact: true }))
        .toBeVisible();
      return dialog;
    }

    test("opens the share sheet with the exported video", {
      timeout: 60_000,
    }, async () => {
      stubHarness();
      const share = vi.fn(async (_data?: ShareData) => {});
      stubWebShare({
        canShare: (data?: ShareData) =>
          Boolean(data?.files?.every((file) => file.type === "video/mp4")),
        share,
      });
      const dialog = await exportVideo();

      await dialog.getByRole("button", { name: SHARE }).click();
      await expect.poll(() => share.mock.calls.length).toBe(1);
      const files = share.mock.calls[0][0]?.files ?? [];
      expect(files).toHaveLength(1);
      expect(files[0].name).toMatch(/\.mp4$/);
      expect(files[0].type).toBe("video/mp4");
      // The exported bytes as they were saved, not a new render.
      expect(await files[0].text()).toBe(await EXPORTED.text());
      // Only the export's own save; nothing downloaded again.
      expect(saved).toHaveLength(1);
    });

    test("shows the icon next to its label, as tall as its neighbors", {
      timeout: 60_000,
    }, async () => {
      stubHarness();
      stubWebShare({ canShare: () => true, share: async () => {} });
      const dialog = await exportVideo();

      const share = dialog.getByRole("button", { name: SHARE }).element();
      expect(share.textContent).toBe("Share");
      const icon = share.querySelector("svg");
      expect(icon).not.toBeNull();
      expect(share.firstElementChild).toBe(icon);
      const close = dialog
        .getByRole("button", { name: "Close", exact: true })
        .element();
      expect(share.getBoundingClientRect().height).toBe(
        close.getBoundingClientRect().height,
      );
    });

    test("closing the share sheet is not an error", {
      timeout: 60_000,
    }, async () => {
      stubHarness();
      const share = vi.fn(async () => {
        throw new DOMException("Share canceled", "AbortError");
      });
      stubWebShare({ canShare: () => true, share });
      const dialog = await exportVideo();

      await dialog.getByRole("button", { name: SHARE }).click();
      await expect.poll(() => share.mock.calls.length).toBe(1);
      await share.mock.results[0].value.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 50));
      // A failed share would replace the export's message.
      expect(dialog.getByRole("status").element().textContent).toMatch(
        /^Exported /,
      );
    });

    test("downloads the video where files can't be shared", {
      timeout: 60_000,
    }, async () => {
      stubHarness();
      const share = vi.fn(async () => {});
      stubWebShare({ canShare: () => false, share });
      const dialog = await exportVideo();

      await dialog.getByRole("button", { name: SHARE }).click();
      await expect.poll(() => saved.length).toBe(2);
      expect(share).not.toHaveBeenCalled();
      expect(saved[1].target).toEqual({
        kind: "download",
        filename: expect.stringMatching(/\.mp4$/),
      });
      expect(await saved[1].blob.text()).toBe(await EXPORTED.text());
    });
  });
});
