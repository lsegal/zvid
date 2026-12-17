import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../ipc/client.ts";
import type { Status, TakeInfo } from "../ipc/types.ts";
import { DEMO_CLIP, demoTakes, WebDriver } from "./driver.ts";
import { BackendError, MockBackend, rfc3339Utc } from "./mock-backend.ts";

const NOW = Date.parse("2026-09-25T20:36:12Z");

/** A driver over a backend with the demo takes, on a fixed clock. */
function driver(options: { pollTimeoutMs?: number } = {}) {
  const backend = new MockBackend({
    takes: demoTakes(NOW),
    clip: DEMO_CLIP,
    now: () => NOW,
  });
  return new WebDriver({ backend, pollTimeoutMs: options.pollTimeoutMs ?? 1 });
}

async function post(
  web: WebDriver,
  command: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const response = await web.fetch(`zvid://ipc/${command}`, {
    method: "post",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test("defaults the config and backend", () => {
  const web = new WebDriver();
  assert.ok(web.backend instanceof MockBackend);
  assert.equal(web.config.version, "0.0.0-web");
  assert.equal(web.config.platform, "macos");
  assert.equal(web.config.origins.ipc, "zvid://ipc");
  assert.deepEqual(web.desktop, []);

  const custom = new WebDriver({ platform: "windows", version: "1.2.3" });
  assert.equal(custom.config.platform, "windows");
  assert.equal(custom.config.version, "1.2.3");
});

test("builds the harness's demo takes relative to now", () => {
  const takes = demoTakes(NOW);
  assert.deepEqual(
    takes.map((take) => [take.id, take.missing, take.unanchored]),
    [
      ["demo-3", true, true],
      ["demo-2", false, false],
      ["demo-1", false, false],
    ],
  );
  assert.equal(takes[0].createdAt, rfc3339Utc(NOW - 26 * 60 * 60_000));
  assert.equal(takes[0].timeSignature, null);
  assert.equal(takes[0].transportStartBeats, null);
  assert.equal(takes[0].fileOffsetSec, 2);
  assert.deepEqual(takes[2].timeSignature, [4, 4]);
  assert.equal(takes[2].transportStartBeats, 64);
  assert.equal(takes[2].createdAt, rfc3339Utc(NOW - 5 * 60_000));
  assert.equal(demoTakes().length, 3);
});

test("answers unknown URLs with 404", async () => {
  const web = driver();
  for (const [url, init] of [
    ["https://example.com/", undefined],
    ["zvid://app/index.html", undefined],
    ["zvid://ipc/events", { method: "PUT" }],
    ["zvid://preview/other", undefined],
    ["zvid://preview", { method: "POST" }],
  ] as const) {
    const response = await web.fetch(url, init);
    assert.equal(response.status, 404, url);
    assert.equal(response.headers.get("Content-Type"), "text/plain");
    assert.equal(await response.text(), "unknown URL");
  }
});

test("rejects requests whose signal already aborted", async () => {
  const web = driver();
  const controller = new AbortController();
  controller.abort(new Error("gone"));
  await assert.rejects(
    web.fetch("zvid://ipc/getStatus", {
      method: "POST",
      signal: controller.signal,
    }),
    /gone/,
  );
});

test("long-polls events with and without a cursor", async () => {
  const web = driver();
  web.backend.refreshDevices();
  const first = await web.fetch(new Request("zvid://ipc/events"));
  assert.equal(first.status, 200);
  const batch = (await first.json()) as {
    cursor: number;
    events: { event: string }[];
  };
  assert.equal(typeof batch.cursor, "number");

  const next = await web.fetch(`zvid://ipc/events?after=${batch.cursor}`);
  const quiet = (await next.json()) as { events: unknown[] };
  assert.deepEqual(quiet.events, []);
});

test("serves the latest preview frame and long-polls new ones", async () => {
  const web = driver();
  assert.equal((await web.fetch("zvid://preview/")).status, 204);
  assert.equal((await web.fetch("zvid://preview/frame")).status, 204);

  web.backend.selectCamera("mock-builtin");
  web.backend.publishFrame();
  const latest = await web.fetch("zvid://preview");
  assert.equal(latest.status, 200);
  assert.equal(latest.headers.get("Content-Type"), "image/svg+xml");
  assert.equal(latest.headers.get("Cache-Control"), "no-store");
  const seq = Number(latest.headers.get("X-Frame-Seq"));
  assert.ok(seq > 0);
  assert.match(await latest.text(), /<svg/);

  const polled = await web.fetch("zvid://preview/frame?after=0");
  assert.equal(polled.status, 200);
  assert.equal(polled.headers.get("X-Frame-Seq"), String(seq));
  const later = await web.fetch(`zvid://preview/frame?after=${seq}`);
  assert.equal(later.status, 204);
});

test("runs the IPC commands", async () => {
  const web = driver();
  const status = await post(web, "getStatus");
  assert.equal(status.status, 200);
  assert.equal((status.body as Status).phase, "noCamera");

  const cameras = (await post(web, "listCameras")).body as { id: string }[];
  assert.ok(cameras.some((camera) => camera.id === "mock-builtin"));
  const refreshed = (await post(web, "refreshDevices")).body as unknown[];
  assert.equal(refreshed.length, cameras.length + 1);

  assert.deepEqual(await post(web, "selectCamera", { id: "mock-builtin" }), {
    status: 200,
    body: null,
  });
  assert.equal((await post(web, "arm")).body, null);
  assert.equal(web.backend.isArmed(), true);
  assert.equal((await post(web, "disarm")).body, null);
  assert.equal(web.backend.isArmed(), false);

  const takes = (await post(web, "listTakes")).body as TakeInfo[];
  assert.ok(takes.some((take) => take.id === "demo-1"));

  assert.deepEqual(await post(web, "revealTake", { id: "demo-1" }), {
    status: 200,
    body: null,
  });
  assert.equal((await post(web, "openPrivacySettings")).body, null);
  assert.deepEqual((await post(web, "installLiveScript")).body, {
    path: "User Library/Remote Scripts/ZVID_Capture",
  });
  assert.deepEqual(web.desktop, [
    { action: "revealTake", id: "demo-1" },
    { action: "openPrivacySettings" },
    { action: "installLiveScript" },
  ]);
});

test("decodes the command name from the path", async () => {
  const web = driver();
  const response = await web.fetch("zvid://ipc/get%53tatus", {
    method: "POST",
    body: "",
  });
  assert.equal(response.status, 200);
});

test("maps failed commands to the protocol's statuses", async () => {
  const web = driver();
  assert.deepEqual(await post(web, "selectCamera", {}), {
    status: 400,
    body: {
      code: "invalidRequest",
      message: 'selectCamera needs {"id": string}',
    },
  });
  assert.deepEqual(await post(web, "revealTake", null), {
    status: 400,
    body: {
      code: "invalidRequest",
      message: 'revealTake needs {"id": string}',
    },
  });
  assert.deepEqual(await post(web, "revealTake", { id: "nope" }), {
    status: 404,
    body: { code: "notFound", message: "unknown take" },
  });
  assert.deepEqual(await post(web, "revealTake", { id: "demo-3" }), {
    status: 404,
    body: { code: "notFound", message: "the take's file is missing" },
  });
  assert.deepEqual(await post(web, "frobnicate"), {
    status: 400,
    body: { code: "invalidRequest", message: "unknown command frobnicate" },
  });
  assert.deepEqual(web.desktop, []);

  const bad = await web.fetch("zvid://ipc/getStatus", {
    method: "POST",
    body: "{not json",
  });
  assert.equal(bad.status, 400);
  const badBody = (await bad.json()) as { code: string; message: string };
  assert.equal(badBody.code, "invalidRequest");
  assert.match(badBody.message, /^getStatus: SyntaxError/);
});

test("answers internal and other backend errors with 500 and 409", async () => {
  class FailingBackend extends MockBackend {
    code: BackendError["error"]["code"] = "internal";
    override status(): Status {
      throw new BackendError(this.code, "broken");
    }
  }
  const backend = new FailingBackend();
  const web = new WebDriver({ backend });
  assert.deepEqual(await post(web, "getStatus"), {
    status: 500,
    body: { code: "internal", message: "broken" },
  });
  backend.code = "permissionDenied";
  assert.deepEqual(await post(web, "getStatus"), {
    status: 409,
    body: { code: "permissionDenied", message: "broken" },
  });
});

test("draws posters for takes with a file", () => {
  const web = driver();
  assert.equal(web.posterUrl("nope"), undefined);
  assert.equal(web.posterUrl("demo-3"), undefined);
  const poster = web.posterUrl("demo-1") ?? "";
  assert.ok(poster.startsWith("data:image/svg+xml,"));
  const svg = decodeURIComponent(poster.slice("data:image/svg+xml,".length));
  const hue =
    ([..."demo-1"].reduce((sum, c) => sum + c.charCodeAt(0), 0) * 47) % 360;
  assert.match(svg, new RegExp(`fill="hsl\\(${hue} 45% 35%\\)"`));
  assert.notEqual(web.posterUrl("demo-2"), poster);
});

test("gives the editor a client over the driver", async () => {
  const web = driver();
  const client = web.client();
  assert.equal(client.config, web.config);
  assert.equal(client.thumbUrl("demo-1"), web.posterUrl("demo-1"));
  assert.equal(client.thumbUrl("demo-3"), "zvid://thumb/demo-3");
  assert.equal((await client.invoke("getStatus")).phase, "noCamera");
  await assert.rejects(
    client.invoke("revealTake", { id: "demo-3" }),
    (error: unknown) =>
      error instanceof CommandError && error.code === "notFound",
  );
});

test("simulates frames, the transport and the Live companion", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: NOW });
  const backend = new MockBackend({ clip: DEMO_CLIP });
  const publish = t.mock.method(backend, "publishFrame");
  const setPlaying = t.mock.method(backend, "setPlaying");
  const setLive = t.mock.method(backend, "setLive");
  const web = new WebDriver({ backend });

  const stop = web.simulate({ live: true });
  assert.equal(publish.mock.callCount(), 1);
  assert.deepEqual(setLive.mock.calls.at(-1)?.arguments, [null]);
  assert.equal(setPlaying.mock.callCount(), 0);

  t.mock.timers.tick(4100);
  assert.deepEqual(setLive.mock.calls.at(-1)?.arguments, [
    { recordArmed: false },
  ]);
  t.mock.timers.tick(4000);
  assert.deepEqual(setLive.mock.calls.at(-1)?.arguments, [
    { recordArmed: true },
  ]);
  assert.equal(backend.status().live?.recordArmed, true);

  backend.selectCamera("mock-builtin");
  backend.arm();
  t.mock.timers.tick(66);
  assert.equal(setPlaying.mock.calls.at(-1)?.arguments[0], false);
  t.mock.timers.tick(1100);
  assert.equal(setPlaying.mock.calls.at(-1)?.arguments[0], true);
  assert.equal(backend.status().capture?.takes, 1);
  t.mock.timers.tick(4100);
  assert.equal(setPlaying.mock.calls.at(-1)?.arguments[0], false);

  backend.disarm();
  const calls = setPlaying.mock.callCount();
  t.mock.timers.tick(66);
  assert.equal(setPlaying.mock.callCount(), calls);

  stop();
  const frames = publish.mock.callCount();
  t.mock.timers.tick(1000);
  assert.equal(publish.mock.callCount(), frames);
});

test("simulates only frames when asked to", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: NOW });
  const backend = new MockBackend();
  const publish = t.mock.method(backend, "publishFrame");
  const setPlaying = t.mock.method(backend, "setPlaying");
  const setLive = t.mock.method(backend, "setLive");
  backend.selectCamera("mock-builtin");
  backend.arm();

  const stop = new WebDriver({ backend }).simulate({ autoTransport: false });
  t.mock.timers.tick(2000);
  stop();
  assert.ok(publish.mock.callCount() > 1);
  assert.equal(setPlaying.mock.callCount(), 0);
  assert.equal(setLive.mock.callCount(), 0);
});

test("simulates with the defaults", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: NOW });
  const backend = new MockBackend();
  const isArmed = t.mock.method(backend, "isArmed");
  const setLive = t.mock.method(backend, "setLive");
  const stop = new WebDriver({ backend }).simulate();
  stop();
  assert.equal(isArmed.mock.callCount(), 1);
  assert.equal(setLive.mock.callCount(), 0);
});
