import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { WebDriver } from "../web/driver.ts";
import { MockBackend } from "../web/mock-backend.ts";
import { Client, CommandError, hostConfig } from "./client.ts";
import type { EventBatch, UiEvent } from "./types.ts";

type Call = { url: string; init?: RequestInit };

/** A client on the web driver that records every request. */
function connect(options: { clip?: string } = {}) {
  const driver = new WebDriver({
    backend: new MockBackend({ clip: options.clip }),
  });
  const calls: Call[] = [];
  const fetchImpl = ((url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return driver.fetch(url, init);
  }) as typeof fetch;
  return { driver, calls, client: new Client(driver.config, fetchImpl) };
}

async function until(check: () => boolean): Promise<void> {
  while (!check()) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

test("invokes commands with JSON arguments", async () => {
  const { calls, client } = connect();
  assert.equal(await client.invoke("selectCamera", { id: "mock-usb" }), null);
  assert.equal(calls[0].url, "zvid://ipc/selectCamera");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.body, '{"id":"mock-usb"}');
  assert.equal((await client.invoke("getStatus")).cameraId, "mock-usb");
  assert.deepEqual(await client.invoke("listTakes"), []);
  assert.equal(calls[2].init?.body, "null");
});

test("rejects failed commands with the backend's error", async () => {
  const { client } = connect();
  await assert.rejects(
    client.invoke("selectCamera", { id: "mock-denied" }),
    (error: unknown) => {
      assert.ok(error instanceof CommandError);
      assert.equal(error.code, "permissionDenied");
      assert.equal(
        error.message,
        "Camera access is turned off for Ableton Live.",
      );
      return true;
    },
  );
  await assert.rejects(
    client.invoke("arm"),
    (error: unknown) =>
      error instanceof CommandError && error.code === "invalidRequest",
  );
  // A failure without the backend's error body.
  const bare = new Client(
    connect().driver.config,
    (async () => new Response("", { status: 500 })) as typeof fetch,
  );
  await assert.rejects(bare.invoke("disarm"), /disarm failed \(500\)/);
});

test("joins the event stream, then follows the cursor", async () => {
  const { driver, calls, client } = connect();
  const controller = new AbortController();
  const events: UiEvent[] = [];
  let resyncs = 0;
  // Events from before the page joined are covered by its first reload.
  driver.backend.refreshDevices();
  const done = client.listen(
    (event) => events.push(event),
    () => {
      resyncs++;
    },
    controller.signal,
  );
  await until(() => calls.length === 2);
  driver.backend.selectCamera("mock-builtin");
  driver.backend.arm();
  await until(() => events.length === 2);
  controller.abort();
  await done;
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "zvid://ipc/events",
      "zvid://ipc/events?after=1",
      // Both events arrived in one batch.
      "zvid://ipc/events?after=3",
    ],
  );
  assert.deepEqual(
    events.map((event) =>
      event.event === "status" ? event.payload.phase : event.event,
    ),
    ["ready", "capturing"],
  );
  assert.equal(resyncs, 1);
});

test("resyncs after missing events", async () => {
  const { driver, calls, client } = connect();
  const controller = new AbortController();
  let resyncs = 0;
  const done = client.listen(
    () => undefined,
    () => {
      resyncs++;
    },
    controller.signal,
  );
  await until(() => calls.length === 2);
  controller.abort();
  await done;
  // A poller that fell behind the backlog, as after a long sleep.
  for (let index = 0; index < 300; index++) driver.backend.refreshDevices();
  const again = new AbortController();
  const events: UiEvent[] = [];
  const next = client.listen(
    (event) => events.push(event),
    () => {
      resyncs++;
    },
    again.signal,
  );
  await until(() => resyncs === 2);
  again.abort();
  await next;
  assert.deepEqual(events, []);
});

