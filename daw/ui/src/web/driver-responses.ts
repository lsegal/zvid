// The HTTP responses the web driver answers zvid:// requests with.

import type { UiError } from "../ipc/types.ts";
import type { PreviewFrame } from "./mock-backend.ts";

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function plain(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain" },
  });
}

/** The statuses `Protocol` answers failed commands with; 409 otherwise. */
const ERROR_STATUS: Partial<Record<UiError["code"], number>> = {
  invalidRequest: 400,
  notFound: 404,
  internal: 500,
};

/** The status `Protocol` answers a failed command with. */
export function errorResponse(error: UiError): Response {
  return json(ERROR_STATUS[error.code] ?? 409, error);
}

/** A preview frame, or 204 when there is none to show. */
export function frameResponse(frame: PreviewFrame | null): Response {
  if (!frame) return new Response(null, { status: 204 });
  return new Response(frame.frame, {
    headers: {
      "Content-Type": frame.frame.type,
      "Cache-Control": "no-store",
      "X-Frame-Seq": String(frame.seq),
    },
  });
}
