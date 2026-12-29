import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkEndpointSinks,
  collectSourceFiles,
  findSinks,
} from "./check-endpoint-sinks.mjs";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");

function unsafe(text, path = "src/example.ts") {
  return findSinks(path, text)
    .filter((sink) => !sink.safe)
    .map(({ sink, argument }) => `${sink}(${argument})`);
}

describe("findSinks", () => {
  it("accepts literals and literal consts", () => {
    assert.deepEqual(
      unsafe(`
        const RELAY = "ws://127.0.0.1:47311";
        new WebSocket("wss://signal.zvid.app");
        new WebSocket(RELAY);
        new EventSource(\`/events\`);
        fetch("/api/ice-servers");
        void import("mediabunny");
      `),
      [],
    );
  });

  it("accepts constants from allowlisted modules", () => {
    assert.deepEqual(
      unsafe(`
        import { ZVID_SIGNALING_URL } from "./signaling-servers.ts";
        import { NATIVE_RELAY_ICE_SERVERS_URL as ICE } from "../ice-servers";
        new WebSocket(ZVID_SIGNALING_URL);
        fetch(ICE);
      `),
      [],
    );
  });

  it("accepts the validators from endpoint-policy only", () => {
    assert.deepEqual(
      unsafe(`
        import { assertAllowedEndpoint, allowedEndpoints } from "../endpoint-policy.ts";
        new WebSocket(assertAllowedEndpoint(url, POLICY));
        new WebrtcProvider(room, doc, { signaling: allowedEndpoints(urls, POLICY) });
      `),
      [],
    );
    assert.deepEqual(
      unsafe(`
        import { assertAllowedEndpoint } from "./not-the-policy.ts";
        new WebSocket(assertAllowedEndpoint(url, POLICY));
      `),
      ["new WebSocket(assertAllowedEndpoint(url, POLICY))"],
    );
  });

  it("flags URL- and storage-derived endpoints at every sink", () => {
    assert.deepEqual(
      unsafe(`
        const params = new URLSearchParams(location.search);
        new WebSocket(params.get("agent-relay"));
        new EventSource(location.hash.slice(1));
        fetch(sessionStorage.getItem("endpoint"));
        window.fetch(localStorage.getItem("endpoint"));
        globalThis.fetch(location.origin + "/x");
        void import(params.get("plugin"));
        const provider = new WebrtcProvider(room, doc, {
          signaling: [localStorage.getItem("signal")],
        });
        const options = { signaling };
        new WebrtcProvider(room, doc, options);
      `),
      [
        'new WebSocket(params.get("agent-relay"))',
        "new EventSource(location.hash.slice(1))",
        'fetch(sessionStorage.getItem("endpoint"))',
        'fetch(localStorage.getItem("endpoint"))',
        'fetch(location.origin + "/x")',
        'import()(params.get("plugin"))',
        'signaling([localStorage.getItem("signal")])',
        "signaling(options)",
      ],
    );
  });

  it("flags a socket factory that skips the validator", () => {
    assert.deepEqual(
      unsafe(`const create = (target: string) => new WebSocket(target);`),
      ["new WebSocket(target)"],
    );
  });

  it("ignores type-only imports and unrelated fetch methods", () => {
    assert.deepEqual(
      unsafe(`
        type Dialog = typeof import("@tauri-apps/plugin-dialog");
        host.fetch(url);
        const status = { signaling: [] };
      `),
      [],
    );
  });

  it("parses TSX", () => {
    assert.deepEqual(
      unsafe(`const view = <div onClick={() => fetch(url)} />;`, "src/a.tsx"),
      ["fetch(url)"],
    );
  });
});

describe("checkEndpointSinks", () => {
  const sink = {
    file: "src/a.ts",
    sink: "fetch",
    argument: "url",
    line: 1,
    safe: null,
  };

  it("fails a sink that is neither safe nor allowlisted", () => {
    const result = checkEndpointSinks([sink], []);
    assert.deepEqual(result.failures, [sink]);
  });

  it("passes an allowlisted sink with a reason", () => {
    const entry = {
      file: "src/a.ts",
      sink: "fetch",
      argument: "url",
      reason: "blob",
    };
    assert.deepEqual(checkEndpointSinks([sink], [entry]), {
      failures: [],
      stale: [],
      unexplained: [],
    });
  });

  it("reports stale and unexplained allowlist entries", () => {
    const stale = {
      file: "src/gone.ts",
      sink: "fetch",
      argument: "url",
      reason: "x",
    };
    const bare = {
      file: "src/a.ts",
      sink: "fetch",
      argument: "url",
      reason: " ",
    };
    const result = checkEndpointSinks([sink], [stale, bare]);
    assert.deepEqual(result.stale, [stale]);
    assert.deepEqual(result.unexplained, [bare]);
  });
});

describe("app/src", () => {
  it("routes every network sink through the policy or the allowlist", () => {
    const sinks = collectSourceFiles(join(appDir, "src"), appDir).flatMap(
      (path) => findSinks(path, readFileSync(join(appDir, path), "utf8")),
    );
    const allowlist = JSON.parse(
      readFileSync(
        join(appDir, "scripts/endpoint-sinks-allowlist.json"),
        "utf8",
      ),
    );
    const result = checkEndpointSinks(sinks, allowlist);
    assert.deepEqual(result.failures, []);
    assert.deepEqual(result.stale, []);
    assert.deepEqual(result.unexplained, []);
    assert.ok(
      sinks.some(
        (found) =>
          found.file === "src/agent-relay/web-tab.ts" &&
          found.sink === "new WebSocket" &&
          found.safe === "validator",
      ),
    );
  });
});
