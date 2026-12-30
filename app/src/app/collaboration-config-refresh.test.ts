// collaboration-config caches the page invite per module load, so restoring
// a refreshed tab's password from unreadable session storage gets its own
// file and module instance.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  installWindow,
  inviteHref,
  JOINED_ROOM_KEY,
  loadCollaborationConfig,
  memoryStorage,
} from "./collaboration-config.test-env.ts";

describe("readPageInvite after a refresh", () => {
  it("joins without a password when the remembered room can't be read", async () => {
    const replacedHrefs = installWindow(inviteHref("room-a"), {
      sessionStorage: memoryStorage({ [JOINED_ROOM_KEY]: "{not json" }),
    });
    const config = await loadCollaborationConfig({ DEV: true });

    assert.deepEqual(config.readPageInvite(), {
      room: "room-a",
      password: "",
    });
    assert.deepEqual(replacedHrefs, []);
  });
});
