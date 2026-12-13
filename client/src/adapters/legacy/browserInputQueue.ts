import type { BrowserInput } from '../../core/chords';

/** One guest input request at a time. Adjacent pointer moves coalesce; clicks/keys retain order.
 * Revocation or a stale revision drops queued input. Input is never replayed after refresh. */
export class BrowserInputQueue {
  private queue: BrowserInput[] = [];
  private busy = false;
  private generation = 0;
  constructor(private send: (event: BrowserInput) => Promise<void>, private failed: (reason: unknown) => Promise<void>) {}
  clear() { this.generation++; this.queue = []; }
  push(event: BrowserInput) {
    const last = this.queue.at(-1);
    if (event.type === 'pointer' && last?.type === 'pointer') this.queue[this.queue.length - 1] = event;
    else if (this.queue.length < 32) this.queue.push(event);
    void this.pump();
  }
  private async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let event = this.queue.shift(); event; event = this.queue.shift()) {
        const generation = this.generation;
        try { await this.send(event); }
        catch (reason) {
          if (generation !== this.generation) continue;
          this.clear();
          await this.failed(reason);
        }
      }
    } finally { this.busy = false; }
  }
}
