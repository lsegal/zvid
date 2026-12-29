import { readFile } from "node:fs/promises";
import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { addLayers } from "./layers.ts";
import { waitForSave } from "./saved-session.ts";
import { startSignalingServer } from "./signaling-server.ts";

// Playwright, not a component test: it shares a session between two browser
// contexts over a real signaling server and WebRTC.
//
// Sharing between two browser contexts: separate storage, so no
// BroadcastChannel shortcut between them, and everything has to go through
// the signaling server and WebRTC, like two different browsers.
const VIDEO = new URL("./fixtures/test-pattern.mp4", import.meta.url);

// Chromium hides host ICE candidates behind mDNS names by default, which
// headless CI can't resolve; the contexts share a machine, so plain host
// candidates are enough to connect them.
test.use({
  launchOptions: {
    args: ["--disable-features=WebRtcHideLocalIpsWithMdns"],
  },
});

// A well-formed share secret (128 bits, base64url) for rooms no host opened.
// Joins without one are refused before the room is opened.
const SECRET_FRAGMENT = `#password=${"Zv1d".repeat(6)}`;

let signaling: Awaited<ReturnType<typeof startSignalingServer>>;
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  signaling = await startSignalingServer();
});

test.afterAll(async () => {
  await signaling.close();
});

test.afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
});

async function openApp(
  browser: Browser,
  path = "/",
  {
    blockableServe = false,
    clock = false,
    signalingUrl = signaling.url,
    storedSettings,
  }: {
    blockableServe?: boolean;
    clock?: boolean;
    signalingUrl?: string;
    storedSettings?: Record<string, string>;
  } = {},
) {
  const context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
  });
  contexts.push(context);
  await recordMediaLabels(context);
  if (blockableServe) {
    await blockableMediaServe(context);
  }
  // Point this tab's signaling override at the local server.
  await context.addInitScript((url) => {
    window.sessionStorage.setItem("zvid-signaling-override", url);
  }, signalingUrl);
  if (storedSettings) {
    await context.addInitScript((settings) => {
      window.localStorage.setItem("zvid-collaboration", settings);
    }, JSON.stringify(storedSettings));
  }
  const page = await context.newPage();
  // A fake clock lets a test skip the connection timeouts instead of
  // waiting them out; time still runs normally until it fast-forwards.
  if (clock) {
    await page.clock.install();
  }
  await page.goto(path);
  await expect(layerNames(page).first()).toBeVisible();
  return page;
}

function layerNames(page: Page) {
  return page.locator("[data-layer-header-id] .track-label__select > span");
}

// Records every media label the header shows, so a test can check that a
// joiner never reported syncing media as offline.
async function recordMediaLabels(context: BrowserContext) {
  await context.addInitScript(() => {
    const labels: string[] = [];
    Object.assign(window, { __mediaLabels: labels });
    new MutationObserver(() => {
      for (const label of document.querySelectorAll(".track-label__offline")) {
        const text = label.textContent ?? "";
        if (labels.at(-1) !== text) {
          labels.push(text);
        }
      }
    }).observe(document, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  });
}

// Lets a test stop a host from serving media: while blocked, reads from the
// media cache (OPFS files, or the IndexedDB blob store without OPFS) find
// nothing and fetches of local blob URLs fail, which are the places the host
// reads a file it sends to a peer.
async function blockableMediaServe(context: BrowserContext) {
  await context.addInitScript(() => {
    const state = { blocked: false };
    Object.assign(window, { __mediaServe: state });
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (query) {
      // An empty array is a valid key no entry uses.
      return get.call(
        this,
        state.blocked && this.name === "media" ? [] : query,
      );
    };
    if (typeof FileSystemFileHandle !== "undefined") {
      const getFile = FileSystemFileHandle.prototype.getFile;
      FileSystemFileHandle.prototype.getFile = function () {
        return state.blocked
          ? Promise.reject(new DOMException("Blocked", "NotFoundError"))
          : getFile.call(this);
      };
    }
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return state.blocked && url.startsWith("blob:")
        ? Promise.resolve(new Response(null, { status: 404 }))
        : fetch(input, init);
    };
  });
}

function setMediaServeBlocked(page: Page, blocked: boolean) {
  return page.evaluate((value) => {
    (
      window as unknown as { __mediaServe: { blocked: boolean } }
    ).__mediaServe.blocked = value;
  }, blocked);
}

function offlineLabel(page: Page) {
  return page.locator(".track-label__offline");
}

function mediaLabels(page: Page) {
  return page.evaluate(
    () => (window as unknown as { __mediaLabels: string[] }).__mediaLabels,
  );
}

