import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  checkSource,
  checkTree,
  isScopedFile,
} from "./check-collab-secrets.mjs";

const PROVIDER_FILE = "src/collaboration-room.ts";
const GENERATOR_FILE = "src/share-invite.ts";

function providerSource(password) {
  return `import { WebrtcProvider } from "y-webrtc";
import { requireShareSecret } from "./share-invite.ts";
export function open(options, doc) {
  return new WebrtcProvider(options.roomName, doc, {
    ${password}
    signaling: options.signalingUrls,
  });
}
`;
}

const STRONG_GENERATORS = `const SHARE_TOKEN_BYTES = 16;
function randomBytes(count) {
  const bytes = new Uint8Array(count);
  crypto.getRandomValues(bytes);
  return bytes;
}
export function generateShareRoomName() {
  return Array.from(randomBytes(SHARE_TOKEN_BYTES), (b) => b.toString(16)).join("");
}
export function generateShareSecret() {
  return btoa(String.fromCharCode(...randomBytes(SHARE_TOKEN_BYTES)));
}
`;

describe("check-collab-secrets provider passwords", () => {
  it("accepts a password from requireShareSecret", () => {
    assert.deepEqual(
      checkSource(
        PROVIDER_FILE,
        providerSource("password: requireShareSecret(options.password),"),
      ),
      [],
    );
  });

  const rejected = [
    [
      "the trimmed-or-undefined password on main",
      "password: options.password?.trim() || undefined,",
    ],
    ["password: undefined", "password: undefined,"],
    ["an empty password", 'password: "",'],
    ["the raw option", "password: options.password,"],
    ["a shorthand password", "password,"],
    [
      "an optional helper call",
      "password: requireShareSecret?.(options.password),",
    ],
    [
      "a helper fallback",
      'password: requireShareSecret(options.password) || "",',
    ],
    ["no password at all", ""],
  ];
  for (const [label, password] of rejected) {
    it(`rejects ${label}`, () => {
      const problems = checkSource(PROVIDER_FILE, providerSource(password));
      assert.equal(problems.length, 1, problems.join("\n"));
      assert.match(problems[0], /new WebrtcProvider/);
    });
  }

  it("rejects a provider without an options object", () => {
    const problems = checkSource(
      "src/other.ts",
      "new WebrtcProvider(room, doc);\nnew WebrtcProvider(room, doc, opts);",
    );
    assert.equal(problems.length, 2);
  });

  it("checks providers outside the collaboration modules too", () => {
    assert.equal(
      checkSource("src/elsewhere.ts", providerSource("password: undefined,"))
        .length,
      1,
    );
  });
});

describe("check-collab-secrets room and secret generators", () => {
  it("accepts generators that draw 16 bytes through a helper", () => {
    assert.deepEqual(checkSource(GENERATOR_FILE, STRONG_GENERATORS), []);
  });

  it("rejects the 8-hex-character room on main", () => {
    const problems = checkSource(
      "src/app/collaboration-config.ts",
      `function buildShareRoomName() {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 8);
}`,
    );
    assert.ok(problems.some((p) => /truncating randomUUID/.test(p)));
    assert.ok(problems.some((p) => /buildShareRoomName must draw/.test(p)));
  });

  it("rejects randomUUID().slice(0, 12)", () => {
    const problems = checkSource(
      GENERATOR_FILE,
      "export const generateShareRoomName = () => crypto.randomUUID().slice(0, 12);",
    );
    assert.ok(problems.some((p) => /truncating randomUUID/.test(p)));
    assert.ok(problems.some((p) => /generateShareRoomName must draw/.test(p)));
  });

  it("rejects a secret from Math.random", () => {
    const problems = checkSource(
      GENERATOR_FILE,
      "export function generateShareSecret() { return Math.random().toString(36).slice(2); }",
    );
    assert.ok(problems.some((p) => /Math\.random is not allowed/.test(p)));
    assert.ok(problems.some((p) => /generateShareSecret must draw/.test(p)));
  });

  it("rejects fewer than 16 random bytes", () => {
    const problems = checkSource(
      GENERATOR_FILE,
      STRONG_GENERATORS.replace(
        "SHARE_TOKEN_BYTES = 16",
        "SHARE_TOKEN_BYTES = 8",
      ),
    );
    assert.ok(problems.some((p) => /at least 16 bytes \(got 8\)/.test(p)));
    assert.ok(problems.some((p) => /generateShareSecret must draw/.test(p)));
  });

  it("rejects a buffer size it cannot fix statically", () => {
    const problems = checkSource(
      GENERATOR_FILE,
      "export function generateShareSecret(n) { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; }",
    );
    assert.ok(problems.some((p) => /fixes statically/.test(p)));
  });

  it("only scopes collaboration and share modules", () => {
    assert.equal(isScopedFile("src/collaboration-room.ts"), true);
    assert.equal(isScopedFile("src/app/collaboration-config.ts"), true);
    assert.equal(isScopedFile("src/hooks/useCollaboration.ts"), true);
    assert.equal(isScopedFile("src/share-invite.ts"), true);
    assert.equal(isScopedFile("src/share-invite.test.ts"), false);
    assert.equal(isScopedFile("src/app/util.ts"), false);
    assert.deepEqual(
      checkSource(
        "src/app/util.ts",
        "export const pick = () => Math.random();",
      ),
      [],
    );
  });
});

describe("check-collab-secrets on the app", () => {
  it("passes on app/src", () => {
    assert.deepEqual(checkTree(), []);
  });
});
