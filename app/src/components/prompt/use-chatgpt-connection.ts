// The prompt box's connection to ChatGPT (PromptPalette.tsx): checking it
// when the box opens, signing in and out, and the notice a failure leaves.

import { useEffect, useRef, useState } from "react";
import {
  type ChatGptClient,
  type ChatGptStatus,
  toChatGptError,
} from "../../prompt/chatgpt-client";

// The connection to ChatGPT: loading, signed in or out, or mid-sign-in.
export type Connection =
  | { kind: "loading" }
  | { kind: "ready"; status: ChatGptStatus }
  | { kind: "signing-in"; status: ChatGptStatus };

// Checks the sign-in each time the box opens.
function useStatusOnOpen(
  client: ChatGptClient,
  open: boolean,
  setConnection: (connection: Connection) => void,
) {
  useEffect(() => {
    if (!open) return;
    let current = true;
    client
      .status()
      .then((status) => current && setConnection({ kind: "ready", status }))
      .catch(
        () =>
          current &&
          setConnection({
            kind: "ready",
            status: { available: true, signedIn: false, planUsage: false },
          }),
      );
    return () => {
      current = false;
    };
  }, [client, open, setConnection]);
}

export function useChatGptConnection(
  client: ChatGptClient,
  open: boolean,
  onSignedIn: () => void,
) {
  const [connection, setConnection] = useState<Connection>({ kind: "loading" });
  const [notice, setNotice] = useState<string | null>(null);
  const signingInRef = useRef(false);
  signingInRef.current = connection.kind === "signing-in";

  useStatusOnOpen(client, open, setConnection);

  // Closing stops a sign-in in progress.
  useEffect(() => {
    if (!open && signingInRef.current) void client.cancelSignIn();
  }, [client, open]);

  const status = connection.kind === "loading" ? null : connection.status;

  async function signIn() {
    if (!status) return;
    setNotice(null);
    setConnection({ kind: "signing-in", status });
    try {
      const next = await client.signIn();
      setConnection({ kind: "ready", status: next });
      onSignedIn();
    } catch (error) {
      const failure = toChatGptError(error);
      setConnection((state) =>
        state.kind === "signing-in" ? { kind: "ready", status } : state,
      );
      if (failure.code !== "canceled") setNotice(failure.message);
    }
  }

  async function cancelSignIn() {
    await client.cancelSignIn();
  }

  async function signOut() {
    try {
      const next = await client.signOut();
      setConnection({ kind: "ready", status: next });
      setNotice(next.notice ?? null);
    } catch (error) {
      setNotice(toChatGptError(error).message);
    }
  }

  // Checks the sign-in again, such as after a prompt found it gone.
  function refresh() {
    client
      .status()
      .then((next) => setConnection({ kind: "ready", status: next }))
      .catch(() => {});
  }

  return {
    connection,
    status,
    notice,
    setNotice,
    signIn,
    cancelSignIn,
    signOut,
    refresh,
  };
}
