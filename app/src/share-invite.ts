// Builds and reads collaboration invite links. The link always points at the
// app's own origin (or a configured public URL), and the room password travels
// in the URL fragment so it is never sent to servers or proxies.

export type ShareLinkLocation = {
  origin: string;
  pathname: string;
  // Public URL the app is reached under, e.g. `VITE_PUBLIC_APP_URL`. Wins over
  // the page origin when set.
  publicAppUrl?: string;
};

export type ShareLink = {
  url: string;
  // True when the link points at a loopback or private-network host, so it
  // only works on this machine or network.
  localOnly: boolean;
};

export type InviteParams = {
  room: string;
  password: string;
};

const PASSWORD_PARAM = "password";
// Older links named the sharer's signaling servers. Joiners always use their
// own signaling setting, so it is ignored and scrubbed from the address bar.
const LEGACY_SIGNAL_PARAM = "signal";

const LOCAL_HOSTNAMES: ReadonlySet<string> = new Set([
  "localhost",
  "::1",
  "0.0.0.0",
]);

// Loopback, private and link-local IPv4 ranges.
const PRIVATE_IPV4_PATTERNS = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
];

export function isLocalHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    LOCAL_HOSTNAMES.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) {
    return true;
  }

  return PRIVATE_IPV4_PATTERNS.some((pattern) => pattern.test(host));
}

function parsePublicAppUrl(value: string | undefined) {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }

  try {
    return new URL(trimmed);
  } catch {
    return null;
  }
}

// 16 random bytes, 128 bits. The room name is sent to signaling servers, so
// it has to be too long to guess or sweep.
const SHARE_TOKEN_BYTES = 16;

function randomBytes(count: number) {
  const bytes = new Uint8Array(count);
  crypto.getRandomValues(bytes);
  return bytes;
}

// A fresh room name for a share, as 32 hex characters.
export function generateShareRoomName() {
  return Array.from(randomBytes(SHARE_TOKEN_BYTES), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

// A fresh secret for a share. y-webrtc uses it as the room password, which
// encrypts signaling and keeps out peers without it. It only travels in the
// invite's URL fragment, which servers never see.
export function generateShareSecret() {
  let binary = "";
  for (const byte of randomBytes(SHARE_TOKEN_BYTES)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

// The shortest secret `requireShareSecret` accepts: 16 bytes in unpadded
// base64url, as `generateShareSecret` writes them.
export const MIN_SHARE_SECRET_LENGTH = 22;
const SHARE_SECRET_PATTERN = /^[A-Za-z0-9_-]+$/;
export const MISSING_SHARE_SECRET_MESSAGE =
  "This invite is missing its secret. Ask the host for a new invite link.";

// The secret every collaboration room provider is given as its password.
// Throws when it is missing or shorter than 128 bits, so a room is never
// joined without encryption. scripts/check-collab-secrets.mjs requires every
// provider's password to come from this helper.
export function requireShareSecret(secret: string | undefined) {
  const value = secret?.trim() ?? "";
  if (
    value.length < MIN_SHARE_SECRET_LENGTH ||
    !SHARE_SECRET_PATTERN.test(value)
  ) {
    throw new Error(MISSING_SHARE_SECRET_MESSAGE);
  }
  return value;
}

export function buildPublicShareUrl(
  roomName: string,
  password: string,
  location: ShareLinkLocation,
): ShareLink {
  const publicAppUrl = parsePublicAppUrl(location.publicAppUrl);
  const shareUrl = publicAppUrl
    ? new URL(publicAppUrl.pathname, publicAppUrl.origin)
    : new URL(location.pathname, location.origin);

  shareUrl.searchParams.set("room", roomName);

  const trimmedPassword = password.trim();
  if (trimmedPassword) {
    const fragment = new URLSearchParams();
    fragment.set(PASSWORD_PARAM, trimmedPassword);
    shareUrl.hash = fragment.toString();
  }

  return {
    url: shareUrl.toString(),
    localOnly: !publicAppUrl && isLocalHostname(shareUrl.hostname),
  };
}

function splitInvite(value: string) {
  const hashIndex = value.indexOf("#");
  const beforeHash = hashIndex === -1 ? value : value.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : value.slice(hashIndex + 1);
  const queryIndex = beforeHash.indexOf("?");
  const query =
    queryIndex === -1 ? beforeHash : beforeHash.slice(queryIndex + 1);
  return {
    query: new URLSearchParams(query),
    hash: new URLSearchParams(hash),
  };
}

// Reads the invite parameters from a share URL or a bare query string. The
// password is read from the fragment first, falling back to the query for
// links shared before it moved.
export function parseInviteParams(value: string): InviteParams {
  let query: URLSearchParams;
  let hash: URLSearchParams;
  try {
    const url = new URL(value);
    query = url.searchParams;
    hash = new URLSearchParams(url.hash.slice(1));
  } catch {
    ({ query, hash } = splitInvite(value));
  }

  return {
    room: query.get("room")?.trim() ?? "",
    password:
      hash.get(PASSWORD_PARAM)?.trim() ||
      query.get(PASSWORD_PARAM)?.trim() ||
      "",
  };
}

// Returns `href` without the password in its fragment or query, or the
// signaling servers older links carried, or null when it has neither, so the
// address bar can be scrubbed after reading it.
export function removeInvitePassword(href: string) {
  const url = new URL(href);
  const hash = new URLSearchParams(url.hash.slice(1));
  if (
    !hash.has(PASSWORD_PARAM) &&
    !url.searchParams.has(PASSWORD_PARAM) &&
    !url.searchParams.has(LEGACY_SIGNAL_PARAM)
  ) {
    return null;
  }

  hash.delete(PASSWORD_PARAM);
  url.searchParams.delete(PASSWORD_PARAM);
  url.searchParams.delete(LEGACY_SIGNAL_PARAM);
  url.hash = hash.toString();
  return url.toString();
}

// Returns `href` with the joined room in its query, so refreshing the page
// rejoins it. The password is left out of the URL.
export function withJoinedRoom(href: string, room: string) {
  const url = new URL(href);
  url.searchParams.set("room", room);
  url.searchParams.delete(LEGACY_SIGNAL_PARAM);
  url.searchParams.delete(PASSWORD_PARAM);
  const hash = new URLSearchParams(url.hash.slice(1));
  hash.delete(PASSWORD_PARAM);
  url.hash = hash.toString();
  return url.toString();
}

// Returns `href` without invite parameters, or null when it has none.
export function removeInviteParams(href: string) {
  const url = new URL(href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const params = ["room", LEGACY_SIGNAL_PARAM, PASSWORD_PARAM];
  if (
    !params.some((param) => url.searchParams.has(param)) &&
    !hash.has(PASSWORD_PARAM)
  ) {
    return null;
  }

  for (const param of params) {
    url.searchParams.delete(param);
  }
  hash.delete(PASSWORD_PARAM);
  url.hash = hash.toString();
  return url.toString();
}