function connectionStatus(page: Page) {
  return page.locator(".collaboration-status");
}

async function renameLayer(page: Page, id: string, name: string) {
  const header = page.locator(`[data-layer-header-id="${id}"]`);
  await header.scrollIntoViewIfNeeded();
  await header.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename…", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Layer name" });
  await input.fill(name);
  await input.press("Enter");
}

// `place` also puts the source clip on the timeline; without it the video is
// only on a source track.
async function dropVideo(page: Page, { place = true } = {}) {
  const base64 = (await readFile(VIDEO)).toString("base64");
  const dataTransfer = await page.evaluateHandle((data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([bytes], "test-pattern.mp4", { type: "video/mp4" }),
    );
    return transfer;
  }, base64);
  const target = '[data-source-track-drop-target="new-track"]';
  for (const type of ["dragenter", "dragover", "drop"]) {
    await page.dispatchEvent(target, type, { dataTransfer });
  }
  await expect(page.locator(".source-span")).toHaveCount(1, {
    timeout: 30_000,
  });
  if (!place) {
    return;
  }
  // Ctrl/Cmd+click places the source clip on the timeline.
  await page.locator(".source-span").click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator(".clip-card")).toHaveCount(1);
}

// A one-second 16-bit mono sine tone as a WAV file.
function toneWav(frequency: number) {
  const sampleRate = 8000;
  const samples = sampleRate;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index += 1) {
    const value = Math.sin((2 * Math.PI * frequency * index) / sampleRate);
    buffer.writeInt16LE(Math.round(value * 16000), 44 + index * 2);
  }
  return buffer;
}

function audioRow(page: Page) {
  return page.locator("[data-audio-row]");
}

// Drops a tone on a new source track, which gives its clip a Gain.
async function addToneTrack(page: Page, name: string, frequency: number) {
  const spans = await page.locator(".source-span").count();
  const base64 = toneWav(frequency).toString("base64");
  const dataTransfer = await page.evaluateHandle(
    ({ data, name }) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], name, { type: "audio/wav" }));
      return transfer;
    },
    { data: base64, name },
  );
  // With a track already there, a new one comes from the new-track row that
  // dragging over a track shows.
  if (spans) {
    for (const type of ["dragenter", "dragover"]) {
      await page.dispatchEvent(
        '[data-source-track-drop-target="track"]',
        type,
        {
          dataTransfer,
        },
      );
    }
  }
  const target = spans
    ? ".track-row--source-drop"
    : '[data-source-track-drop-target="new-track"]';
  for (const type of ["dragenter", "dragover", "drop"]) {
    await page.dispatchEvent(target, type, { dataTransfer });
  }
  await expect(page.locator(".source-span")).toHaveCount(spans + 1, {
    timeout: 30_000,
  });
}

// The Audio row draws the resolved mix once its media has arrived.
async function expectAudioWaveform(page: Page) {
  await expect(audioRow(page)).toContainText(
    /From source tracks · \d+ clips?/,
    {
      timeout: 30_000,
    },
  );
  await expect(
    audioRow(page).locator('[data-audio-mix="ready"] .waveform__canvas'),
  ).toBeVisible({ timeout: 30_000 });
}

async function startSharing(page: Page) {
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("button", { name: "Start Sharing" }).click();
  await expect(connectionStatus(page)).toHaveText("Sharing, waiting for peer", {
    timeout: 15_000,
  });
  const invite = await page.evaluate(() => navigator.clipboard.readText());
  // Join through the test server's origin, whatever host the invite names.
  const url = new URL(invite);
  return `${url.pathname}${url.search}${url.hash}`;
}

