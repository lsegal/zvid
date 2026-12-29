// The one gate between an endpoint URL that came from outside the build (the
// page URL, browser storage, an invite) and a network sink: `new WebSocket`,
// `new EventSource`, `fetch`, dynamic `import()` or y-webrtc's `signaling`
// list. app/scripts/check-endpoint-sinks.mjs fails CI when a sink's URL is
// anything but a literal, a constant from an allowlisted module, or the
// return value of a validator in this module.

export type EndpointPolicy = {
  /** Allowed URL schemes, with the trailing colon (`"ws:"`). */
  readonly protocols: readonly string[];
  /** Accept any port on 127.0.0.1, localhost or [::1]. */
  readonly loopback?: boolean;
  /** Exact endpoints accepted as well, such as the built-in servers. */
  readonly urls?: readonly string[];
};

/** A local relay or test server: a WebSocket on this machine only. */
export const LOOPBACK_WEBSOCKET_POLICY: EndpointPolicy = {
  protocols: ["ws:", "wss:"],
  loopback: true,
};

// URL() normalizes every IPv4 spelling of loopback (`127.1`, `0x7f.0.0.1`)
// to 127.0.0.1, so these exact hostnames are all that has to match. Anything
// else, such as `localhost.attacker.example` or `127.0.0.1.nip.io`, is a
// name someone else's DNS answers for.
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
]);

function parse(url: string) {
  try {
    return new URL(url.trim());
  } catch {
    return null;
  }
}

function normalized(url: string) {
  return parse(url)?.href ?? null;
}

export function isAllowedEndpoint(url: string, policy: EndpointPolicy) {
  const parsed = parse(url);
  if (!parsed) return false;
  if (!policy.protocols.includes(parsed.protocol)) return false;
  // `ws://127.0.0.1@evil.example` puts the loopback address in the userinfo.
  if (parsed.username || parsed.password) return false;
  if (policy.loopback && LOOPBACK_HOSTNAMES.has(parsed.hostname)) return true;
  return (policy.urls ?? []).some(
    (allowed) => normalized(allowed) === parsed.href,
  );
}

export class EndpointPolicyError extends Error {
  constructor(url: string) {
    super(`Endpoint not allowed: ${url}`);
    this.name = "EndpointPolicyError";
  }
}

/** The URL when the policy allows it; throws EndpointPolicyError otherwise. */
export function assertAllowedEndpoint(url: string, policy: EndpointPolicy) {
  if (!isAllowedEndpoint(url, policy)) throw new EndpointPolicyError(url);
  return url.trim();
}

/** The URLs the policy allows, in order, without the rest. */
export function allowedEndpoints(
  urls: readonly string[],
  policy: EndpointPolicy,
) {
  return urls
    .filter((url) => isAllowedEndpoint(url, policy))
    .map((url) => url.trim());
}
