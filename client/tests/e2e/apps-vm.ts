import { expect, type Browser, type TestInfo } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { vmBridge, vmEvents } from '../vm-fixture.mjs';

export type VmPublisherStop = (() => Promise<void>) & { quiesce(): Promise<void> };

async function deadline<T>(work: () => Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('VM publisher cleanup deadline')), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}

/** A synthetic guest source uses the production private publisher protocol and actual RTP.
 * It replaces guest capture only; peer authorization, SFU and client decoding are real. */
export async function publishVm(browser: Browser, directory: string, info: TestInfo, onFailure: (error: Error) => void, registerStop: (stop: VmPublisherStop) => void) {
  const context = await browser.newContext();
  const generation = randomUUID();
  const started = performance.now();
  const proof: { event: string; milliseconds: number; sent?: number; completed?: number; active?: boolean; state?: string; category?: string }[] = [];
  const record = (entry: Omit<typeof proof[number], 'milliseconds'>) => {
    if (proof.length >= 96 && entry.event !== 'heartbeat') proof.pop();
    if (proof.length < 96) proof.push({ ...entry, milliseconds: Math.round(performance.now() - started) });
  };
  let peer: number | null = null;
  let stopped = false;
  let pulse: Promise<void> = Promise.resolve();
  let joinPending: Promise<any> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failure: Error | undefined;
  let state = 'new';
  const heartbeat = async () => {
    const sent = Math.round(performance.now() - started);
    try {
      const result = await vmBridge(directory, 'heartbeat', { generation, peer_id: peer });
      record({ event: 'heartbeat', sent, completed: Math.round(performance.now() - started), active: result.active === true, state });
      if (result.active !== true) throw Error('VM publisher heartbeat rejected: active is not true');
    } catch (error) {
      failure = error instanceof Error ? error : Error('VM publisher heartbeat failed');
      record({ event: 'heartbeat-error', state, category: 'heartbeat-rejected-or-transport' });
      onFailure(failure);
      return;
    }
    if (!stopped) timer = setTimeout(() => { pulse = heartbeat(); }, Math.max(0, 500 - (performance.now() - started - sent)));
  };
  const quiesce = async () => {
    stopped = true;
    clearTimeout(timer);
    // Drain admitted join/renewal before owned DELETE. Leave/peer close still happen afterward.
    if (joinPending) await joinPending.catch(() => undefined); // The join caller reports its original error.
    await pulse;
  };
  let stopping: Promise<void> | undefined;
  const finish = async () => {
    await quiesce();
    const errors: unknown[] = [];
    for (const action of [
      async () => { await vmBridge(directory, 'leave', { generation, peer_id: peer }); },
      async () => { for (const page of context.pages()) await deadline(() => page.evaluate(() => (window as any).vmFixture?.close()), 3000); },
      async () => { await deadline(() => context.close(), 3000); },
    ]) { try { await action(); } catch (error) { errors.push(error); } }
    record({ event: 'stopped', state });
    await info.attach('vm-publisher-lifecycle', { body: JSON.stringify(proof), contentType: 'application/json' });
    if (failure) errors.unshift(failure);
    if (errors.length) throw new AggregateError(errors, 'VM publisher stop failed');
  };
  const stop: VmPublisherStop = Object.assign(() => stopping ??= finish(), { quiesce });
  registerStop(stop);
  try {
  const page = await context.newPage();
  await page.goto('/');
  await page.exposeFunction('vmFixtureJoin', async (body: unknown) => {
    joinPending = vmBridge(directory, 'join', body);
    const result = await joinPending;
    peer = result.peer_id;
    record({ event: 'join', state });
    if (stopped) throw Error('VM publisher join cancelled by teardown');
    pulse = heartbeat(); // Identity is available now; do not wait for connected.
    await pulse;
    if (failure) throw failure;
    return result;
  });
  await page.exposeFunction('vmFixtureState', (value: string) => { state = value; record({ event: 'connection', state }); });
  await page.exposeFunction('vmFixtureFailure', () => {
    failure = Error('VM publisher browser callback failed');
    record({ event: 'browser-error', state, category: 'publisher-callback' });
    onFailure(failure);
  });
  await page.exposeFunction('vmFixtureInput', async () => {
    const events = await vmEvents(directory);
    return { count: events.length, key: events.filter(event => event.type === 'key' && event.data.down).at(-1)?.data.key?.data ?? '' };
  });
  await page.evaluate(async generation => {
    const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360;
    document.body.replaceChildren(canvas);
    const paint = canvas.getContext('2d')!;
    let frame = 0;
    let guest = { count: 0, key: '' };
    const draw = () => {
      paint.fillStyle = frame++ % 2 ? '#172b26' : '#213b33'; paint.fillRect(0, 0, 640, 360);
      paint.fillStyle = '#ffffff'; paint.font = '28px sans-serif'; paint.fillText(`Synthetic shared VM ${frame}`, 40, 170);
      paint.font = '22px sans-serif'; paint.fillText(`Guest input: ${guest.key || 'waiting'} (${guest.count} events)`, 40, 215);
    };
    draw();
    const timer = setInterval(draw, 100);
    const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
    let inputBusy = false;
    const input = setInterval(() => {
      if (inputBusy) return;
      inputBusy = true;
      void (window as any).vmFixtureInput().then((value: typeof guest) => { guest = value; }, () => {
        clearInterval(input);
        return (window as any).vmFixtureFailure();
      }).catch(() => { pc.close(); }).finally(() => { inputBusy = false; });
    }, 100);
    const stream = canvas.captureStream(10);
    const audio = new AudioContext(); await audio.resume();
    const tone = audio.createOscillator(), gain = audio.createGain(), output = audio.createMediaStreamDestination();
    gain.gain.value = 0.01; tone.connect(gain).connect(output); tone.start();
    stream.addTrack(output.stream.getAudioTracks()[0]);
    pc.onconnectionstatechange = () => { void (window as any).vmFixtureState(pc.connectionState).catch(() => {}); };
    // Match the existing publisher's video/audio m-line order.
    for (const track of stream.getTracks()) pc.addTransceiver(track, { direction: 'sendonly', streams: [stream] });
    const channel = pc.createDataChannel('housecall-signaling');
    const gathered = () => pc.iceGatheringState === 'complete' ? Promise.resolve() : new Promise<void>(resolve => {
      const on = () => { if (pc.iceGatheringState === 'complete') { pc.removeEventListener('icegatheringstatechange', on); resolve(); } };
      pc.addEventListener('icegatheringstatechange', on);
    });
    let serial = Promise.resolve();
    channel.onmessage = event => {
      serial = serial.then(async () => {
        const description = JSON.parse(String(event.data));
        await pc.setRemoteDescription(description);
        if (description.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer()); await gathered();
          channel.send(JSON.stringify(pc.localDescription));
        }
      }).catch(() => { pc.close(); return (window as any).vmFixtureFailure().catch(() => {}); });
    };
    Object.assign(window, { vmFixture: { pc, close: async () => { clearInterval(timer); clearInterval(input); pc.onconnectionstatechange = null; pc.close(); stream.getTracks().forEach(track => track.stop()); await audio.close(); } } });
    await pc.setLocalDescription(await pc.createOffer()); await gathered();
    const result = await (window as any).vmFixtureJoin({ generation, offer: pc.localDescription!.toJSON() });
    await pc.setRemoteDescription(result.answer);
    return result.peer_id as number;
  }, generation);
  await expect.poll(() => page.evaluate(() => (window as any).vmFixture.pc.connectionState)).toBe('connected');
  if (failure) throw failure;
  return stop;
  } catch (error) {
    try { await stop(); } catch (cleanupError) {
      await info.attach('vm-publisher-start-cleanup-error', { body: String(cleanupError), contentType: 'text/plain' });
    }
    throw error;
  }
}