test("a guest in another browser context joins, syncs both ways and receives media", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const host = await openApp(browser);
  await addLayers(host);
  await renameLayer(host, "2", "Host layer");
  await dropVideo(host);
  const invitePath = await startSharing(host);

  const guest = await openApp(browser, invitePath);
  let mediaReceived = 0;
  guest.on("console", async (message) => {
    if (message.text().includes("collaboration:media:request:end")) {
      const payload = await message.args()[1]?.jsonValue();
      mediaReceived = Math.max(mediaReceived, payload?.size ?? 0);
    }
  });
  await expect(connectionStatus(guest)).toHaveText("1 peer connected", {
    timeout: 30_000,
  });
  await expect(connectionStatus(host)).toHaveText("1 peer connected");

  // The guest adopts the host's project instead of publishing its own.
  await expect(layerNames(guest)).toHaveText([
    "Layer 1",
    "Host layer",
    "Layer 3",
  ]);
  await expect(guest.locator(".source-span")).toHaveCount(1);
  await expect(guest.locator(".clip-card")).toHaveCount(1);

  // Edits sync both ways.
  await renameLayer(guest, "3", "Guest layer");
  await expect(layerNames(host)).toHaveText([
    "Layer 1",
    "Host layer",
    "Guest layer",
  ]);
  await renameLayer(host, "1", "Host again");
  await expect(layerNames(guest)).toHaveText([
    "Host again",
    "Host layer",
    "Guest layer",
  ]);

  // The guest doesn't have the host's video file, so it streams over WebRTC.
  await expect
    .poll(() => mediaReceived, { timeout: 30_000 })
    .toBeGreaterThan(0);
  await expect(guest.locator(".track-label__offline")).toHaveCount(0);
  // Media on its way from the host shows as syncing, never as offline.
  const labels = await mediaLabels(guest);
  expect(labels.filter((label) => /offline/i.test(label))).toEqual([]);

  // The media sync modal lists the received media as ready.
  await guest.getByRole("menuitem", { name: "File", exact: true }).click();
  await guest.getByRole("menuitem", { name: "Media Sync Status…" }).click();
  const mediaSync = guest.getByRole("dialog", { name: "Media Sync" });
  await expect(mediaSync).toContainText("All session media is ready.");
  await mediaSync.getByRole("button", { name: "1 ready" }).click();
  await expect(mediaSync).toContainText("test-pattern.mp4");
  await expect(mediaSync).toContainText("Ready");
  await mediaSync.getByRole("button", { name: "Close" }).click();
  await expect(mediaSync).toHaveCount(0);

  // The diagnostics show a real WebRTC peer, not a same-browser tab.
  await connectionStatus(guest).click();
  const diagnostics = guest.getByRole("dialog", {
    name: "Connection diagnostics",
  });
  await expect(diagnostics).toContainText(`Signaling ${signaling.url}`);
  await expect(diagnostics).toContainText("Peers connected (WebRTC)1");
  await expect(diagnostics).toContainText("Received from host");
  await expect(diagnostics).not.toContainText("Same-browser tabs");
});

test("audio and source-track-only media added during a share reach the guest", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const host = await openApp(browser);
  const invitePath = await startSharing(host);
  const guest = await openApp(browser, invitePath);
  await expect(connectionStatus(guest)).toHaveText("1 peer connected", {
    timeout: 30_000,
  });
  await expect(audioRow(guest)).toContainText("No audio");

  // Video that is only on a source track, never placed on a layer.
  await dropVideo(host, { place: false });
  await expect(guest.locator(".source-span")).toHaveCount(1);
  await expect(guest.locator(".clip-card")).toHaveCount(0);
  await expect(guest.locator(".source-span")).not.toContainText(
    "offline clip",
    { timeout: 30_000 },
  );

  // Audio imported into a source track mid-share reaches the guest without
  // a reload, and its Audio row draws the mix.
  await addToneTrack(host, "tone.wav", 440);
  await expectAudioWaveform(host);
  await expectAudioWaveform(guest);
  await expect(guest.locator(".track-label__offline")).toHaveCount(0);
});

// A host with a video it can't read, sharing, and a guest that has joined
// and failed to get the video from it.
async function joinHostThatCantServe(browser: Browser) {
  const host = await openApp(browser, "/", { blockableServe: true });
  await dropVideo(host);
  await setMediaServeBlocked(host, true);
  const invitePath = await startSharing(host);
  const guest = await openApp(browser, invitePath);
  await expect(connectionStatus(guest)).toHaveText("1 peer connected", {
    timeout: 30_000,
  });
  await expect(guest.locator(".clip-card")).toHaveCount(1);
  // Media no peer could send is offline, not syncing. If the block misses a
  // place the host reads media from, the guest receives the file and the
  // label goes away; the call log then only shows the "Syncing" label seen
  // before that, which looks like a stuck sync but isn't one.
  await expect(
    offlineLabel(guest),
    "the host shouldn't be able to send the video",
  ).toHaveText("1 offline media file", { timeout: 30_000 });
  return { host, guest };
}

