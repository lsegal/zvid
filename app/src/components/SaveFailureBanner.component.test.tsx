import { describe, expect, test } from "vitest";
import { render } from "vitest-browser-react";
import { DesktopShell } from "../component-test/shells.tsx";
import { createSaveHealth } from "../save-health.ts";
import {
  SAVE_FAILURE_CONSEQUENCE,
  SAVE_FAILURE_TITLE,
  SaveFailureBanner,
} from "./SaveFailureBanner";

// A failing save must not pass as a status message (#1715): the banner stays
// until a save succeeds and the tab asks before it closes.

const CLOSING_ERROR =
  "Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing.";

function cancelsUnload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("SaveFailureBanner", () => {
  test("stays up while saves fail and clears when one succeeds", async () => {
    const health = createSaveHealth();
    let exported = 0;
    let retried = 0;
    const screen = await render(
      <DesktopShell>
        <SaveFailureBanner
          health={health}
          onExport={() => {
            exported += 1;
          }}
        />
      </DesktopShell>,
    );
    expect(screen.container.querySelector(".save-failure-banner")).toBeNull();
    expect(cancelsUnload()).toBe(false);

    health.reportFailure("autosave", new Error(CLOSING_ERROR), () => {
      retried += 1;
    });
    const alert = screen.getByRole("alert");
    await expect.element(alert).toBeVisible();
    const text = alert.element().textContent;
    expect(text).toContain(SAVE_FAILURE_TITLE);
    expect(text).toContain(CLOSING_ERROR);
    expect(text).toContain(SAVE_FAILURE_CONSEQUENCE);
    expect(cancelsUnload()).toBe(true);

    await screen.getByRole("button", { name: "Try again" }).click();
    expect(retried).toBe(1);
    await screen.getByRole("button", { name: "Export project" }).click();
    expect(exported).toBe(1);
    // Still failing until a save actually succeeds.
    await expect.element(alert).toBeInTheDocument();

    health.reportSuccess("autosave");
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    expect(cancelsUnload()).toBe(false);
  });
});
