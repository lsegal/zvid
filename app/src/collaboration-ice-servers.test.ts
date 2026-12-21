import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_ICE_SERVERS,
  hasTurnServer,
  isIceServer,
  parseIceServers,
} from "./collaboration-ice-servers.ts";

describe("isIceServer", () => {
  it("rejects values that are not objects", () => {
    for (const value of [null, undefined, 0, "", "stun:stun.example", true]) {
      assert.equal(isIceServer(value), false, String(value));
    }
  });

  it("accepts a string or non-empty string-array urls", () => {
    assert.equal(isIceServer({ urls: "stun:stun.example" }), true);
    assert.equal(
      isIceServer({
        urls: ["turn:turn.example"],
        username: "user",
        credential: "secret",
      }),
      true,
    );
  });

  it("rejects blank or missing urls and non-string credentials", () => {
    assert.equal(isIceServer({}), false);
    assert.equal(isIceServer({ urls: "  " }), false);
    assert.equal(isIceServer({ urls: [] }), false);
    assert.equal(isIceServer({ urls: ["stun:ok", ""] }), false);
    assert.equal(isIceServer({ urls: "stun:ok", username: 1 }), false);
    assert.equal(isIceServer({ urls: "stun:ok", credential: {} }), false);
  });
});

describe("parseIceServers", () => {
  it("rejects arrays holding a null entry", () => {
    assert.throws(
      () => parseIceServers('[{"urls":"stun:ok"},null]'),
      /must be a JSON array/,
    );
    assert.throws(() => parseIceServers("null"), /must be a JSON array/);
  });

  it("returns the defaults when unset and wraps a single object", () => {
    assert.equal(parseIceServers("   "), DEFAULT_ICE_SERVERS);
    assert.deepEqual(parseIceServers('{"urls":"turn:t.example"}'), [
      { urls: "turn:t.example" },
    ]);
    assert.throws(() => parseIceServers("{"), /not valid JSON/);
    assert.throws(() => parseIceServers("[]"), /must be a JSON array/);
  });
});

describe("hasTurnServer", () => {
  it("finds turn and turns urls in strings or arrays", () => {
    assert.equal(hasTurnServer(DEFAULT_ICE_SERVERS), false);
    assert.equal(hasTurnServer([{ urls: "TURNS:t.example:443" }]), true);
    assert.equal(
      hasTurnServer([{ urls: ["stun:s.example", "turn:t.example"] }]),
      true,
    );
  });
});