test("Retry in the media sync modal requests unavailable media again", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { host, guest } = await joinHostThatCantServe(browser);

  // In a share, the offline label opens the media sync modal.
  await offlineLabel(guest).click();
  const mediaSync = guest.getByRole("dialog", { name: "Media Sync" });
  await expect(mediaSync).toBeVisible();
  await expect(
    guest.getByRole("dialog", { name: "Offline Media" }),
  ).toHaveCount(0);
  await expect(mediaSync).toContainText("1 file no connected peer could send.");
  const row = mediaSync.locator(".media-sync-dialog__row", {
    hasText: "test-pattern.mp4",
  });
  await expect(row.locator(".media-sync-dialog__chip")).toHaveText(
    "Unavailable",
  );

  // Once the host can send the file, Retry fetches it.
  await setMediaServeBlocked(host, false);
  await row.getByRole("button", { name: "Retry" }).click();
  await expect(mediaSync).toContainText("All session media is ready.", {
    timeout: 30_000,
  });
  await mediaSync.getByRole("button", { name: "1 ready" }).click();
  await expect(row.locator(".media-sync-dialog__chip")).toHaveText("Ready");
  await expect(offlineLabel(guest)).toHaveCount(0);
});

test("New Session is off while sharing", async ({ browser }) => {
  const host = await openApp(browser);
  await renameLayer(host, "1", "Host layer");
  await startSharing(host);

  // Starting over would wipe the peers' project too.
  await host.getByRole("menuitem", { name: "File", exact: true }).click();
  await expect(
    host.getByRole("menuitem", { name: "New Session", exact: true }),
  ).toHaveAttribute("aria-disabled", "true");
});

// Opening another session or a sample would replace every peer's project
// and the host's Undo history (#2338).
test("a guest can't open another session or a sample while joined", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const host = await openApp(browser);
  await addLayers(host);
  await renameLayer(host, "1", "Host layer");
  const hostLayers = ["Host layer", "Layer 2", "Layer 3"];
  const invitePath = await startSharing(host);

  // The guest has a saved session of its own in Sessions.
  const guest = await openApp(browser);
  await renameLayer(guest, "1", "Guest own");
  await guest.keyboard.press("ControlOrMeta+s");
  await expect(
    guest.getByText("Saved Untitled Session to Sessions."),
  ).toBeVisible();
  await guest.goto(invitePath);
  await expect(connectionStatus(guest)).toHaveText("1 peer connected", {
    timeout: 30_000,
  });
  await expect(layerNames(guest)).toHaveText(hostLayers);

  // File › Open › Session… and Samples are off, with the reason.
  await guest.getByRole("menuitem", { name: "File", exact: true }).click();
  await guest.getByRole("menuitem", { name: "Open", exact: true }).hover();
  const openSession = guest.getByRole("menuitem", {
    name: "Session…",
    exact: true,
  });
  await expect(openSession).toHaveAttribute("aria-disabled", "true");
  await expect(openSession).toHaveAttribute("title", /Stop sharing/);
  await guest.getByRole("menuitem", { name: "Samples", exact: true }).hover();
  await expect(
    guest.getByRole("menuitem", { name: "MIDI", exact: true }),
  ).toHaveAttribute("aria-disabled", "true");
  await guest.keyboard.press("Escape");
  await guest.keyboard.press("Escape");
  await guest.keyboard.press("Escape");

  // A Sessions entry refuses to open and says why.
  await guest.getByRole("button", { name: "Sessions", exact: true }).click();
  await guest
    .getByRole("list", { name: "Sessions" })
    .getByRole("button")
    .first()
    .click();
  await expect(guest.locator(".status-bar__message")).toContainText(
    "Stop sharing or disconnect to open another session.",
  );

  // Both peers keep the host's project, and the host can still undo.
  await expect(layerNames(guest)).toHaveText(hostLayers);
  await expect(layerNames(host)).toHaveText(hostLayers);
  await host.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const undo = host.getByRole("menuitem", { name: /^Undo Rename Layer 1/ });
  await expect(undo).toBeVisible();
  await expect(undo).not.toHaveAttribute("aria-disabled", "true");
});

async function disconnectFromShare(page: Page) {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Disconnect from Share", exact: true })
    .click();
}

test("outside a share, the offline label opens the offline media dialog", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { guest } = await joinHostThatCantServe(browser);

  // A copy of the shared session, saved into Sessions while connected, is
  // still there after leaving the share, with its media offline.
  await guest.keyboard.press("ControlOrMeta+s");
  await expect(
    guest.getByText("Saved Untitled Session to Sessions."),
  ).toBeVisible();
  await disconnectFromShare(guest);
  await expect(guest.locator(".clip-card")).toHaveCount(0);
  await guest.getByRole("button", { name: "Sessions", exact: true }).click();
  await guest
    .getByRole("complementary", { name: "Sessions" })
    .getByRole("list", { name: "Sessions" })
    .getByRole("button")
    .filter({ hasText: "Untitled Session" })
    .click();
  await expect(guest.locator(".clip-card")).toHaveCount(1);
  await expect(offlineLabel(guest)).toHaveText("1 offline media file");
  await offlineLabel(guest).click();
  await expect(
    guest.getByRole("dialog", { name: "Offline Media" }),
  ).toBeVisible();
  await expect(guest.getByRole("dialog", { name: "Media Sync" })).toHaveCount(
    0,
  );
});

