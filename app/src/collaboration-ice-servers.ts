// ICE servers for collaboration sessions: the STUN defaults and the
// `VITE_ICE_SERVERS` config that can add TURN (see
// collaboration-diagnostics.ts).

// simple-peer's own defaults. Without TURN, peers behind symmetric NAT, CGNAT
// or strict firewalls cannot connect.
export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  {
    urls: ["stun:stun.l.google.com:19302", "stun:global.stun.twilio.com:3478"],
  },
];

export function isIceServer(value: unknown): value is RTCIceServer {
  if (!value || typeof value !== "object") {
    return false;
  }
  const { urls, username, credential } = value as Record<string, unknown>;
  const validUrls =
    (typeof urls === "string" && urls.trim() !== "") ||
    (Array.isArray(urls) &&
      urls.length > 0 &&
      urls.every((url) => typeof url === "string" && url.trim() !== ""));
  return (
    validUrls &&
    (username === undefined || typeof username === "string") &&
    (credential === undefined || typeof credential === "string")
  );
}

/**
 * Parses `VITE_ICE_SERVERS`: a JSON array of RTCIceServer objects, or a single
 * object. Returns the STUN defaults when unset, and throws when it is set but
 * invalid so a broken TURN config is not silently ignored.
 */
export function parseIceServers(value: string | undefined): RTCIceServer[] {
  const raw = value?.trim();
  if (!raw) {
    return DEFAULT_ICE_SERVERS;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("VITE_ICE_SERVERS is not valid JSON.");
  }

  const servers = Array.isArray(parsed) ? parsed : [parsed];
  if (servers.length === 0 || !servers.every(isIceServer)) {
    throw new Error(
      'VITE_ICE_SERVERS must be a JSON array of { "urls": ..., "username"?, "credential"? } objects.',
    );
  }
  return servers;
}

export function hasTurnServer(servers: RTCIceServer[]) {
  return servers.some((server) =>
    (Array.isArray(server.urls) ? server.urls : [server.urls]).some((url) =>
      /^turns?:/i.test(url),
    ),
  );
}
