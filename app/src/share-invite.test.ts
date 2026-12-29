import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPublicShareUrl,
  generateShareRoomName,
  generateShareSecret,
  isLocalHostname,
  MISSING_SHARE_SECRET_MESSAGE,
  parseInviteParams,
  removeInviteParams,
  removeInvitePassword,
  requireShareSecret,
  withJoinedRoom,
} from "./share-invite.ts";

describe("buildPublicShareUrl", () => {
  it("keeps the deployed origin and path", () => {
    const { url, localOnly } = buildPublicShareUrl("abc123", "", {
      origin: "https://zvid.example.com",
      pathname: "/app/",
    });
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://zvid.example.com");
    assert.equal(parsed.pathname, "/app/");
    assert.equal(parsed.searchParams.get("room"), "abc123");
    assert.equal(parsed.searchParams.has("signal"), false);
    assert.equal(parsed.hash, "");
    assert.equal(localOnly, false);
  });

  it("uses the configured public app URL over the page origin", () => {
    const { url, localOnly } = buildPublicShareUrl("abc123", "", {
      origin: "http://localhost:1420",
      pathname: "/",
      publicAppUrl: "https://public.example.com/zvid/",
    });
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://public.example.com");
    assert.equal(parsed.pathname, "/zvid/");
    assert.equal(localOnly, false);
  });

  it("ignores a blank or invalid public app URL", () => {
    for (const publicAppUrl of ["", "   ", "not a url"]) {
      const { url } = buildPublicShareUrl("abc123", "", {
        origin: "https://zvid.example.com",
        pathname: "/",
        publicAppUrl,
      });
      assert.equal(new URL(url).origin, "https://zvid.example.com");
    }
  });

  it("flags a localhost or private origin as local-only", () => {
    for (const origin of [
      "http://localhost:1420",
      "http://127.0.0.1:1420",
      "http://192.168.1.20:1420",
      "http://10.0.0.5:1420",
      "http://[::1]:1420",
    ]) {
      const { url, localOnly } = buildPublicShareUrl("abc123", "", {
        origin,
        pathname: "/",
      });
      assert.equal(new URL(url).origin, origin);
      assert.equal(localOnly, true, origin);
    }
  });

  it("puts the password in the fragment, never the query", () => {
    const { url } = buildPublicShareUrl("abc123", " s3cr&t ", {
      origin: "https://zvid.example.com",
      pathname: "/",
    });
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.has("password"), false);
    assert.equal(
      new URLSearchParams(parsed.hash.slice(1)).get("password"),
      "s3cr&t",
    );
  });
});

describe("parseInviteParams", () => {
  it("round-trips a built share URL", () => {
    const { url } = buildPublicShareUrl("abc123", "s3cr&t", {
      origin: "https://zvid.example.com",
      pathname: "/",
    });
    assert.deepEqual(parseInviteParams(url), {
      room: "abc123",
      password: "s3cr&t",
    });
  });

  it("reads old links, ignoring their signaling servers", () => {
    assert.deepEqual(
      parseInviteParams(
        "http://203.0.113.7:1420/?room=abc123&signal=wss%3A%2F%2Fs&password=old",
      ),
      { room: "abc123", password: "old" },
    );
  });

  it("prefers the fragment password over the query", () => {
    const invite = parseInviteParams(
      "https://zvid.example.com/?room=r&password=query#password=hash",
    );
    assert.equal(invite.password, "hash");
  });

  it("reads a bare query string with a fragment", () => {
    assert.deepEqual(parseInviteParams("?room=r#password=p"), {
      room: "r",
      password: "p",
    });
    assert.equal(parseInviteParams("room=r").room, "r");
  });
});