test("a guest with no host waits, then says the host wasn't found", async ({
  browser,
}) => {
  // An older link naming an unreachable server: the guest ignores it, uses
  // its own signaling setting, and drops it from the address bar.
  const guest = await openApp(
    browser,
    `/?room=nobody-home&signal=${encodeURIComponent("ws://127.0.0.1:9")}${SECRET_FRAGMENT}`,
    { clock: true },
  );
  await expect(connectionStatus(guest)).toHaveText("Waiting for host...", {
    timeout: 15_000,
  });
  expect(new URL(guest.url()).searchParams.has("signal")).toBe(false);
  // Past the app's 20 s wait for a host (HOST_TIMEOUT_MS).
  await guest.clock.fastForward(21_000);
  await expect(connectionStatus(guest)).toHaveText(
    "Host not found, check the invite and that the host is sharing",
  );
  // The guest never publishes its own project into the room.
  await expect(layerNames(guest)).toHaveText(["Layer 1"]);
});

test("an unreachable signaling server is reported", async ({ browser }) => {
  const guest = await openApp(browser, `/?room=nowhere${SECRET_FRAGMENT}`, {
    clock: true,
    signalingUrl: "ws://127.0.0.1:9",
  });
  // Past the app's 10 s signaling timeout (SIGNALING_TIMEOUT_MS).
  await guest.clock.fastForward(11_000);
  await expect(connectionStatus(guest)).toHaveText(
    "Can't reach the signaling server",
  );
  await connectionStatus(guest).click();
  await expect(
    guest.getByRole("dialog", { name: "Connection diagnostics" }),
  ).toContainText("Signaling ws://127.0.0.1:9Unreachable");
});

test("a signaling server saved by an older version is dropped for the configured one", async ({
  browser,
}) => {
  const guest = await openApp(
    browser,
    `/?room=stale-profile${SECRET_FRAGMENT}`,
    {
      storedSettings: {
        signaling: "ws://127.0.0.1:9",
        name: "Velvet Tape",
        color: "#ff7c7c",
      },
    },
  );
  await expect(connectionStatus(guest)).toHaveText("Waiting for host...", {
    timeout: 15_000,
  });
  await connectionStatus(guest).click();
  const diagnostics = guest.getByRole("dialog", {
    name: "Connection diagnostics",
  });
  await expect(diagnostics).toContainText(`Signaling ${signaling.url}`);
  await expect(diagnostics).not.toContainText(/127\.0\.0\.1:9(?!\d)/);
  // The stale server is removed from storage; the name and color stay.
  const stored = await guest.evaluate(() =>
    JSON.parse(window.localStorage.getItem("zvid-collaboration") ?? "{}"),
  );
  expect(stored).toEqual({ name: "Velvet Tape", color: "#ff7c7c" });
});

// A host with three layers, sharing, and a guest in another browser context
// that has joined and adopted the host's project.
async function joinThreeLayerShare(
  browser: Browser,
  { guestClock = false }: { guestClock?: boolean } = {},
) {
  const host = await openApp(browser);
  await addLayers(host);
  const invitePath = await startSharing(host);
  const guest = await openApp(browser, invitePath, { clock: guestClock });
  await expect(connectionStatus(guest)).toHaveText("1 peer connected", {
    timeout: 30_000,
  });
  await expect(connectionStatus(host)).toHaveText("1 peer connected");
  await expect(layerNames(guest)).toHaveText(["Layer 1", "Layer 2", "Layer 3"]);
  return { host, guest, invitePath };
}

async function stopSharing(page: Page) {
  await page.getByRole("button", { name: "Stop Share", exact: true }).click();
  await expect(connectionStatus(page)).toHaveText("Not connected");
}

