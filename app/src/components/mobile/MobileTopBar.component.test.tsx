import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { PhoneShell } from "../../component-test/shells.tsx";
import { emulateTouch, setViewport } from "../../component-test/viewport.ts";
import type { MobileShareButtonProps } from "./MobileShareButton";
import { MobileTopBar } from "./MobileTopBar";

// The phone top bar's Export and Share controls (#1175) on a 375px phone,
// and the whole bar on narrower ones and in landscape (#1790).
const NARROW_PHONE = { width: 375, height: 667 } as const;

const noop = () => {};

function share(
  collaboration: Partial<MobileShareButtonProps["collaboration"]> = {},
): MobileShareButtonProps {
  return {
    collaboration: {
      collaborationMode: "idle",
      collaborationView: {
        stateLabel: "Not connected",
        stateTone: "idle",
      } as MobileShareButtonProps["collaboration"]["collaborationView"],
      hasCopiedShareInvite: false,
      isStartingShare: false,
      setIsDiagnosticsDialogOpen: noop,
      setIsShareDialogOpen: noop,
      shareUrl: "",
      ...collaboration,
    },
    sharing: {
      handleDisconnectConnection: noop,
      handleStopShare: noop,
      showShareCopiedBadge: noop,
    },
  };
}

// A share started and waiting for its first peer, as the collaboration
// controller reports it.
const SHARING = share({
  collaborationMode: "sharing",
  collaborationView: {
    stateLabel: "Sharing, waiting for peer",
    stateTone: "waiting",
  } as MobileShareButtonProps["collaboration"]["collaborationView"],
  shareUrl: "https://zvid.example/#share=room",
});

const COPIED = share({
  ...SHARING.collaboration,
  hasCopiedShareInvite: true,
});

const JOINED = share({
  collaborationMode: "connected",
  collaborationView: {
    stateLabel: "Connected",
    stateTone: "live",
  } as MobileShareButtonProps["collaboration"]["collaborationView"],
});

const STARTING = share({ isStartingShare: true });

type Size = { readonly width: number; readonly height: number };

async function renderTopBar(shareProps = share(), size: Size = NARROW_PHONE) {
  await setViewport(size);
  await emulateTouch();
  return render(
    <PhoneShell
      className={
        size.width > size.height ? "app-shell--phone-landscape" : undefined
      }
    >
      <MobileTopBar
        exportSupport="supported"
        getMenuEntries={() => []}
        historyEntries={[
          { type: "item", id: "undo", label: "Undo", disabled: true },
          { type: "item", id: "redo", label: "Redo", disabled: true },
        ]}
        isExporting={false}
        isMenuOpen={false}
        onExport={noop}
        onOpenSessions={noop}
        sessionName={null}
        setIsMenuOpen={noop}
        share={shareProps}
      />
    </PhoneShell>,
  );
}

function topBar() {
  const bar = document.querySelector(".mobile-topbar");
  if (!bar) throw new Error("no .mobile-topbar");
  return bar;
}

function shareButton() {
  const button = topBar().querySelector(".mobile-share-button");
  if (!button) throw new Error("no .mobile-share-button");
  return button as HTMLButtonElement;
}

// Every control sits inside the bar, in order, without overlapping.
function expectNothingClipped(count = 7) {
  const bar = topBar().getBoundingClientRect();
  const boxes = Array.from(
    topBar().querySelectorAll(":scope > button, :scope > h1"),
  )
    .filter((element) => getComputedStyle(element).display !== "none")
    .map((element) => {
      const box = element.getBoundingClientRect();
      return {
        left: box.left,
        right: box.right,
        clipped:
          element.tagName === "BUTTON" &&
          element.scrollWidth > element.clientWidth,
      };
    });
  expect(boxes).toHaveLength(count);
  for (const [index, box] of boxes.entries()) {
    expect(box.clipped).toBe(false);
    expect(box.left).toBeGreaterThanOrEqual(bar.left);
    expect(box.right).toBeLessThanOrEqual(bar.right);
    if (index > 0) {
      expect(box.left).toBeGreaterThanOrEqual(boxes[index - 1].right);
    }
  }
}

describe("MobileTopBar", () => {
  test("Export and Share are labeled and fit a 375px top bar", async () => {
    const screen = await renderTopBar();
    const exportButton = screen.getByRole("button", { name: /^Export/ });
    expect(exportButton.element().textContent).toBe("Export");
    expect(shareButton().textContent).toBe("Share");
    await expect.element(shareButton()).toHaveAccessibleName("Share");
    expectNothingClipped();

    // A long session name ellipsizes instead of pushing either one out.
    const title = topBar().querySelector("h1") as HTMLElement;
    title.textContent =
      "A very long session name that cannot fit next to the controls";
    expectNothingClipped();
    await expect.element(exportButton).toBeVisible();
    await expect.element(shareButton()).toBeVisible();
  });

  // The control turns into the share's state, still fitting the bar.
  test("a live share's state still fits the 375px top bar", async () => {
    await renderTopBar(SHARING);
    expect(shareButton().dataset.collaborationMode).toBe("sharing");
    await expect
      .element(shareButton())
      .toHaveAccessibleName(/: Sharing, waiting for peer$/);
    expectNothingClipped();
  });

  // #1790: More was pushed out of the bar and the name squeezed to nothing.
  // `controls` counts the name and the buttons left showing.
  describe.each([
    { width: 360, height: 800, controls: 7 },
    { width: 344, height: 882, controls: 7 },
    { width: 320, height: 568, controls: 6 },
    { width: 844, height: 390, controls: 7 },
    { width: 740, height: 360, controls: 6 },
    { width: 667, height: 375, controls: 6 },
    { width: 568, height: 320, controls: 5 },
  ])("at $width×$height", ({ controls, ...size }) => {
    test.each([
      { state: "no share", props: share() },
      { state: "a share starting", props: STARTING },
      { state: "a live share", props: SHARING },
      { state: "a copied invite", props: COPIED },
      { state: "a joined share", props: JOINED },
    ])("More and the session name fit with $state", async ({ props }) => {
      const screen = await renderTopBar(props, size);
      expectNothingClipped(controls);
      const title = topBar().querySelector("h1") as HTMLElement;
      expect(title.clientWidth).toBeGreaterThanOrEqual(28);
      const more = screen
        .getByRole("button", { name: "More", exact: true })
        .element();
      const box = more.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      expect(more.contains(hit)).toBe(true);
    });
  });
});
