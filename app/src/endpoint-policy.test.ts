import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  agentRelayUrlFromSearch,
  connectWebTabAgentRelay,
  resolveAgentRelayUrl,
} from "./agent-relay/web-tab.ts";
import {
  allowedEndpoints,
  assertAllowedEndpoint,
  EndpointPolicyError,
  isAllowedEndpoint,
  LOOPBACK_WEBSOCKET_POLICY,
} from "./endpoint-policy.ts";
import { parseInviteParams } from "./share-invite.ts";
import {
  BUILT_IN_SIGNALING_URLS,
  resolveSignaling,
  signalingEndpointPolicy,
} from "./signaling-servers.ts";

// Every entry point that turns the page URL, browser storage or an invite
// into an endpoint runs against the same corpus. None of these may get
// through to a socket.
const HOSTILE = [
  "wss://evil.example",
  "ws://evil.example:47311",
  "wss://attacker.example/relay",
  "ws://localhost.attacker.example:47311",
  "ws://localhost.:47311",
  "ws://127.0.0.1.nip.io:47311",
  "ws://127.0.0.1@evil.example:47311",
  "ws://127.0.0.1:47311@evil.example",
  "ws://user:pass@127.0.0.1:47311",
  "ws://evil.example#@127.0.0.1:47311",
  "ws://evil.example/127.0.0.1",
  "ws://evil.example?127.0.0.1",
  "ws://[::ffff:127.0.0.1]:47311",
  "ws://[2001:db8::1]:47311",
  "ws://0.0.0.0:47311",
  "ws://10.0.0.5:47311",
  "ws://192.168.1.2:47311",
  "http://127.0.0.1:47311",
  "https://127.0.0.1:47311",
  "javascript:alert(1)",
  "//evil.example",
  "evil.example:47311",
  "",
  " ",
];

// Loopback in all its spellings stays allowed for local relays and tests.
const LOOPBACK = [
  "ws://127.0.0.1:47311",
  "ws://localhost:47311",
  "ws://LOCALHOST:47311",
  "ws://[::1]:47311",
  "ws://127.1:47311",
  "ws://0x7f000001:47311",
  "wss://127.0.0.1:47311",
];

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    values,
  };
}

describe("isAllowedEndpoint", () => {
  for (const url of HOSTILE) {
    it(`rejects ${JSON.stringify(url)} under the loopback policy`, () => {
      assert.equal(isAllowedEndpoint(url, LOOPBACK_WEBSOCKET_POLICY), false);
      assert.throws(
        () => assertAllowedEndpoint(url, LOOPBACK_WEBSOCKET_POLICY),
        EndpointPolicyError,
      );
    });
  }

  for (const url of LOOPBACK) {
    it(`accepts ${url} under the loopback policy`, () => {
      assert.equal(assertAllowedEndpoint(url, LOOPBACK_WEBSOCKET_POLICY), url);
    });
  }

  it("matches listed endpoints exactly, after normalizing", () => {
    const policy = { protocols: ["wss:"], urls: ["wss://signal.zvid.app"] };
    assert.equal(isAllowedEndpoint("wss://signal.zvid.app", policy), true);
    assert.equal(isAllowedEndpoint("wss://SIGNAL.zvid.app/", policy), true);
    assert.equal(
      isAllowedEndpoint("wss://signal.zvid.app.evil", policy),
      false,
    );
    assert.equal(isAllowedEndpoint("wss://signal.zvid.app/x", policy), false);
    assert.equal(isAllowedEndpoint("ws://signal.zvid.app", policy), false);
    assert.equal(isAllowedEndpoint("ws://127.0.0.1:1", policy), false);
  });

  it("filters a list down to the allowed endpoints", () => {
    assert.deepEqual(
      allowedEndpoints(
        ["wss://evil.example", " ws://127.0.0.1:4444 "],
        LOOPBACK_WEBSOCKET_POLICY,
      ),
      ["ws://127.0.0.1:4444"],
    );
  });
});

describe("agent relay entry points", () => {
  // A bare `?agent-relay` means the default loopback port, so only
  // non-empty values are hostile here.
  for (const url of HOSTILE.filter((value) => value.trim())) {
    const search = `?agent-relay=${encodeURIComponent(url)}`;
    it(`ignores ${JSON.stringify(url)} from the page URL`, () => {
      assert.equal(agentRelayUrlFromSearch(search), null);
      const storage = memoryStorage();
      assert.equal(resolveAgentRelayUrl(search, storage), null);
      assert.equal(storage.values.size, 0);
    });
  }

  for (const url of HOSTILE) {
    it(`ignores ${JSON.stringify(url)} preloaded in session storage`, () => {
      const storage = memoryStorage({ "zvid.agentRelayUrl": url });
      assert.equal(resolveAgentRelayUrl("", storage), null);
    });
  }

  for (const url of LOOPBACK) {
    it(`keeps ${url} from the page URL and storage`, () => {
      const search = `?agent-relay=${encodeURIComponent(url)}`;
      assert.equal(agentRelayUrlFromSearch(search), url);
      const storage = memoryStorage({ "zvid.agentRelayUrl": url });
      assert.equal(resolveAgentRelayUrl("", storage), url);
    });
  }

  it("refuses to open a socket to a URL that bypassed the parsers", () => {
    const opened: string[] = [];
    const original = globalThis.WebSocket;
    globalThis.WebSocket = class {
      constructor(url: string) {
        opened.push(url);
      }
      addEventListener() {}
      close() {}
    } as unknown as typeof WebSocket;
    try {
      for (const url of HOSTILE) {
        assert.throws(
          () => connectWebTabAgentRelay(() => undefined, url, { version: "t" }),
          EndpointPolicyError,
        );
      }
      const stop = connectWebTabAgentRelay(
        () => undefined,
        "ws://127.0.0.1:47311",
        { version: "t" },
      );
      stop();
    } finally {
      globalThis.WebSocket = original;
    }
    assert.deepEqual(opened, ["ws://127.0.0.1:47311"]);
  });
});

describe("signaling override", () => {
  const configured = ["wss://signal.example.org"];
  const fallback = [...BUILT_IN_SIGNALING_URLS, ...configured].join(", ");
  const policy = signalingEndpointPolicy(configured);

  for (const url of HOSTILE) {
    it(`falls back to the configured servers for ${JSON.stringify(url)}`, () => {
      assert.equal(resolveSignaling(url, fallback, policy), fallback);
      assert.equal(resolveSignaling(url, fallback), fallback);
    });
  }

  it("drops hostile servers from a mixed override", () => {
    assert.equal(
      resolveSignaling(
        `wss://evil.example, ${BUILT_IN_SIGNALING_URLS[0]}`,
        fallback,
        policy,
      ),
      BUILT_IN_SIGNALING_URLS[0],
    );
  });

  it("keeps built-in, configured and loopback servers", () => {
    for (const url of [
      ...BUILT_IN_SIGNALING_URLS,
      ...configured,
      "ws://127.0.0.1:4444",
      "ws://localhost:4444",
      "ws://[::1]:4444",
    ]) {
      assert.equal(resolveSignaling(url, fallback, policy), url);
    }
  });
});

describe("invites", () => {
  it("carry no endpoint, whatever they name", () => {
    for (const url of HOSTILE) {
      const invite = parseInviteParams(
        `https://use.zvid.app/?room=abc&signal=${encodeURIComponent(url)}&agent-relay=${encodeURIComponent(url)}#password=pw`,
      );
      assert.deepEqual(invite, { room: "abc", password: "pw" });
    }
  });
});
