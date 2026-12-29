import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BUILT_IN_SIGNALING_URLS,
  PUBLIC_SIGNALING_URL,
  resolveSignaling,
  signalingEndpointPolicy,
  ZVID_SIGNALING_URL,
} from "./signaling-servers.ts";

const DEFAULT = BUILT_IN_SIGNALING_URLS.join(", ");

describe("signaling defaults", () => {
  it("uses zvid's worker and the public relay, so either can be down", () => {
    assert.equal(ZVID_SIGNALING_URL, "wss://signal.zvid.app");
    assert.deepEqual(BUILT_IN_SIGNALING_URLS, [
      ZVID_SIGNALING_URL,
      PUBLIC_SIGNALING_URL,
    ]);
  });

  it("uses the default without an override", () => {
    assert.equal(resolveSignaling(undefined, DEFAULT), DEFAULT);
    assert.equal(resolveSignaling(" , ", DEFAULT), DEFAULT);
  });

  it("uses an override within the policy as given", () => {
    assert.equal(
      resolveSignaling(PUBLIC_SIGNALING_URL, DEFAULT),
      PUBLIC_SIGNALING_URL,
    );
    assert.equal(
      resolveSignaling("ws://127.0.0.1:4444", DEFAULT),
      "ws://127.0.0.1:4444",
    );
    assert.equal(
      resolveSignaling(
        "wss://mine.example",
        DEFAULT,
        signalingEndpointPolicy(["wss://mine.example"]),
      ),
      "wss://mine.example",
    );
  });

  it("drops override servers outside the policy", () => {
    assert.equal(
      resolveSignaling("wss://old-default.example", DEFAULT),
      DEFAULT,
    );
    assert.equal(
      resolveSignaling(`${PUBLIC_SIGNALING_URL},wss://mine.example`, DEFAULT),
      PUBLIC_SIGNALING_URL,
    );
  });
});