describe("removeInvitePassword", () => {
  it("clears the password from the fragment", () => {
    assert.equal(
      removeInvitePassword("https://zvid.example.com/?room=r#password=p"),
      "https://zvid.example.com/?room=r",
    );
  });

  it("clears the password from the query of old links", () => {
    assert.equal(
      removeInvitePassword("https://zvid.example.com/?room=r&password=p"),
      "https://zvid.example.com/?room=r",
    );
  });

  it("keeps other fragment entries", () => {
    assert.equal(
      removeInvitePassword("https://zvid.example.com/?room=r#password=p&x=1"),
      "https://zvid.example.com/?room=r#x=1",
    );
  });

  it("clears the signaling servers older links carried", () => {
    assert.equal(
      removeInvitePassword(
        "https://zvid.example.com/?room=r&signal=wss%3A%2F%2Fs#password=p",
      ),
      "https://zvid.example.com/?room=r",
    );
  });

  it("returns null when there is no password to clear", () => {
    assert.equal(
      removeInvitePassword("https://zvid.example.com/?room=r#section"),
      null,
    );
  });
});

describe("withJoinedRoom", () => {
  it("puts only the room in the query", () => {
    assert.equal(
      withJoinedRoom("https://zvid.example.com/app?x=1&signal=s", "abc"),
      "https://zvid.example.com/app?x=1&room=abc",
    );
  });

  it("never keeps a password in the URL", () => {
    assert.equal(
      withJoinedRoom(
        "https://zvid.example.com/?password=old#password=p&x=1",
        "abc",
      ),
      "https://zvid.example.com/?room=abc#x=1",
    );
  });
});

describe("removeInviteParams", () => {
  it("clears the room, signaling servers and password", () => {
    assert.equal(
      removeInviteParams(
        "https://zvid.example.com/?room=r&signal=s&x=1#password=p",
      ),
      "https://zvid.example.com/?x=1",
    );
  });

  it("returns null when there is no invite", () => {
    assert.equal(removeInviteParams("https://zvid.example.com/?x=1"), null);
  });
});

describe("isLocalHostname", () => {
  it("treats public hosts as shareable", () => {
    assert.equal(isLocalHostname("zvid.example.com"), false);
    assert.equal(isLocalHostname("172.32.0.1"), false);
    assert.equal(isLocalHostname("203.0.113.7"), false);
  });
});

describe("share tokens", () => {
  it("generates 128-bit hex room names", () => {
    const names = new Set(
      Array.from({ length: 64 }, () => generateShareRoomName()),
    );
    assert.equal(names.size, 64);
    for (const name of names) {
      assert.match(name, /^[0-9a-f]{32}$/);
    }
  });

  it("generates 128-bit URL-safe secrets", () => {
    const secrets = new Set(
      Array.from({ length: 64 }, () => generateShareSecret()),
    );
    assert.equal(secrets.size, 64);
    for (const secret of secrets) {
      assert.match(secret, /^[\w-]{22}$/);
      const bytes = Buffer.from(secret, "base64url");
      assert.equal(bytes.length, 16);
    }
  });

  it("puts the secret in the fragment and reads it back", () => {
    const secret = generateShareSecret();
    const { url } = buildPublicShareUrl(generateShareRoomName(), secret, {
      origin: "https://zvid.example.com",
      pathname: "/",
    });
    assert.equal(new URL(url).searchParams.has("password"), false);
    assert.equal(parseInviteParams(url).password, secret);
  });
});

describe("requireShareSecret", () => {
  const SECRET = "AbCdEfGhIjKlMnOpQrStU_";

  it("returns a 128-bit base64url secret, trimmed", () => {
    assert.equal(requireShareSecret(SECRET), SECRET);
    assert.equal(requireShareSecret(` ${SECRET}-x \n`), `${SECRET}-x`);
  });

  it("refuses a missing, short or malformed secret", () => {
    for (const secret of [
      undefined,
      "",
      "   ",
      "s3cret",
      SECRET.slice(1),
      `${SECRET.slice(1)}!`,
      `${SECRET} ${SECRET}`,
    ]) {
      assert.throws(
        () => requireShareSecret(secret),
        new Error(MISSING_SHARE_SECRET_MESSAGE),
        String(secret),
      );
    }
  });
});
