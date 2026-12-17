// The event and preview channels of the browser-side mock backend, ported
// from daw/crates/zvid-daw-ui/src/channels.rs.

import type { EventBatch, UiEvent } from "../ipc/types.ts";

/** Events kept for pollers that fall behind, as in channels.rs. */
export const EVENT_BACKLOG = 256;

/** Wakes async waiters, like the Condvars behind the Rust long-polls. */
class Changed {
  private readonly waiters = new Set<() => void>();

  notify(): void {
    for (const wake of [...this.waiters]) wake();
  }

  /** Resolves on the next notify or after `ms`; rejects when `signal` aborts. */
  wait(ms: number, signal?: AbortSignal | null): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        signal?.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        done();
        reject(signal?.reason);
      };
      const timer = setTimeout(done, ms);
      this.waiters.add(done);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }
}

/** A bounded, sequence-numbered log of events. */
export class EventLog {
  private readonly events: Array<{ seq: number; event: UiEvent }> = [];
  private readonly changed = new Changed();
  /** Sequence number of the most recent event; 0 before the first. */
  private head = 0;

  emit(event: UiEvent): void {
    this.head += 1;
    this.events.push({ seq: this.head, event: structuredClone(event) });
    while (this.events.length > EVENT_BACKLOG) this.events.shift();
    this.changed.notify();
  }

  /**
   * Events after `after`, waiting up to `timeoutMs` for one to arrive. With
   * no cursor it answers at once with the current head.
   */
  async poll(
    after: number | undefined,
    timeoutMs: number,
    signal?: AbortSignal | null,
  ): Promise<EventBatch> {
    if (after === undefined) {
      return { cursor: this.head, resync: false, events: [] };
    }
    const deadline = Date.now() + timeoutMs;
    while (this.head === after && Date.now() < deadline) {
      await this.changed.wait(deadline - Date.now(), signal);
    }
    // A cursor from the future (the backend restarted) or one older than
    // the backlog can't be served incrementally.
    const oldest = this.events[0]?.seq ?? this.head + 1;
    const resync =
      after > this.head || (this.head > after && after + 1 < oldest);
    return {
      cursor: this.head,
      resync,
      events: resync
        ? []
        : this.events
            .filter(({ seq }) => seq > after)
            .map(({ event }) => event),
    };
  }
}

export type PreviewFrame = { seq: number; frame: Blob };

/** The latest preview frame; pollers only ever see the newest one. */
export class PreviewSlot {
  private seq = 0;
  private frame: Blob | null = null;
  private readonly changed = new Changed();

  publish(frame: Blob): void {
    this.set(frame);
  }

  /** Drops the current frame, e.g. when the camera goes away. */
  clear(): void {
    this.set(null);
  }

  private set(frame: Blob | null): void {
    this.seq += 1;
    this.frame = frame;
    this.changed.notify();
  }

  latest(): PreviewFrame | null {
    return this.frame ? { seq: this.seq, frame: this.frame } : null;
  }

  /**
   * The first frame newer than `after`, waiting up to `timeoutMs`. `null` on
   * timeout or when the newest state is "no frame".
   */
  async poll(
    after: number,
    timeoutMs: number,
    signal?: AbortSignal | null,
  ): Promise<PreviewFrame | null> {
    const deadline = Date.now() + timeoutMs;
    while (this.seq === after || (this.seq > after && !this.frame)) {
      if (Date.now() >= deadline) return null;
      await this.changed.wait(deadline - Date.now(), signal);
    }
    return this.latest();
  }
}
