import { afterEach, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { query, queryAll, renderApp } from "../../component-test/app.tsx";
import {
  type MidiAccessLike,
  type MidiInputPort,
  midiInputHub,
} from "../../midi-input/input-hub.ts";
import {
  DEFAULT_RECORD_SOURCE_PREFS,
  setRecordSourcePrefs,
} from "../../recording/record-source.ts";

// MIDI activity lights (#1693): the top bar's IN light for the inputs MIDI
// plays from, a light beside each device a take records from in the Record
// panel, and one beside each device in the device list.
const TEST_TIMEOUT = 60_000;

function connectedPort(id: string, name: string): MidiInputPort {
  return { id, name, state: "connected", onmidimessage: null };
}

const keys = connectedPort("keys", "Test Keys");
const pads = connectedPort("pads", "Test Pads");
let ports: MidiInputPort[] = [];
const access: MidiAccessLike = {
  inputs: { values: () => ports },
  onstatechange: null,
};

// Sends `bytes` every 20 ms, so a light stays lit while it's checked.
function keepSending(port: MidiInputPort, ...bytes: number[]) {
  const send = () => port.onmidimessage?.({ data: new Uint8Array(bytes) });
  send();
  const timer = setInterval(send, 20);
  return () => clearInterval(timer);
}

const light = (scope: string, device: string) =>
  document.querySelector(`${scope} [data-midi-activity="${device}"]`);
const lit = (scope: string, device: string) =>
  light(scope, device)?.getAttribute("data-active");
const GLOBAL = ".topbar";
const RECORD = ".record-midi-panel__devices";
const LIST = ".piano-roll__midi-device-list";

beforeEach(() => {
  ports = [keys, pads];
  (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess = async () =>
    access;
});

afterEach(async () => {
  await userEvent.keyboard("{Escape}");
  midiInputHub.chooseDevice(null);
  midiInputHub.setEnabled(false);
  setRecordSourcePrefs(DEFAULT_RECORD_SOURCE_PREFS);
});

// A session with one source track, its Record panel on the MIDI tab.
async function openRecordMidi() {
  await renderApp();
  await page
    .getByRole("button", { name: "Track", exact: true })
    .first()
    .click();
  await expect
    .poll(() => queryAll(".track-row--source[data-source-track-id]").length)
    .toBe(1);
  await page.getByRole("button", { name: "Record", exact: true }).click();
  // The IN light shows only while MIDI is on.
  expect(light(GLOBAL, "all")).toBeNull();
  midiInputHub.setEnabled(true);
  await page.getByRole("tab", { name: "MIDI" }).click();
  await expect.poll(() => midiInputHub.getState().inputs.length).toBe(2);
}

test(
  "the IN light and the chosen device's Record light flash, and others stay off",
  async () => {
    await openRecordMidi();
    await expect.poll(() => lit(GLOBAL, "all")).toBe("false");
    const globalLight = light(GLOBAL, "all");
    expect(globalLight?.getAttribute("role")).toBe("img");
    expect(globalLight?.getAttribute("aria-live")).toBe("off");
    expect(globalLight?.getAttribute("aria-label")).toBe(
      "MIDI in: nothing received yet",
    );

    // With every device chosen, each has its light in Record.
    await expect.poll(() => lit(RECORD, "keys")).toBe("false");
    await expect.poll(() => lit(RECORD, "pads")).toBe("false");

    midiInputHub.chooseDevice({ id: "keys", name: "Test Keys" });
    await expect.poll(() => light(RECORD, "pads")).toBeNull();
    expect(query(RECORD).textContent).toBe("Test Keys");

    // A device that isn't chosen lights nothing.
    let stop = keepSending(pads, 0x90, 36, 90);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(lit(GLOBAL, "all")).toBe("false");
    expect(lit(RECORD, "keys")).toBe("false");
    stop();

    stop = keepSending(keys, 0x90, 60, 100);
    await expect.poll(() => lit(GLOBAL, "all")).toBe("true");
    await expect.poll(() => lit(RECORD, "keys")).toBe("true");
    stop();
    // It goes out once the messages stop.
    await expect.poll(() => lit(GLOBAL, "all")).toBe("false");
    await expect.poll(() => lit(RECORD, "keys")).toBe("false");

    const tooltip = light(GLOBAL, "all")?.getAttribute("title") ?? "";
    expect(tooltip).toMatch(
      /^MIDI in: Test Keys, Note On, channel 1, note 60, velocity 100, (just now|[\d.]+ s ago)$/,
    );
  },
  TEST_TIMEOUT,
);

test(
  "the device list lights each device as it sends, chosen or not, and follows hot-plug",
  async () => {
    await openRecordMidi();
    midiInputHub.chooseDevice({ id: "keys", name: "Test Keys" });
    await userEvent.click(page.getByRole("combobox", { name: "MIDI device" }));
    await expect.poll(() => lit(LIST, "pads")).toBe("false");
    await expect.poll(() => lit(LIST, "keys")).toBe("false");
    // The options keep the device's name alone.
    await expect
      .element(page.getByRole("option", { name: "Test Pads", exact: true }))
      .toBeInTheDocument();

    const stop = keepSending(pads, 0xb0, 7, 100);
    await expect.poll(() => lit(LIST, "pads")).toBe("true");
    expect(lit(LIST, "keys")).toBe("false");
    expect(lit(GLOBAL, "all")).toBe("false");
    stop();

    ports = [keys];
    access.onstatechange?.();
    await expect.poll(() => light(LIST, "pads")).toBeNull();
    expect(light(LIST, "keys")).not.toBeNull();

    // Closing the list lets go of the device nothing plays from.
    await userEvent.keyboard("{Escape}");
    ports = [keys, pads];
    access.onstatechange?.();
    await expect.poll(() => midiInputHub.getState().inputs.length).toBe(2);
    expect(pads.onmidimessage).toBeNull();
  },
  TEST_TIMEOUT,
);