test("a guest's Undo leaves the host's edits alone", async ({ browser }) => {
  test.setTimeout(90_000);
  const { host, guest } = await joinThreeLayerShare(browser);

  // The guest's Undo steps back through its own edits, on both peers.
  await renameLayer(guest, "3", "Guest layer");
  await expect(layerNames(host)).toHaveText([
    "Layer 1",
    "Layer 2",
    "Guest layer",
  ]);
  await guest.keyboard.press("ControlOrMeta+z");
  await expect(layerNames(guest)).toHaveText(["Layer 1", "Layer 2", "Layer 3"]);
  await expect(layerNames(host)).toHaveText(["Layer 1", "Layer 2", "Layer 3"]);

  // It never takes back the host's rename.
  await renameLayer(host, "2", "Host layer");
  const renamed = ["Layer 1", "Host layer", "Layer 3"];
  await expect(layerNames(guest)).toHaveText(renamed);
  await guest.keyboard.press("ControlOrMeta+z");
  await expect(layerNames(guest)).toHaveText(renamed);
  await expect(layerNames(host)).toHaveText(renamed);
});

// A guest without the host's secret never joins: a well-formed wrong secret
// can't decrypt the host's signaling, and a missing or malformed one is
// refused before the room is opened.
for (const [label, hash, refused] of [
  ["the wrong password", SECRET_FRAGMENT.slice(1), false],
  ["a malformed password", "password=wrong", true],
  ["no password", "", true],
] as const) {
  test(`an invite with ${label} never reaches the host's project`, async ({
    browser,
  }) => {
    const host = await openApp(browser);
    await renameLayer(host, "1", "Host layer");
    const invitePath = await startSharing(host);
    // Every share has its own secret, so a guest without it can't join.
    const url = new URL(invitePath, "http://invite.test");
    expect(url.hash).toMatch(/^#password=[\w-]{22}$/);
    url.hash = hash;

    const guest = await openApp(
      browser,
      `${url.pathname}${url.search}${url.hash}`,
      {
        clock: true,
      },
    );
    if (refused) {
      await expect(connectionStatus(guest)).toHaveText(
        "Invite is missing its secret",
      );
    } else {
      await expect(connectionStatus(guest)).toHaveText("Waiting for host...", {
        timeout: 15_000,
      });
      // Past the app's 20 s wait for a host (HOST_TIMEOUT_MS).
      await guest.clock.fastForward(21_000);
      await expect(connectionStatus(guest)).toHaveText(
        "Host not found, check the invite and that the host is sharing",
      );
    }
    await expect(layerNames(guest)).toHaveText(["Layer 1"]);
    await expect(connectionStatus(host)).toHaveText(
      "Sharing, waiting for peer",
    );
    await expect(layerNames(host)).toHaveText(["Host layer"]);
  });
}

test("a guest is told the host left when the host's page closes without Stop Share", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { host, guest } = await joinThreeLayerShare(browser, {
    guestClock: true,
  });
  await host.context().close();
  // The closed host's awareness state drops after y-protocols' 30 s
  // outdated timeout at the latest, then the app waits 15 s (HOST_LEFT_MS).
  await guest.clock.fastForward(31_000);
  await guest.clock.fastForward(16_000);
  await expect(connectionStatus(guest)).toHaveText("Host left the share", {
    timeout: 15_000,
  });
  // The guest keeps the host's project.
  await expect(layerNames(guest)).toHaveText(["Layer 1", "Layer 2", "Layer 3"]);
});

test("Stop Share tells guests the host stopped sharing", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { host, guest } = await joinThreeLayerShare(browser);
  await stopSharing(host);
  await expect(connectionStatus(guest)).toHaveText(/stopped sharing/i, {
    timeout: 15_000,
  });
  // The guest left the room instead of waiting in it.
  await expect(guest.locator(".status-bar__message")).toContainText(
    "The host stopped sharing.",
  );
  expect(new URL(guest.url()).searchParams.has("room")).toBe(false);
});

test("sharing again keeps the host's project", async ({ browser }) => {
  test.setTimeout(120_000);
  const {
    host,
    guest,
    invitePath: firstInvite,
  } = await joinThreeLayerShare(browser);
  await stopSharing(host);
  // The guest never had a session of its own, so it starts a blank one.
  await expect(guest.locator(".status-bar__message")).toContainText(
    "The host stopped sharing. Started a new session of your own.",
    { timeout: 15_000 },
  );
  await expect(layerNames(guest)).toHaveText(["Layer 1"]);

  await renameLayer(host, "1", "Host solo");
  await renameLayer(host, "2", "Host only 2");
  await renameLayer(guest, "1", "Guest solo");
  const hostLayers = ["Host solo", "Host only 2", "Layer 3"];

  const invitePath = await startSharing(host);
  // A new share gets a new room, so no guest left in the old one rejoins.
  const room = (path: string) =>
    new URL(path, "http://invite.test").searchParams.get("room");
  expect(room(invitePath)).not.toBe(room(firstInvite));
  // The guest left the old room, so it doesn't rejoin with its own state.
  await expect(connectionStatus(host)).toHaveText("Sharing, waiting for peer");
  await expect(layerNames(host)).toHaveText(hostLayers);

  // A guest that rejoins adopts the host's project.
  await guest.goto(invitePath);
  await expect(connectionStatus(guest)).toHaveText("1 peer connected", {
    timeout: 30_000,
  });
  await expect(layerNames(guest)).toHaveText(hostLayers);
  await expect(layerNames(host)).toHaveText(hostLayers);
});

