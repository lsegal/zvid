import { allowedEndpoints, type EndpointPolicy } from "./endpoint-policy.ts";

// zvid's own worker (../signaling) and the public y-webrtc relay are the
// built-in signaling servers. y-webrtc connects to every URL, and peers find
// each other through any one they share, so either can go down without
// breaking sharing. The worker answers keepalive pings without waking its
// Durable Object, so idle clients stay cheap.
export const ZVID_SIGNALING_URL = "wss://signal.zvid.app";
export const PUBLIC_SIGNALING_URL = "wss://y-webrtc-eu.fly.dev";

export const BUILT_IN_SIGNALING_URLS = [
  ZVID_SIGNALING_URL,
  PUBLIC_SIGNALING_URL,
];

export function splitSignalingUrls(value: string) {
  return value
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * The signaling servers a tab may connect to: the built-in ones, the ones
 * the build configured (`VITE_SIGNALING_URL`), and local servers on this
 * machine for development and tests. A tab's override can't point anywhere
 * else.
 */
export function signalingEndpointPolicy(
  configured: readonly string[] = [],
): EndpointPolicy {
  return {
    protocols: ["ws:", "wss:"],
    loopback: true,
    urls: [...BUILT_IN_SIGNALING_URLS, ...configured],
  };
}

// The signaling override, without servers outside the policy, or the
// configured default when that leaves none.
export function resolveSignaling(
  value: string | undefined,
  fallback: string,
  policy = signalingEndpointPolicy(splitSignalingUrls(fallback)),
) {
  const urls = allowedEndpoints(splitSignalingUrls(value ?? ""), policy);
  return urls.length ? urls.join(", ") : fallback;
}
