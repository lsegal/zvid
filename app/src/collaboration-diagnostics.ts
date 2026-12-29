// Connection diagnostics for collaboration sessions: ICE server config, the
// connection summary shown in the header, and the rows of the diagnostics
// dialog. Plain data so both can be tested without a browser.

import { hasTurnServer } from "./collaboration-ice-servers.ts";
import { MISSING_SHARE_SECRET_MESSAGE } from "./share-invite.ts";

export {
  DEFAULT_ICE_SERVERS,
  hasTurnServer,
  isIceServer,
  parseIceServers,
} from "./collaboration-ice-servers.ts";

export type CollaborationRole = "host" | "guest";

export type SignalingStatus = {
  url: string;
  connected: boolean;
};

export type CollaborationDiagnostics = {
  signaling: SignalingStatus[];
  // No signaling server connected within the grace period.
  signalingTimedOut: boolean;
  // WebRTC peers discovered through signaling, connected or not.
  peersFound: number;
  // WebRTC peers whose data channel is open.
  peersConnected: number;
  // Discovered peers that never connected within the grace period.
  peersStalled: number;
  // Tabs of this same browser profile, synced over BroadcastChannel. They
  // connect even when signaling and WebRTC are broken, so they are counted
  // apart from real peers.
  sameBrowserPeers: number;
  // The project state has been received (guest) or published (host).
  synced: boolean;
  // A guest found no host within the grace period.
  hostTimedOut: boolean;
  // A guest's host was in the room, then gone for longer than the grace
  // period: its page closed, crashed or lost its network without Stop Share.
  hostLeft: boolean;
  lastError: string | null;
};

type WaitingTone = "pending" | "waiting";
export type CollaborationTone = "idle" | WaitingTone | "live" | "error";

export const EMPTY_COLLABORATION_DIAGNOSTICS: CollaborationDiagnostics = {
  signaling: [],
  signalingTimedOut: false,
  peersFound: 0,
  peersConnected: 0,
  peersStalled: 0,
  sameBrowserPeers: 0,
  synced: false,
  hostTimedOut: false,
  hostLeft: false,
  lastError: null,
};

export const PEER_UNREACHABLE_MESSAGE =
  "Can't reach peers, check network (TURN may be required)";

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

/** The short label and tone shown in the header status pill. */
export function summarizeCollaboration(
  role: CollaborationRole,
  diagnostics: CollaborationDiagnostics,
): { label: string; tone: CollaborationTone } {
  // The room was never joined, since it would have been unencrypted.
  if (diagnostics.lastError === MISSING_SHARE_SECRET_MESSAGE) {
    return { label: "Invite is missing its secret", tone: "error" };
  }

  // Ahead of the peer count, since other guests can still be connected.
  if (role === "guest" && diagnostics.hostLeft) {
    return { label: "Host left the share", tone: "error" };
  }

  const connectedPeers =
    diagnostics.peersConnected + diagnostics.sameBrowserPeers;

  if (connectedPeers > 0) {
    if (role === "guest" && !diagnostics.synced) {
      return { label: "Connected, syncing project...", tone: "pending" };
    }
    return {
      label: `${plural(connectedPeers, "peer", "peers")} connected`,
      tone: "live",
    };
  }

  if (diagnostics.peersFound > 0) {
    return diagnostics.peersStalled >= diagnostics.peersFound
      ? { label: PEER_UNREACHABLE_MESSAGE, tone: "error" }
      : { label: "Connecting to peer...", tone: "pending" };
  }

  if (!diagnostics.signaling.some((entry) => entry.connected)) {
    if (diagnostics.signalingTimedOut) {
      return { label: "Can't reach the signaling server", tone: "error" };
    }
    return {
      label: role === "host" ? "Opening share..." : "Connecting to share...",
      tone: "pending",
    };
  }

  if (role === "host") {
    return { label: "Sharing, waiting for peer", tone: "waiting" };
  }

  if (diagnostics.hostTimedOut) {
    return {
      label: "Host not found, check the invite and that the host is sharing",
      tone: "error",
    };
  }
  return { label: "Waiting for host...", tone: "waiting" };
}

export type DiagnosticsRow = {
  label: string;
  value: string;
  tone?: "ok" | "error";
};

function signalingRow(
  entry: SignalingStatus,
  timedOut: boolean,
): DiagnosticsRow {
  if (entry.connected) {
    return { label: `Signaling ${entry.url}`, value: "Connected", tone: "ok" };
  }
  return {
    label: `Signaling ${entry.url}`,
    value: timedOut ? "Unreachable" : "Connecting...",
    tone: timedOut ? "error" : undefined,
  };
}

function peersConnectedTone(diagnostics: CollaborationDiagnostics) {
  if (diagnostics.peersConnected > 0) {
    return "ok";
  }
  return diagnostics.peersStalled > 0 ? "error" : undefined;
}

// The Project state row's value, by role and whether the state has synced.
const PROJECT_STATE_VALUES: Record<
  CollaborationRole,
  { synced: string; pending: string }
> = {
  host: { synced: "Published", pending: "Publishing..." },
  guest: { synced: "Received from host", pending: "Waiting for host" },
};

/** The rows of the connection diagnostics dialog. */
export function buildDiagnosticsRows(
  role: CollaborationRole,
  diagnostics: CollaborationDiagnostics,
  iceServers: RTCIceServer[],
): DiagnosticsRow[] {
  const rows = diagnostics.signaling.map((entry) =>
    signalingRow(entry, diagnostics.signalingTimedOut),
  );

  rows.push(
    { label: "Peers found", value: String(diagnostics.peersFound) },
    {
      label: "Peers connected (WebRTC)",
      value: String(diagnostics.peersConnected),
      tone: peersConnectedTone(diagnostics),
    },
  );

  if (diagnostics.sameBrowserPeers > 0) {
    rows.push({
      label: "Same-browser tabs",
      value: `${diagnostics.sameBrowserPeers} (synced without WebRTC)`,
    });
  }

  rows.push(
    {
      label: "Project state",
      value:
        PROJECT_STATE_VALUES[role][diagnostics.synced ? "synced" : "pending"],
      tone: diagnostics.synced ? "ok" : undefined,
    },
    {
      label: "Relay (TURN)",
      value: hasTurnServer(iceServers)
        ? "Configured"
        : "Not configured, STUN only",
    },
    {
      label: "Last error",
      value: diagnostics.lastError ?? "None",
      tone: diagnostics.lastError ? "error" : undefined,
    },
  );

  return rows;
}
