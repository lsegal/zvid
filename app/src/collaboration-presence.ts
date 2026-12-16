import type { WebrtcProvider } from "y-webrtc";
import type {
  BaseControllerContext,
  CollaborationAwarenessState,
  CollaborationCursor,
  CollaboratorPresence,
} from "./collaboration-types";

function isFiniteCursor(
  cursor: Partial<CollaborationCursor>,
): cursor is CollaborationCursor {
  return (
    typeof cursor.x === "number" &&
    typeof cursor.y === "number" &&
    Number.isFinite(cursor.x) &&
    Number.isFinite(cursor.y)
  );
}

function normalizeCursor(
  cursor: Partial<CollaborationCursor> | null | undefined,
) {
  if (!cursor || typeof cursor !== "object" || !isFiniteCursor(cursor)) {
    return undefined;
  }
  return {
    x: Math.min(1, Math.max(0, cursor.x)),
    y: Math.min(1, Math.max(0, cursor.y)),
  };
}

function textOr(value: unknown, fallback: string) {
  return typeof value === "string" && value.trim() ? value : fallback;
}

export function mapCollaborators(
  provider: WebrtcProvider,
): CollaboratorPresence[] {
  return Array.from(provider.awareness.getStates().entries())
    .map(([clientId, state]) => {
      const awarenessState = state as CollaborationAwarenessState;
      const user = awarenessState.user;
      return {
        clientId,
        name: textOr(user?.name, `Guest ${clientId}`),
        color: textOr(user?.color, "#7ca1ff"),
        cursor: normalizeCursor(awarenessState.cursor),
        isLocal: clientId === provider.doc.clientID,
      };
    })
    .sort(
      (left, right) =>
        Number(right.isLocal) - Number(left.isLocal) ||
        left.name.localeCompare(right.name),
    );
}

// Whether any other client's awareness state matches `test`.
export function someRemoteState(
  ctx: BaseControllerContext,
  test: (state: CollaborationAwarenessState) => boolean,
) {
  for (const [clientId, state] of ctx.provider.awareness.getStates()) {
    if (
      clientId !== ctx.doc.clientID &&
      test(state as CollaborationAwarenessState)
    ) {
      return true;
    }
  }
  return false;
}
