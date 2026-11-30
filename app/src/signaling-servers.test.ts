import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BUILT_IN_SIGNALING_URLS,
  PUBLIC_SIGNALING_URL,
  resolveStoredSignaling,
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

  it("uses the default when nothing is stored", () => {
    assert.equal(resolveStoredSignaling(undefined, DEFAULT), DEFAULT);
    assert.equal(resolveStoredSignaling(" , ", DEFAULT), DEFAULT);
  });

  it("uses a stored setting as stored", () => {
    assert.equal(
      resolveStoredSignaling(PUBLIC_SIGNALING_URL, DEFAULT),
      PUBLIC_SIGNALING_URL,
    );
    assert.equal(
      resolveStoredSignaling("wss://old-default.example", DEFAULT),
      "wss://old-default.example",
    );
    assert.equal(
      resolveStoredSignaling(
        `${PUBLIC_SIGNALING_URL},wss://mine.example`,
        DEFAULT,
      ),
      `${PUBLIC_SIGNALING_URL}, wss://mine.example`,
    );
  });
});
