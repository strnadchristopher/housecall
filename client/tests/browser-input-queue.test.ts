import { expect, it, vi } from 'vitest';
import { BrowserInputQueue } from '../src/adapters/legacy/browserInputQueue';
import type { BrowserInput } from '../src/core/chords';
const deferred = () => { let resolve!: () => void, reject!: (reason: unknown) => void; const promise = new Promise<void>((ok, no) => { resolve = ok; reject = no; }); return { promise, resolve, reject }; };
const turn = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
it('serializes guest events, coalescing moves without crossing a click', async () => {
  const wait = deferred(), sent: BrowserInput[] = [];
  const send = vi.fn(async (event: BrowserInput) => { sent.push(event); if (sent.length === 1) await wait.promise; });
  const failed = vi.fn(async () => {}), queue = new BrowserInputQueue(send, failed);
  queue.push({ type: 'key', key: 'a' });
  queue.push({ type: 'pointer', x: 1, y: 1 }); queue.push({ type: 'pointer', x: 2, y: 2 });
  queue.push({ type: 'click', button: 'left' }); queue.push({ type: 'pointer', x: 3, y: 3 });
  expect(sent).toEqual([{ type: 'key', key: 'a' }]);
  wait.resolve(); await turn();
  expect(sent).toEqual([{ type: 'key', key: 'a' }, { type: 'pointer', x: 2, y: 2 }, { type: 'click', button: 'left' }, { type: 'pointer', x: 3, y: 3 }]);
  expect(failed).not.toHaveBeenCalled();
});
it('drops stale queued events and does not retry a failed input', async () => {
  const wait = deferred(), send = vi.fn(() => wait.promise), failed = vi.fn(async () => {});
  const queue = new BrowserInputQueue(send, failed);
  queue.push({ type: 'key', key: 'a' }); queue.push({ type: 'click', button: 'left' });
  wait.reject({ status: 409 }); await turn();
  expect(send).toHaveBeenCalledTimes(1); expect(failed).toHaveBeenCalledExactlyOnceWith({ status: 409 });
});
it('revocation clears queued input and suppresses late errors from the old channel', async () => {
  const wait = deferred(), failed = vi.fn(async () => {}), send = vi.fn(() => wait.promise);
  const queue = new BrowserInputQueue(send, failed);
  queue.push({ type: 'key', key: 'a' }); queue.push({ type: 'click', button: 'right' });
  queue.clear(); wait.reject(new Error('old channel')); await turn();
  expect(send).toHaveBeenCalledTimes(1); expect(failed).not.toHaveBeenCalled();
});