test("edits saved after Disconnect from Share survive a reload", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const host = await openApp(browser);
  await renameLayer(host, "1", "Host layer");
  const invitePath = await startSharing(host);

  // The guest has a saved session of its own before it joins.
  const guest = await openApp(browser);
  await renameLayer(guest, "1", "Guest own layer");
  await guest.keyboard.press("ControlOrMeta+s");
  await expect(guest.getByText(/^Saved .* to Sessions\./)).toBeVisible();
  await guest.goto(invitePath);
  await expect(connectionStatus(guest)).toHaveText("1 peer connected", {
    timeout: 30_000,
  });
  await expect(layerNames(guest)).toHaveText(["Host layer"]);

  await guest.getByRole("menuitem", { name: "File", exact: true }).click();
  await guest
    .getByRole("menuitem", { name: "Disconnect from Share", exact: true })
    .click();
  await expect(connectionStatus(guest)).toHaveText("Not connected");

  // The guest gets its own session back, and what it edits and saves now
  // is kept.
  await expect(
    guest.getByText(
      "Disconnected from the shared session. Your own session is back.",
    ),
  ).toBeVisible();
  await expect(layerNames(guest)).toHaveText(["Guest own layer"]);
  await renameLayer(guest, "1", "Edited after disconnect");
  await guest.keyboard.press("ControlOrMeta+s");
  await expect(guest.getByText(/^Saved .* to Sessions\./)).toBeVisible();
  await guest.reload();
  await expect(layerNames(guest)).toHaveText(["Edited after disconnect"]);
  // The host never received the guest's own session.
  await expect(layerNames(host)).toHaveText(["Host layer"]);
});

function sessionEntries(page: Page) {
  return page
    .getByRole("complementary", { name: "Sessions" })
    .getByRole("list", { name: "Sessions" })
    .getByRole("button");
}

async function showSessions(page: Page) {
  if (!(await sessionEntries(page).first().isVisible())) {
    await page.getByRole("button", { name: "Sessions", exact: true }).click();
  }
  await expect(sessionEntries(page).first()).toBeVisible();
}

// A host that renamed Layer 1 to "Host layer" after sharing, so it has Undo
// history, and a guest with its own saved session ("Guest own") that joined.
async function joinWithSavedGuest(browser: Browser) {
  const host = await openApp(browser);
  const invitePath = await startSharing(host);
  await renameLayer(host, "1", "Host layer");

  const guest = await openApp(browser);
  await renameLayer(guest, "1", "Guest own");
  await guest.keyboard.press("ControlOrMeta+s");
  await expect(guest.getByText(/^Saved .* to Sessions\./)).toBeVisible();
  await guest.goto(invitePath);
  await expect(connectionStatus(guest)).toHaveText("1 peer connected", {
    timeout: 30_000,
  });
  await expect(connectionStatus(host)).toHaveText("1 peer connected");
  await expect(layerNames(guest)).toHaveText(["Host layer"]);
  return { host, guest };
}

