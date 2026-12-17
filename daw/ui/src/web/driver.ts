// The web driver: runs the editor in a plain browser, with no plugin, DAW or
// Rust harness. It answers the zvid:// protocol (see
// daw/crates/zvid-daw-ui/src/protocol.rs) in the page itself, as the
// `fetch` behind the editor's `Client`, from a TypeScript `MockBackend`.

import { Client } from "../ipc/client.ts";
import type { ZvidConfig } from "../ipc/types.ts";
import { type DesktopAction, invokeCommand } from "./driver-commands.ts";
import {
  errorResponse,
  frameResponse,
  json,
  plain,
} from "./driver-responses.ts";
import {
  BackendError,
  MockBackend,
  type PreviewFrame,
} from "./mock-backend.ts";

export { DEMO_CLIP, demoTakes } from "./demo-takes.ts";
export type { DesktopAction } from "./driver-commands.ts";

/** How long a long-poll waits before answering with nothing new. */
const POLL_TIMEOUT_MS = 20_000;
/** Preview frame interval of the simulation, as in the harness. */
const FRAME_MS = 66;

export type WebDriverOptions = {
  backend?: MockBackend;
  platform?: string;
  version?: string;
  pollTimeoutMs?: number;
};

export class WebDriver {
  readonly backend: MockBackend;
  readonly config: ZvidConfig;
  readonly desktop: DesktopAction[] = [];
  private readonly pollTimeoutMs: number;

  constructor(options: WebDriverOptions = {}) {
    this.backend = options.backend ?? new MockBackend();
    this.pollTimeoutMs = options.pollTimeoutMs ?? POLL_TIMEOUT_MS;
    this.config = {
      origins: {
        app: "zvid://app",
        ipc: "zvid://ipc",
        preview: "zvid://preview",
        take: "zvid://take",
        thumb: "zvid://thumb",
        frames: "zvid://frames",
      },
      version: options.version ?? "0.0.0-web",
      platform: options.platform ?? "macos",
    };
  }

  /** A `fetch` that serves zvid:// URLs from the mock backend. */
  readonly fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    const match = /^zvid:\/\/([^/?#]+)\/?([^?#]*)(?:\?([^#]*))?/.exec(url);
    if (!match) return plain(404, "unknown URL");
    const [, host, path, query = ""] = match;
    const method = (init?.method ?? "GET").toUpperCase();
    const params = new URLSearchParams(query);
    const signal = init?.signal;
    signal?.throwIfAborted();

    if (host === "ipc" && method === "GET" && path === "events") {
      const after = params.get("after");
      const batch = await this.backend.events.poll(
        after === null ? undefined : Number(after),
        this.pollTimeoutMs,
        signal,
      );
      return json(200, batch);
    }
    if (host === "ipc" && method === "POST") {
      try {
        const body = typeof init?.body === "string" ? init.body : "null";
        return json(
          200,
          this.invoke(decodeURIComponent(path), JSON.parse(body || "null")),
        );
      } catch (error) {
        if (error instanceof BackendError) return errorResponse(error.error);
        return errorResponse({
          code: "invalidRequest",
          message: `${path}: ${String(error)}`,
        });
      }
    }
    if (host === "preview" && method === "GET") {
      const frame = await this.previewFrame(path, params, signal);
      if (frame === undefined) return plain(404, "unknown URL");
      return frameResponse(frame);
    }
    return plain(404, "unknown URL");
  }) as typeof fetch;

  /**
   * The frame a zvid://preview request asks for: the latest one, or the next
   * after a sequence number. Undefined for an unknown path.
   */
  private async previewFrame(
    path: string,
    params: URLSearchParams,
    signal: AbortSignal | null | undefined,
  ): Promise<PreviewFrame | null | undefined> {
    if (path === "") return this.backend.preview.latest();
    if (path !== "frame") return undefined;
    return this.backend.preview.poll(
      Number(params.get("after") ?? 0),
      this.pollTimeoutMs,
      signal,
    );
  }

  /** Runs an IPC command, as `Protocol::invoke` does. */
  invoke(command: string, args: unknown): unknown {
    return invokeCommand(this, command, args);
  }

  /** A client for the editor. Take posters are drawn in the page. */
  client(): Client {
    return new WebClient(this);
  }

  /** A poster for the take, or undefined when it has no file. */
  posterUrl(id: string): string | undefined {
    const take = this.backend.take(id);
    if (!take || take.missing) return undefined;
    const hue = [...take.id].reduce((sum, char) => sum + char.charCodeAt(0), 0);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90">` +
      `<rect width="160" height="90" fill="hsl(${(hue * 47) % 360} 45% 35%)"/>` +
      `<circle cx="80" cy="45" r="18" fill="#eef2ff" opacity=".6"/></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }

  /**
   * Publishes preview frames and, like the harness, plays the transport for
   * 4 s and stops it for 2 s while armed (`autoTransport`), and cycles the
   * Live companion every 4 s through disconnected, Record off and Record on
   * (`live`). Returns a function that stops the simulation.
   */
  simulate({
    autoTransport = true,
    live = false,
  }: {
    autoTransport?: boolean;
    live?: boolean;
  } = {}): () => void {
    const backend = this.backend;
    const started = Date.now();
    let armedSince: number | null = null;
    const tick = () => {
      backend.publishFrame();
      if (live) {
        const phase = Math.floor((Date.now() - started) / 4000) % 3;
        backend.setLive(phase === 0 ? null : { recordArmed: phase === 2 });
      }
      if (autoTransport) {
        armedSince = backend.isArmed() ? (armedSince ?? Date.now()) : null;
        if (armedSince !== null) {
          const phase = ((Date.now() - armedSince) / 1000) % 6;
          backend.setPlaying(phase >= 1 && phase < 5);
        }
      }
    };
    tick();
    const timer = setInterval(tick, FRAME_MS);
    return () => clearInterval(timer);
  }
}

class WebClient extends Client {
  private readonly driver: WebDriver;

  constructor(driver: WebDriver) {
    super(driver.config, driver.fetch);
    this.driver = driver;
  }

  override thumbUrl(id: string): string {
    return this.driver.posterUrl(id) ?? super.thumbUrl(id);
  }
}