test("streams preview frames as object URLs", async () => {
  const { driver, calls, client } = connect();
  const controller = new AbortController();
  const frames: Array<string | null> = [];
  const done = client.streamPreview(
    (url) => frames.push(url),
    controller.signal,
  );
  await until(() => calls.length === 1);
  driver.backend.selectCamera("mock-builtin");
  driver.backend.publishFrame();
  await until(() => calls.length === 2);
  controller.abort();
  await done;
  assert.deepEqual(
    calls.map((call) => call.url),
    ["zvid://preview/frame?after=0", "zvid://preview/frame?after=1"],
  );
  assert.equal(frames.length, 1);
  assert.match(frames[0] ?? "", /^blob:/);
  URL.revokeObjectURL(frames[0] ?? "");
});

test("reports desktop actions to the driver", async () => {
  const { driver, client } = connect({ clip: "clip.mp4" });
  await client.invoke("selectCamera", { id: "mock-builtin" });
  await client.invoke("arm");
  await client.invoke("disarm");
  const [take] = await client.invoke("listTakes");
  assert.equal(take.missing, false);
  assert.equal(await client.invoke("revealTake", { id: take.id }), null);
  await client.invoke("openPrivacySettings");
  await assert.rejects(
    client.invoke("revealTake", { id: "nope" }),
    /unknown take/,
  );
  assert.deepEqual(driver.desktop, [
    { action: "revealTake", id: take.id },
    { action: "openPrivacySettings" },
  ]);
});

test("builds media URLs", () => {
  const { client } = connect();
  assert.equal(client.takeUrl("a b"), "zvid://take/a%20b");
  assert.equal(client.thumbUrl("x"), "zvid://thumb/x");
  assert.equal(client.frameUrl("a b", 1.5), "zvid://frames/a%20b?t=1.500");
});

test("fetches host-decoded take frames", async () => {
  // The web driver serves no frames, so answer from a queue.
  const responses = [
    new Response(new Uint8Array([0xff, 0xd8]), { status: 200 }),
    new Response(
      JSON.stringify({
        code: "notFound",
        message: "the take's file is missing",
      }),
      { status: 404 },
    ),
    new Response("unknown take", { status: 404 }),
  ];
  const calls: Call[] = [];
  const client = new Client(connect().driver.config, (async (
    url: string,
    init?: RequestInit,
  ) => {
    calls.push({ url, init });
    return responses.shift();
  }) as typeof fetch);
  const signal = new AbortController().signal;
  const url = await client.takeFrame("t1", 2, signal);
  assert.match(url, /^blob:/);
  URL.revokeObjectURL(url);
  assert.equal(calls[0].url, "zvid://frames/t1?t=2.000");
  assert.equal(calls[0].init?.signal, signal);
  await assert.rejects(client.takeFrame("t1", 3, signal), {
    name: "CommandError",
    code: "notFound",
    message: "the take's file is missing",
  });
  await assert.rejects(client.takeFrame("t2", 0, signal), {
    code: "internal",
    message: "frame failed (404)",
  });
});

/** Yields to pending I/O without timers, which some tests mock. */
async function settle(check: () => boolean): Promise<void> {
  while (!check()) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** A fetch that never answers until its request's signal aborts. */
function hang(init?: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });
}

test("reads the host configuration from the window", () => {
  assert.equal(hostConfig(), undefined);
  const config = connect().driver.config;
  const global = globalThis as { window?: unknown };
  global.window = { __ZVID__: config };
  try {
    assert.equal(hostConfig(), config);
    global.window = {};
    assert.equal(hostConfig(), undefined);
  } finally {
    delete global.window;
  }
});