// Tries File › Open › Samples › `label`. A disabled Samples item (or a
// disabled sample) is not chosen, the way a user can't choose it.
async function tryOpenSample(page: Page, label: string) {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Open", exact: true }).hover();
  const samples = page.getByRole("menuitem", { name: "Samples", exact: true });
  await expect(samples).toBeVisible();
  if ((await samples.getAttribute("aria-disabled")) !== "true") {
    await samples.hover();
    const sample = page.getByRole("menuitem", { name: label, exact: true });
    await expect(sample).toBeVisible();
    if ((await sample.getAttribute("aria-disabled")) !== "true") {
      await sample.click();
      return;
    }
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

// Clicks Sessions drawer entry `index`, unless it is disabled, the way a
// user can't click it.
async function tryOpenEntry(page: Page, index: number) {
  await showSessions(page);
  const entry = sessionEntries(page).nth(index);
  if (await entry.isEnabled()) {
    await entry.click();
  }
}

// The shared project, the host's Undo and the share are all untouched.
async function expectSharedProjectKept(host: Page, guest: Page) {
  await expect(
    guest.getByRole("dialog", { name: "Save changes to this session?" }),
  ).toHaveCount(0);
  await expect(layerNames(host)).toHaveText(["Host layer"]);
  await expect(layerNames(guest)).toHaveText(["Host layer"]);
  await expect(connectionStatus(host)).toHaveText("1 peer connected");
  await expect(connectionStatus(guest)).toHaveText("1 peer connected");
}

test("a guest can't open a session or sample over the shared project", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { host, guest } = await joinWithSavedGuest(browser);

  // Its own saved session, from the Sessions drawer.
  await tryOpenEntry(guest, 0);
  await expectSharedProjectKept(host, guest);

  // A sample, from File › Open › Samples.
  await tryOpenSample(guest, "MIDI");
  await expectSharedProjectKept(host, guest);

  // The host's Undo still takes back the host's own rename.
  await host.keyboard.press("ControlOrMeta+z");
  await expect(layerNames(host)).toHaveText(["Layer 1"]);
  await expect(layerNames(guest)).toHaveText(["Layer 1"]);
  await host.keyboard.press("ControlOrMeta+Shift+z");
  await expect(layerNames(host)).toHaveText(["Host layer"]);

  // A reload restores the host's own project.
  await waitForSave(host, "Host layer");
  await host.reload();
  await expect(layerNames(host)).toHaveText(["Host layer"]);
});

test("the host can't open a session or sample while sharing", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const host = await openApp(browser);
  await renameLayer(host, "1", "Saved before");
  await host.keyboard.press("ControlOrMeta+s");
  await expect(host.getByText(/^Saved .* to Sessions\./)).toBeVisible();
  await startSharing(host);
  await renameLayer(host, "1", "Host layer");

  // Like New Session, the open items are off while sharing.
  await host.getByRole("menuitem", { name: "File", exact: true }).click();
  await host.getByRole("menuitem", { name: "Open", exact: true }).hover();
  await expect(
    host.getByRole("menuitem", { name: "Session…", exact: true }),
  ).toHaveAttribute("aria-disabled", "true");
  await host.keyboard.press("Escape");
  await expect(host.getByRole("menu")).toHaveCount(0);

  await tryOpenSample(host, "Default");
  await tryOpenEntry(host, 0);
  await expect(
    host.getByRole("dialog", { name: "Save changes to this session?" }),
  ).toHaveCount(0);
  await expect(layerNames(host)).toHaveText(["Host layer"]);
  await expect(connectionStatus(host)).toHaveText("Sharing, waiting for peer");

  await waitForSave(host, "Host layer");
  await host.reload();
  await expect(layerNames(host)).toHaveText(["Host layer"]);
});

// Opens Sessions entry `index` from a clean state, discarding unsaved
// changes, and returns its layers.
async function reopenEntry(page: Page, index: number) {
  await showSessions(page);
  await sessionEntries(page).nth(index).click();
  const prompt = page.getByRole("dialog", {
    name: "Save changes to this session?",
  });
  if (await prompt.isVisible({ timeout: 1_000 }).catch(() => false)) {
    await prompt.getByRole("button", { name: "Don't Save" }).click();
  }
  await expect(prompt).toHaveCount(0);
  await expect(layerNames(page).first()).toBeVisible();
  return layerNames(page).allTextContents();
}

test("a guest's Save while joined adds a copy and keeps its own session", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { host, guest } = await joinWithSavedGuest(browser);

  await guest.keyboard.press("ControlOrMeta+s");
  await expect(guest.getByText(/^Saved .* to Sessions\./)).toBeVisible();
  await disconnectFromShare(guest);
  await expect(connectionStatus(guest)).toHaveText("Not connected");
  await expect(layerNames(guest)).toHaveText(["Guest own"]);

  await showSessions(guest);
  await expect(sessionEntries(guest)).toHaveCount(2);
  // Each entry reopens with its own layers, and opening one never writes
  // over the other, so a second pass finds both unchanged.
  for (let pass = 0; pass < 2; pass += 1) {
    const opened = [await reopenEntry(guest, 0), await reopenEntry(guest, 1)];
    expect(opened.map((layers) => layers.join()).sort()).toEqual([
      "Guest own",
      "Host layer",
    ]);
  }

  await waitForSave(host, "Host layer");
  await host.reload();
  await expect(layerNames(host)).toHaveText(["Host layer"]);
});