test("rejoins the event stream after a failed poll", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const batch = (value: EventBatch) =>
    new Response(JSON.stringify(value), { status: 200 });
  const status = (phase: "ready" | "capturing") =>
    ({ event: "status", payload: { phase } }) as unknown as UiEvent;
  const responses: Array<() => Response | Promise<Response>> = [
    () => batch({ cursor: 2, resync: false, events: [status("ready")] }),
    () => new Response("down", { status: 503 }),
    () => {
      throw new TypeError("network down");
    },
    () => batch({ cursor: 7, resync: false, events: [status("capturing")] }),
  ];
  const urls: string[] = [];
  const client = new Client(connect().driver.config, (async (
    url: string,
    init?: RequestInit,
  ) => {
    urls.push(url);
    const next = responses.shift();
    return next ? next() : hang(init);
  }) as typeof fetch);
  const controller = new AbortController();
  const events: UiEvent[] = [];
  let resyncs = 0;
  const done = client.listen(
    (event) => events.push(event),
    () => {
      resyncs++;
    },
    controller.signal,
  );
  await settle(() => urls.length === 2);
  // The 503 waits a second before polling again.
  t.mock.timers.tick(999);
  await settle(() => true);
  assert.equal(urls.length, 2);
  t.mock.timers.tick(1);
  await settle(() => urls.length === 3);
  t.mock.timers.tick(1000);
  await settle(() => urls.length === 5);
  controller.abort();
  await done;
  assert.deepEqual(urls, [
    "zvid://ipc/events",
    "zvid://ipc/events?after=2",
    // A failure forgets the cursor, so the page rejoins and reloads.
    "zvid://ipc/events",
    "zvid://ipc/events",
    "zvid://ipc/events?after=7",
  ]);
  assert.deepEqual(events, [status("ready"), status("capturing")]);
  assert.equal(resyncs, 2);
});

test("stops retrying events when aborted during the backoff", async () => {
  let polls = 0;
  const client = new Client(connect().driver.config, (async () => {
    polls++;
    return new Response("", { status: 500 });
  }) as typeof fetch);
  const controller = new AbortController();
  let resyncs = 0;
  const done = client.listen(
    () => undefined,
    () => {
      resyncs++;
    },
    controller.signal,
  );
  await settle(() => polls === 1);
  // Aborting cancels the one-second wait instead of sitting it out.
  const started = Date.now();
  controller.abort();
  await done;
  assert.ok(Date.now() - started < 500);
  assert.equal(polls, 1);
  assert.equal(resyncs, 0);
});

test("skips empty preview polls and recovers from errors", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const responses: Array<() => Response> = [
    () => new Response(null, { status: 204 }),
    // No X-Frame-Seq header: the next poll asks for the following frame.
    () => new Response(new Uint8Array([1]), { status: 200 }),
    () => new Response("gone", { status: 500 }),
    () =>
      new Response(new Uint8Array([2]), {
        status: 200,
        headers: { "X-Frame-Seq": "9" },
      }),
  ];
  const urls: string[] = [];
  const client = new Client(connect().driver.config, (async (
    url: string,
    init?: RequestInit,
  ) => {
    urls.push(url);
    const next = responses.shift();
    return next ? next() : hang(init);
  }) as typeof fetch);
  const controller = new AbortController();
  const frames: Array<string | null> = [];
  const done = client.streamPreview(
    (url) => frames.push(url),
    controller.signal,
  );
  await settle(() => frames.length === 2);
  // The preview went away; nothing is fetched until the backoff ends.
  assert.equal(frames[1], null);
  assert.equal(urls.length, 3);
  t.mock.timers.tick(1000);
  await settle(() => urls.length === 5);
  controller.abort();
  await done;
  assert.deepEqual(urls, [
    "zvid://preview/frame?after=0",
    "zvid://preview/frame?after=0",
    "zvid://preview/frame?after=1",
    "zvid://preview/frame?after=1",
    "zvid://preview/frame?after=9",
  ]);
  assert.equal(frames.length, 3);
  assert.match(frames[0] ?? "", /^blob:/);
  assert.match(frames[2] ?? "", /^blob:/);
  for (const url of frames) if (url) URL.revokeObjectURL(url);
});
