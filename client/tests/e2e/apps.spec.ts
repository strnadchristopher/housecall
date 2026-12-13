import { test as base, expect, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page, type TestInfo, type Request, type Response, type Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { signIn, password, setupToken, openMenu } from './helpers';
import { publicIdentityKey, b64u } from '../../src/crypto/identity';
import type { Auth } from '../../src/data/types';
import { vmEvents } from '../vm-fixture.mjs';
import { publishVm, type VmPublisherStop } from './apps-vm';

// RESET-ORDER diagnostic only. Never serialize URLs, identity, headers or errors.
type SteveResetTrace = {
  rows: object[];
  record(audio: HTMLMediaElement, phase: string): void;
  restore(): void;
};
declare global { interface Window { steveResetTrace?: SteveResetTrace } }
async function traceSteveReset(host: Page, channel: string, info: TestInfo) {
  const network: object[] = [];
  const endpoint = (url: string) => {
    const path = new URL(url).pathname, base = `/api/channels/${channel}`;
    if (path === `${base}/dj/playback`) return 'playback';
    if (path === `${base}/activity`) return 'activity';
    if (path.startsWith(`${base}/dj/audio/`)) return path.endsWith('/seek') ? 'seek' : 'audio';
    return undefined;
  };
  const request = (request: Request) => {
    const kind = endpoint(request.url());
    if (!kind || request.method() !== 'GET') return;
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers().range ?? '');
    network.push({ timestamp: Date.now(), phase: 'request', endpoint: kind,
      ...(range ? { range: [Number(range[1]), Number(range[2])] } : {}) });
  };
  const response = (response: Response) => {
    const kind = endpoint(response.url());
    if (kind && response.request().method() === 'GET') network.push({ timestamp: Date.now(), phase: 'response', endpoint: kind, status: response.status() });
  };
  host.on('request', request); host.on('response', response);
  await host.evaluate(channel => {
    const rows: object[] = [], generations = new WeakMap<HTMLMediaElement, number>();
    let generation = 0;
    const record = (audio: HTMLMediaElement, phase: string) => {
      if (audio.dataset.testid !== 'dj-media') return;
      rows.push({ timestamp: performance.timeOrigin + performance.now(), phase,
        generation: generations.get(audio) ?? 0, srcPresent: Number(audio.hasAttribute('src')),
        duration: Number.isFinite(audio.duration) ? audio.duration : null,
        currentTime: audio.currentTime, readyState: audio.readyState,
        seeking: Number(audio.seeking), paused: Number(audio.paused),
        buffered: Array.from({ length: audio.buffered.length }, (_, i) => [audio.buffered.start(i), audio.buffered.end(i)]) });
    };
    const proto = HTMLMediaElement.prototype;
    const src = Object.getOwnPropertyDescriptor(proto, 'src')!;
    const currentTime = Object.getOwnPropertyDescriptor(proto, 'currentTime')!;
    const remove = Element.prototype.removeAttribute, load = proto.load, pause = proto.pause;
    Object.defineProperty(proto, 'src', { ...src, set(value: string) {
      if (this.dataset.testid === 'dj-media') generations.set(this, ++generation);
      src.set!.call(this, value); record(this, 'src-set');
    } });
    Object.defineProperty(proto, 'currentTime', { ...currentTime, set(value: number) {
      record(this, 'time-set-before'); currentTime.set!.call(this, value); record(this, 'time-set-after');
    } });
    Element.prototype.removeAttribute = function (name: string) {
      if (this instanceof HTMLMediaElement && name === 'src') record(this, 'remove-src-before');
      remove.call(this, name);
      if (this instanceof HTMLMediaElement && name === 'src') record(this, 'remove-src-after');
    };
    proto.load = function () { record(this, 'load-before'); load.call(this); record(this, 'load-after'); };
    proto.pause = function () { record(this, 'pause-before'); pause.call(this); };
    // Observe the original fetch promise without replacing it or its response/body.
    // This browser-clock status precedes the product's await continuation, avoiding
    // ambiguity from Playwright response-event delivery across processes.
    const fetch = window.fetch;
    window.fetch = function (input, init) {
      const pending = fetch.call(this, input, init);
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      if (path.startsWith(`/api/channels/${channel}/dj/audio/`)) {
        const audio = document.querySelector<HTMLAudioElement>('[data-testid="dj-media"]');
        const generation = audio ? generations.get(audio) ?? 0 : 0;
        const endpoint = path.endsWith('/seek') ? 'seek' : 'audio';
        rows.push({ timestamp: performance.timeOrigin + performance.now(), phase: 'fetch-start', endpoint, generation });
        void pending.then(response => {
          rows.push({ timestamp: performance.timeOrigin + performance.now(), phase: 'fetch-response', endpoint, generation, status: response.status });
        }, () => {
          rows.push({ timestamp: performance.timeOrigin + performance.now(), phase: 'fetch-rejected', endpoint, generation });
        });
      }
      return pending;
    };
    const observer = new MutationObserver(records => {
      for (const mutation of records) for (const node of mutation.removedNodes) {
        if (!(node instanceof Element)) continue;
        if (node instanceof HTMLMediaElement) record(node, 'element-detached');
        for (const audio of node.querySelectorAll<HTMLMediaElement>('[data-testid="dj-media"]')) record(audio, 'element-detached');
      }
    });
    observer.observe(document, { childList: true, subtree: true });
    const events = ['loadedmetadata', 'emptied', 'seeking', 'playing', 'error'];
    const event = (event: Event) => { if (event.target instanceof HTMLMediaElement) record(event.target, event.type); };
    for (const name of events) document.addEventListener(name, event, true);
    window.steveResetTrace = { rows, record, restore() {
      Object.defineProperty(proto, 'src', src); Element.prototype.removeAttribute = remove;
      Object.defineProperty(proto, 'currentTime', currentTime);
      proto.load = load; proto.pause = pause; window.fetch = fetch; observer.disconnect();
      for (const name of events) document.removeEventListener(name, event, true);
      delete window.steveResetTrace;
    } };
  }, channel);
  return {
    mark(phase: string) { network.push({ timestamp: Date.now(), phase }); },
    async finish() {
      host.off('request', request); host.off('response', response);
      let media: object[] = [];
      try { media = await host.evaluate(() => {
        const trace = window.steveResetTrace;
        const audio = document.querySelector<HTMLAudioElement>('[data-testid="dj-media"]');
        if (audio) trace?.record(audio, 'finally');
        const rows = trace?.rows ?? []; trace?.restore(); return rows;
      }); } catch { network.push({ timestamp: Date.now(), phase: 'capture-unavailable' }); }
      await info.attach('steve-reset-order', { body: JSON.stringify({ network, media }), contentType: 'application/json' });
    },
  };
}

// Dependencies outlive this fixture's teardown, including after a body timeout.
// Default discovery remains the original seven cases; cleanup probes are opt-in below.
type AppLifecycle = {
  open(scheme: 'light' | 'dark'): ReturnType<typeof peers>;
  channel?: string;
  stop?: VmPublisherStop;
  publish(directory: string): Promise<void>;
  guard(work: () => Promise<void>): Promise<void>;
};
const test = base.extend<{ app: AppLifecycle }>({
  app: [async ({ browser, request }, use, info) => {
    let owned: Awaited<ReturnType<typeof peers>> | undefined;
    let rejectPublisher!: (error: Error) => void;
    const rejected = new Promise<never>((_, reject) => { rejectPublisher = reject; });
    // The guard consumes this error during the body; teardown also reports it via stop.
    void rejected.catch(() => {});
    const app: AppLifecycle = {
      async open(scheme) {
        if (owned) throw Error('App lifecycle already owns peers');
        owned = await peers(browser, request, scheme, value => { owned = value; });
        return owned;
      },
      async publish(directory) {
        app.stop = await publishVm(browser, directory, info, rejectPublisher, stop => { app.stop = stop; });
      },
      async guard(work) { await Promise.race([work(), rejected]); },
    };
    try { await use(app); }
    finally {
      if (owned) await teardownApp(request, app.channel, owned.auth[0], owned.contexts, info,
        info.status !== 'passed', app.stop);
      else if (app.stop) await app.stop();
    }
  }, { timeout: 60000 }],
});

const run = process.env.HOUSECALL_APPS_RUN!;
const headers = (auth: Auth) => ({ Authorization: `Bearer ${auth.token}`, 'X-Device-Key': auth.device_key });
let owner: Auth;
async function json(request: APIRequestContext, path: string, data: unknown, auth?: Auth, method = 'POST') {
  const response = await request.fetch(path, { method, data, headers: auth ? headers(auth) : undefined });
  expect(response.ok(), `${method} ${path}: HTTP ${response.status()}`).toBe(true);
  return response.json();
}

test.beforeAll(async ({ request }) => {
  const username = `apps_${run}`;
  const response = await request.post('/api/setup', { data: { setup_token: setupToken, username, password, device_name: 'apps owner fixture' } });
  expect([200, 201, 409]).toContain(response.status());
  owner = response.status() === 409 ? await json(request, '/api/login', { username, password, device_name: 'apps owner fixture' }) : await response.json();
});

async function member(request: APIRequestContext, label: string) {
  const username = `app_${label}_${randomUUID().slice(0, 8)}`;
  const invite = await json(request, '/api/invites', { expires_in_seconds: 3600 }, owner);
  return await json(request, '/api/invites/accept', { token: invite.token, username, password, device_name: 'apps integration fixture' }) as Auth;
}
async function peers(browser: Browser, request: APIRequestContext, scheme: 'light' | 'dark', register?: (value: { contexts: BrowserContext[]; auth: Auth[]; pages: Page[] }) => void) {
  const contexts: BrowserContext[] = [];
  const auth = [await member(request, 'a'), await member(request, 'b')];
  const pages: Page[] = [];
  register?.({ contexts, auth, pages });
  try {
    for (const [index, account] of auth.entries()) {
      const phone = index === 1;
      const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, ...(phone ? { hasTouch: true, isMobile: true } : {}), permissions: ['camera', 'microphone'], colorScheme: scheme, reducedMotion: 'reduce' });
      context.setDefaultTimeout(5000);
      context.setDefaultNavigationTimeout(10000);
      contexts.push(context);
      const page = await context.newPage(); pages.push(page);
      await page.goto('/');
      const login = page.waitForResponse(response => new URL(response.url()).pathname === '/api/login' && response.request().method() === 'POST');
      await signIn(page, account.user.username);
      // Activity APIs authorize the device actually connected to voice, not the invite-acceptance session.
      auth[index] = await (await login).json() as Auth;
      if (phone) await page.addStyleTag({ content: ':root{--hc-safe-top:47px;--hc-safe-bottom:34px}' });
    }
    return { contexts, auth, pages };
  } catch (error) { for (const context of contexts) await context.close(); throw error; }
}
async function join(page: Page, phone: boolean) {
  await openMenu(page);
  await page.getByTestId('voice-channel').getByRole('button', { name: 'Open Lounge', exact: true }).click();
  if (phone) await page.getByRole('button', { name: 'Join voice', exact: true }).click();
  await expect(page.getByTestId('call-stage')).toHaveAttribute('data-phase', 'live');
}
async function cleanup(contexts: BrowserContext[]) {
  const results = await Promise.allSettled(contexts.map(async context => {
    try {
    for (const page of context.pages()) {
      await page.keyboard.press('Escape').catch(() => {});
      const leave = page.getByTestId('call-bar').getByRole('button', { name: 'Leave', exact: true });
      if (await leave.isVisible()) {
        const response = page.waitForResponse(response => response.request().method() === 'DELETE' && /\/voice\/\d+$/.test(new URL(response.url()).pathname), { timeout: 5000 });
        await Promise.all([leave.click(), (async () => {
          const ended = await bounded(() => response.then(value => value.finished()), 6000, 'voice leave completion');
          expect(ended, 'Voice leave response completes').toBeNull();
        })()]);
      }
    }
    } finally { await context.close(); }
  }));
  const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
  if (errors.length) throw new AggregateError(errors, 'Peer cleanup failed');
}
async function shot(pages: Page[], info: TestInfo, state: string) {
  for (const [index, page] of pages.entries()) await page.screenshot({ path: info.outputPath(`${state}-${index ? '390' : '1280'}.png`) });
}
async function reachable(control: Locator, phone = false) {
  await expect(control).toBeVisible();
  expect(await control.evaluate(element => {
    const box = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  if (phone) {
    const box = (await control.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44); expect(box.height).toBeGreaterThanOrEqual(44);
  }
}
async function sidebar(page: Page, phone: boolean, inCall: boolean) {
  const toggle = page.locator('.hc-header').getByRole('button', { name: 'Sidebar', exact: true });
  const names = phone ? (inCall ? ['Menu', 'Connection', 'Sidebar'] : ['Menu', 'Sidebar']) : ['Sidebar'];
  const actions = page.locator('.hc-header').getByRole('button');
  await expect(actions).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    const action = page.locator('.hc-header').getByRole('button', { name, exact: true });
    await expect(action).toHaveCount(1);
    await expect(actions.nth(index)).toHaveAccessibleName(name);
    await reachable(action, phone);
  }
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  const tabs = page.locator('.hc-right').getByRole('tab');
  await expect(tabs).toHaveText(inCall ? ['Chat', 'People', 'Pinned', 'Search'] : ['People', 'Pinned', 'Search']);
  for (const tab of await tabs.all()) await reachable(tab, phone);
  await page.getByRole('tab', { name: 'People', exact: true }).click();
  await page.getByRole('tab', { name: 'People', exact: true }).press('End');
  await expect(page.getByLabel('Search messages', { exact: true })).toBeFocused();
  await page.getByRole('tab', { name: 'Pinned', exact: true }).click();
  await expect(page.getByTestId('screen-pins')).toBeVisible();
  if (phone) {
    await page.keyboard.press('Escape'); await expect(toggle).toBeFocused();
  } else { await toggle.click(); await expect(toggle).toHaveAttribute('aria-expanded', 'false'); }
}
async function start(page: Page, name: string) {
  await page.getByTestId('app-picker-button').click();
  await page.getByTestId('app-picker').getByRole('button', { name: new RegExp(`^${name}`) }).click();
}
async function closeApp(page: Page, name: string) {
  await page.getByRole('button', { name: `Close ${name}`, exact: true }).click();
  await page.getByTestId('app-close').getByRole('button', { name: 'Close for everyone', exact: true }).click();
}

async function lounge(request: APIRequestContext, auth: Auth): Promise<string> {
  const { channels } = await json(request, '/api/channels', undefined, auth, 'GET');
  return channels.find((entry: { kind: string; name: string }) => entry.kind === 'voice' && entry.name === 'Lounge').id;
}
async function absentActivity(request: APIRequestContext, channel: string, auth: Auth) {
  await expect.poll(async () => (await request.get(`/api/channels/${channel}/activity`, { headers: headers(auth), timeout: 5000 })).status(), { timeout: 5000 }).toBe(404);
}
async function bounded<T>(action: () => Promise<T>, milliseconds: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([action(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error(`${label} deadline exceeded`)), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}
// The unique host account belongs to this test. Never remove an activity owned by another test/actor.
async function teardownApp(request: APIRequestContext, channel: string | undefined, auth: Auth, contexts: BrowserContext[], info: TestInfo, failed: boolean, stop?: VmPublisherStop, label = 'app') {
  const errors: unknown[] = [];
  const proof: { stage: string; completed: boolean; milliseconds: number }[] = [];
  const ownedCleanup: { initialStatus?: number; deleteStatus?: number; absentStatus?: number; voiceLiveBeforeDelete?: boolean } = {};
  for (const [stage, action] of [ ['publisher-quiesce', async () => { await stop?.quiesce(); }], ['owned-delete-and-404', async () => {
    if (!channel) return;
    const snapshot = await request.get(`/api/channels/${channel}/activity`, { headers: headers(auth), timeout: 5000 });
    ownedCleanup.initialStatus = snapshot.status();
    if (snapshot.status() !== 404) {
      expect(snapshot.ok(), `Read activity before teardown: HTTP ${snapshot.status()}`).toBe(true);
      expect((await snapshot.json()).host, 'Only this test host may own the activity being removed').toBe(auth.user.id);
      const hostPage = contexts[0]?.pages()[0];
      if (hostPage) {
        ownedCleanup.voiceLiveBeforeDelete = await hostPage.getByTestId('call-stage').getAttribute('data-phase') === 'live';
        expect(ownedCleanup.voiceLiveBeforeDelete, 'Owner voice stays live through activity deletion').toBe(true);
      }
      const removed = await request.delete(`/api/channels/${channel}/activity`, { headers: headers(auth), timeout: 5000 });
      ownedCleanup.deleteStatus = removed.status();
      expect(removed.ok(), `Remove owned activity: HTTP ${removed.status()}`).toBe(true);
    }
    await absentActivity(request, channel, auth);
    ownedCleanup.absentStatus = 404;
  }], ['publisher-stop', async () => { await stop?.(); }], ['peer-leave-and-close', async () => { await cleanup(contexts); }]
  ] as const) {
    const started = performance.now();
    let completed = false;
    try { await bounded(action, stage === 'publisher-stop' ? 20000 : 12000, stage); completed = true; }
    catch (error) { errors.push(error); }
    proof.push({ stage, completed, milliseconds: Math.round(performance.now() - started) });
  }
  await info.attach(`${label}-owned-cleanup`, { body: JSON.stringify(ownedCleanup), contentType: 'application/json' });
  await info.attach(`${label}-teardown-stages`, { body: JSON.stringify(proof), contentType: 'application/json' });
  if (errors.length) {
    await info.attach(`${label}-teardown-errors`, { body: errors.map(error => String(error)).join('\n'), contentType: 'text/plain' });
    if (!failed) throw new AggregateError(errors, 'App teardown failed');
  }
}
async function gimmeDiagnostics(request: APIRequestContext, channel: string, auth: Auth[], pages: Page[], info: TestInfo) {
  for (const [index, page] of pages.entries()) {
    const diagnostic: Record<string, unknown> = { peer: index ? 'guest/390' : 'host/1280' };
    try {
      const response = await request.get(`/api/channels/${channel}/activity`, { headers: headers(auth[index]), timeout: 3000 });
      diagnostic.status = response.status();
      if (response.ok()) {
        const snapshot = await response.json();
        const view = snapshot.view;
        diagnostic.snapshot = { kind: snapshot.kind, revision: snapshot.revision,
          view: view && { type: view.type, ...(view.id === undefined ? {} : { id: view.id }) } };
      }
      diagnostic.dom = await page.evaluate(() => ({
        heading: document.querySelector('[data-testid="gimme-heading"]')?.textContent,
        view: document.querySelector('[data-testid="screen-gimme"]')?.getAttribute('data-view'),
        errorCategory: document.querySelector('[data-testid="app-tile"] [role="alert"]') ? 'app-alert' : 'none',
      }));
    } catch { diagnostic.errorCategory = 'diagnostic-unavailable'; }
    await info.attach(`gimme-navigate-${index ? 'guest-390' : 'host-1280'}`, { body: JSON.stringify(diagnostic), contentType: 'application/json' });
  }
}
async function vmLiveness(request: APIRequestContext, channel: string, auth: Auth, pages: Page[], info: TestInfo) {
  const response = await request.get(`/api/channels/${channel}/vm/media`, { headers: headers(auth), timeout: 5000 });
  expect(response.status()).toBe(200);
  const status = await response.json();
  await info.attach('vm-pre-handback-public-media', { body: JSON.stringify({ phase: status.phase, armed: status.armed, peerPresent: status.peer_id != null }), contentType: 'application/json' });
  expect(status.phase).toBe('live'); expect(status.armed).toBe(true); expect(status.peer_id != null).toBe(true);
  for (const page of pages) {
    const video = page.getByTestId('vm-media');
    const frames = await video.evaluate((element: HTMLVideoElement) => element.getVideoPlaybackQuality().totalVideoFrames);
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(frames);
    await expect(video).toHaveJSProperty('videoWidth', 640);
  }
}
async function vmGeometry(pages: Page[], info: TestInfo) {
  // Capture both actual viewports before asserting so a layout failure retains useful evidence.
  await shot(pages, info, 'vm-before-input');
  for (const [index, page] of pages.entries()) {
    const video = page.getByTestId('vm-media');
    const geometry = await video.evaluate(element => {
      const rect = (node: Element) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      };
      const spot = element.closest('.hc-stage__spot.is-app')!;
      const screen = element.closest('.hc-vm__screen')!;
      return { spot: rect(spot), slot: rect(element.closest('.hc-appslot')!), screen: rect(screen), video: rect(element) };
    });
    await info.attach(`vm-before-input-${index ? '390' : '1280'}-geometry`, { body: JSON.stringify(geometry), contentType: 'application/json' });
    for (const box of [geometry.screen, geometry.video]) {
      expect(box.width).toBeGreaterThan(44); expect(box.height).toBeGreaterThan(44);
      expect(box.x).toBeGreaterThanOrEqual(geometry.spot.x - 1);
      expect(box.y).toBeGreaterThanOrEqual(geometry.spot.y - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(geometry.spot.x + geometry.spot.width + 1);
      expect(box.y + box.height).toBeLessThanOrEqual(geometry.spot.y + geometry.spot.height + 1);
    }
    await reachable(video, index === 1);
  }
}

if (process.env.HOUSECALL_APPS_CLEANUP_PROBE !== '1') {
for (const scheme of ['light', 'dark'] as const) test(`shared Gimme browse, guest play/pause/seek and host stop (${scheme})`, async ({ app, request }, info) => {
  const { pages, auth } = await app.open(scheme);
  const [host, guest] = pages;
  let channel: string | undefined;
  {
    for (const [index, page] of pages.entries()) await sidebar(page, index === 1, false);
    await shot(pages, info, 'header');
    for (const [index, page] of pages.entries()) await join(page, index === 1);
    for (const page of pages) await expect(page.getByTestId('call-tile')).toHaveCount(2);
    for (const [index, page] of pages.entries()) {
      await sidebar(page, index === 1, true);
      const toggle = page.locator('.hc-header').getByRole('button', { name: 'Sidebar', exact: true });
      await toggle.click();
      await page.screenshot({ path: info.outputPath(`sidebar-${index ? '390' : '1280'}.png`) });
      if (index) await page.keyboard.press('Escape'); else await toggle.click();
    }
    for (const page of pages) {
      const sparkle = page.getByTestId('app-picker-button');
      await reachable(sparkle, page === guest); await sparkle.focus(); await sparkle.press('Enter');
      if (page === guest) {
        await expect(page.getByTestId('app-picker').getByRole('button', { name: 'Close', exact: true })).toBeFocused();
        await page.keyboard.press('Tab');
      }
      await expect(page.getByTestId('app-picker').getByRole('button', { name: /^Gimme/ })).toBeFocused();
      const picker = page.getByTestId('app-picker');
      await picker.evaluate(async node => {
        await Promise.all(node.getAnimations({ subtree: true }).filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished));
      });
      for (const row of await picker.getByTestId('app-list').getByRole('button').all()) {
        await expect(row).toBeInViewport({ ratio: 1 });
        await reachable(row, page === guest);
      }
      await page.screenshot({ path: info.outputPath(`picker-${page === guest ? '390' : '1280'}.png`) });
      await page.keyboard.press('Escape'); await expect(sparkle).toBeFocused();
    }
    // Pointer dismissal completes before focus is restored. The original outside action still executes.
    await host.getByTestId('app-picker-button').click();
    await host.locator('.hc-header').getByRole('button', { name: 'Sidebar', exact: true }).click();
    await expect(host.getByTestId('app-picker')).toHaveCount(0);
    await expect(host.getByTestId('app-picker-button')).toBeFocused();
    await expect(host.locator('.hc-header').getByRole('button', { name: 'Sidebar', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await host.locator('.hc-header').getByRole('button', { name: 'Sidebar', exact: true }).click();
    if (scheme === 'light') {
      const failed = await request.post('http://127.0.0.1:3032/__fixture/fail-sections-once', { headers: { 'X-Plex-Token': 'fixture-secret' } });
      expect(failed.ok()).toBe(true);
    }
    app.channel = channel = await lounge(request, auth[0]);
    await absentActivity(request, channel, auth[0]);
    await start(host, 'Gimme');
    if (scheme === 'light') {
      // Exactly one peer encounters a real provider failure through the Rust gateway.
      await expect.poll(async () => Promise.all(pages.map(page => page.getByTestId('app-tile').getByRole('alert').count())).then(counts => counts.reduce((a, b) => a + b, 0))).toBe(1);
      for (const page of pages) {
        const error = page.getByTestId('app-tile').getByRole('alert');
        if (await error.isVisible()) {
          await expect(error).toContainText("Gimme isn't available right now.");
          await page.getByTestId('app-tile').getByRole('button', { name: 'Try again', exact: true }).click();
          await expect(error).toHaveCount(0);
          await expect(page.getByTestId('screen-gimme').getByRole('button', { name: 'Fixture Movies', exact: true })).toBeVisible();
        }
      }
    }
    for (const page of pages) {
      await expect(page.locator('[data-tile-key="app:plex"]')).toBeVisible();
      await expect(page.getByTestId('screen-gimme')).toHaveAttribute('data-view', 'home');
      await expect(page.getByRole('tab', { name: 'Apps', exact: true })).toHaveCount(0);
    }
    await test.step('host/1280 navigate library completes', async () => {
      // Observe the exact mutation before the real click; never attach request bodies.
      const navigation = host.waitForResponse(response => {
        if (response.request().method() !== 'POST' || new URL(response.url()).pathname !== `/api/channels/${channel}/activity/commands`) return false;
        const command = response.request().postDataJSON()?.command;
        return command?.type === 'navigate' && command.view?.type === 'library' && command.view?.id === '1';
      }, { timeout: 5000 });
      try {
        const [response] = await Promise.all([navigation,
          host.getByTestId('screen-gimme').getByRole('button', { name: 'Fixture Movies', exact: true }).click()]);
        const completion = await bounded(() => response.finished(), 5000, 'navigate completion');
        await info.attach('gimme-host-1280-navigate', { body: JSON.stringify({ status: response.status(), completed: completion === null,
          milliseconds: Math.round(response.request().timing().responseEnd) }), contentType: 'application/json' });
        expect(response.status(), 'host/1280 navigate HTTP status').toBe(200);
        expect(completion, 'host/1280 navigate completion').toBeNull();
        for (const [index, page] of pages.entries()) {
          await test.step(index ? 'guest/390 shared library' : 'host/1280 shared library', async () => {
            await expect(page.getByTestId('screen-gimme')).toHaveAttribute('data-view', 'library', { timeout: 2000 });
            await expect(page.getByTestId('gimme-heading')).toHaveText('Fixture Movies', { timeout: 2000 });
          });
        }
      } finally { await gimmeDiagnostics(request, channel!, auth, pages, info); }
    }, { timeout: 15000 });
    for (const page of pages) await expect(page.getByTestId('screen-gimme').locator('.hc-poster img')).toHaveJSProperty('naturalWidth', 160);
    await shot(pages, info, 'gimme-browse');
    if (scheme === 'light') {
      let attempts = 0;
      await guest.route('**/activity/commands', async route => {
        attempts++;
        const body = route.request().postDataJSON();
        await route.continue({ postData: JSON.stringify({ ...body, expected_revision: 0 }) });
      }, { times: 1 });
      await guest.getByTestId('screen-gimme').getByRole('button', { name: /Synthetic Plex fixture/ }).click();
      await expect(guest.getByTestId('app-tile').getByRole('alert')).toContainText('The app changed. Review it and try again.');
      expect(attempts).toBe(1);
      for (const page of pages) await expect(page.getByTestId('screen-gimme')).toHaveAttribute('data-view', 'library');
    }
    await guest.getByTestId('screen-gimme').getByRole('button', { name: /Synthetic Plex fixture/ }).click();
    for (const page of pages) await expect(page.getByTestId('gimme-heading')).toHaveText('Synthetic Plex fixture', { timeout: 2000 });
    await reachable(guest.getByTestId('screen-gimme').getByRole('button', { name: 'Play', exact: true }), true);
    await guest.getByTestId('screen-gimme').getByRole('button', { name: 'Play', exact: true }).click();
    for (const page of pages) await expect.poll(() => page.getByTestId('plex-media').evaluate((video: HTMLVideoElement) => ({ ready: video.readyState >= 2, playing: !video.paused, advanced: video.currentTime > 3, decoded: video.videoWidth > 0 && video.getVideoPlaybackQuality().totalVideoFrames > 0 }))).toEqual({ ready: true, playing: true, advanced: true, decoded: true });
    const times = await Promise.all(pages.map(page => page.getByTestId('plex-media').evaluate((video: HTMLVideoElement) => video.currentTime)));
    expect(Math.abs(times[0] - times[1])).toBeLessThan(1.5);
    await info.attach('decoded-playback-times', { body: JSON.stringify(times), contentType: 'application/json' });
    await shot(pages, info, 'gimme-playing');
    // The same live player survives app focus layout changes.
    await host.getByTestId('plex-media').evaluate(element => element.setAttribute('data-continuity', 'same-player'));
    await host.getByRole('button', { name: 'Stop focusing Gimme', exact: true }).click();
    await host.getByRole('button', { name: 'Focus Gimme', exact: true }).click();
    await expect(host.getByTestId('plex-media')).toHaveAttribute('data-continuity', 'same-player');
    await guest.getByRole('button', { name: 'Pause', exact: true }).focus();
    await guest.getByRole('button', { name: 'Pause', exact: true }).press('Enter');
    for (const page of pages) await expect.poll(() => page.getByTestId('plex-media').evaluate((video: HTMLVideoElement) => video.paused)).toBe(true);
    await guest.getByLabel('Position', { exact: true }).fill('6000');
    for (const page of pages) await expect.poll(() => page.getByTestId('plex-media').evaluate((video: HTMLVideoElement) => Math.abs(video.currentTime - 6))).toBeLessThan(0.5);
    expect((await request.delete(`/api/channels/${channel}/activity`, { headers: headers(auth[1]) })).status()).toBe(403);
    expect((await request.delete(`/api/channels/${channel}/plex/playback`, { headers: headers(auth[1]) })).status()).toBe(403);
    expect((await request.post(`/api/channels/${channel}/plex/playback`, { headers: headers(auth[1]), data: { rating_key: '42', subtitle_id: '1' } })).status()).toBe(403);
    await expect(guest.getByRole('button', { name: 'Close Gimme', exact: true })).toHaveCount(0);
    await closeApp(host, 'Gimme');
    for (const page of pages) { await expect(page.locator('[data-tile-key="app:plex"]')).toHaveCount(0); await expect(page.getByTestId('plex-media')).toHaveCount(0); }
    const geometry = await guest.getByTestId('call-bar').boundingBox();
    expect(geometry!.y + geometry!.height).toBeLessThanOrEqual(844 - 34);
    expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

for (const scheme of ['light', 'dark'] as const) test(`shared VM decodes a synthetic publisher and delivers guest pointer/key input through QMP (${scheme})`, async ({ app, request }, info) => {
  test.skip(process.platform === 'win32', 'The production VM private bridge requires Unix sockets.');
  const fixture = JSON.parse(await readFile(resolve(process.env.HOUSECALL_TEST_APPS_FIXTURE ?? 'test-results/apps-fixture.json'), 'utf8')) as { directory: string; channel: string };
  const { pages, auth } = await app.open(scheme);
  const [host, guest] = pages;
  let channel: string | undefined;
  await app.guard(async () => {
    for (const [index, page] of pages.entries()) await join(page, index === 1);
    app.channel = channel = fixture.channel;
    await absentActivity(request, channel, auth[0]);
    await start(host, 'Shared Browser');
    await host.getByRole('button', { name: 'Start the browser', exact: true }).click();
    await app.publish(fixture.directory);
    for (const page of pages) await expect.poll(() => page.getByTestId('vm-media').evaluate((video: HTMLVideoElement) => ({ picture: video.readyState >= 2 && video.videoWidth === 640, frames: video.getVideoPlaybackQuality().totalVideoFrames > 0, audio: (video.srcObject as MediaStream).getAudioTracks().length }))).toEqual({ picture: true, frames: true, audio: 1 });
    await reachable(guest.getByRole('button', { name: 'Take control', exact: true }), true);
    await guest.getByRole('button', { name: 'Take control', exact: true }).click();
    await expect(guest.getByTestId('vm-status')).toContainText("You're driving");
    await expect(host.getByTestId('vm-status')).toContainText(`${auth[1].user.username} is driving`);
    const screen = guest.locator('.hc-vm__screen');
    await vmGeometry(pages, info);
    await guest.getByTestId('vm-media').click();
    await screen.press('a');
    await expect.poll(async () => (await vmEvents(fixture.directory)).some(event => event.type === 'key' && event.data.key?.data === 'a' && event.data.down === true)).toBe(true);
    const events = await vmEvents(fixture.directory);
    await info.attach('qmp-input-events', { body: JSON.stringify(events), contentType: 'application/json' });
    const pointer = events.filter(event => event.type === 'abs');
    expect(pointer.some(event => event.data.axis === 'x' && Math.abs(event.data.value! - 16384) < 100)).toBe(true);
    expect(pointer.some(event => event.data.axis === 'y' && Math.abs(event.data.value! - 16384) < 100)).toBe(true);
    expect(events.some(event => event.type === 'btn' && event.data.button === 'left' && event.data.down)).toBe(true);
    await guest.getByRole('button', { name: 'Keyboard', exact: true }).click();
    await expect(guest.getByLabel('Type into the shared browser', { exact: true })).toBeFocused();
    await guest.getByLabel('Type into the shared browser', { exact: true }).fill('b');
    await expect.poll(async () => (await vmEvents(fixture.directory)).some(event => event.type === 'key' && event.data.key?.data === 'b')).toBe(true);
    const revision = (await json(request, `/api/channels/${fixture.channel}/activity`, undefined, auth[1], 'GET')).revision;
    // Keep focus in the guest surface; verify the real 10-second lease renewal, without a sleep.
    await expect.poll(async () => (await json(request, `/api/channels/${fixture.channel}/activity`, undefined, auth[1], 'GET')).revision, { timeout: 15000 }).toBeGreaterThan(revision);
    await vmLiveness(request, fixture.channel, auth[0], pages, info);
    await shot(pages, info, 'vm-control');
    await guest.getByRole('button', { name: 'Hand back control', exact: true }).click();
    for (const page of pages) await expect(page.getByTestId('vm-status')).toContainText('Nobody is driving');
    const before = (await vmEvents(fixture.directory)).length;
    const snap = await json(request, `/api/channels/${fixture.channel}/activity`, undefined, auth[1], 'GET');
    expect((await request.post(`/api/channels/${fixture.channel}/vm/input`, { headers: headers(auth[1]), data: { expected_revision: snap.revision, event: { type: 'key', key: 'z' } } })).status()).toBe(403);
    expect((await vmEvents(fixture.directory)).length).toBe(before);
    await host.getByRole('button', { name: 'Take control', exact: true }).click();
    await guest.getByRole('button', { name: 'Ask for control', exact: true }).click();
    await host.getByRole('button', { name: `Let ${auth[1].user.username} drive`, exact: true }).click();
    await expect(guest.getByTestId('vm-status')).toContainText("You're driving");
    await guest.locator('.hc-vm__screen').focus();
    await guest.keyboard.press('Shift+Tab');
    await expect(guest.locator('.hc-vm__screen')).not.toBeFocused();
    await expect(guest.getByTestId('vm-status')).toContainText('Nobody is driving');
    await app.stop?.quiesce(); // Host close intentionally invalidates publisher authority.
    await closeApp(host, 'Shared Browser');
    for (const page of pages) await expect(page.locator('[data-tile-key="app:vm"]')).toHaveCount(0);
  });
});

for (const scheme of ['light', 'dark'] as const) test(`Steve queues a real provider fixture song for both call members (${scheme})`, async ({ app, request }, info) => {
  const me = await json(request, '/api/me', undefined, owner, 'GET');
  test.skip(me.capabilities.dj !== true, 'Missing backend dependency: DJ loopback fixture is cfg(test)-only in server/src/dj.rs; start-server cannot configure AudioDownloader::loopback_fixture. Noah must expose an isolated fixture binary; no UI/API mock substitutes for queue acceptance.');
  const { pages, auth } = await app.open(scheme);
  let channel: string | undefined;
  {
    for (const [index, page] of pages.entries()) await join(page, index === 1);
    app.channel = channel = await lounge(request, auth[0]);
    await absentActivity(request, channel, auth[0]);
    await start(pages[0], 'Steve');
    await pages[1].getByLabel('Song or link', { exact: true }).fill('Fixture song');
    await pages[1].getByLabel('Song or link', { exact: true }).press('Enter');
    const result = pages[1].getByTestId('dj-results').locator('li');
    await expect(result).toHaveCount(1);
    const title = await result.locator('strong').innerText();
    const queueSong = async (name: 'Queue' | 'Queued') => {
      // Use the existing media fixture's 30s wait convention, without extending UI expectations.
      await test.step(`Steve ${name} request completes`, async () => {
        const button = result.getByRole('button', { name, exact: true });
        await expect(button).toBeEnabled();
        const response = pages[1].waitForResponse(response => response.request().method() === 'POST'
          && new URL(response.url()).pathname === `/api/channels/${channel}/dj/queue`, { timeout: 30000 });
        await Promise.all([
          (async () => {
            const queued = await response;
            const error = await queued.finished();
            await info.attach(`steve-${name.toLowerCase()}-request`, {
              body: JSON.stringify({ status: queued.status(), milliseconds: Math.round(queued.request().timing().responseEnd), completed: error === null }),
              contentType: 'application/json',
            });
            expect(queued.ok(), `Queue song: HTTP ${queued.status()}`).toBe(true);
            expect(error, 'Queue response body completes').toBeNull();
          })(),
          (async () => {
            await button.click();
            await expect(button).toHaveAttribute('aria-busy', 'true');
            await expect(button).toBeDisabled();
          })(),
        ]);
      }, { timeout: 30000 });
      const queued = result.getByRole('button', { name: 'Queued', exact: true });
      await expect(queued).toBeEnabled();
      await expect(queued).not.toHaveAttribute('aria-busy', 'true');
    };
    const [host, guest] = pages;
    const resetTrace = await traceSteveReset(host, channel, info);
    try {
    let playbackRequests = 0;
    const sharedCommands: string[] = [];
    for (const page of pages) {
      page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === `/api/channels/${channel}/activity/commands`)
          sharedCommands.push(request.postDataJSON()?.command?.type);
      });
      // Controlled policy-path evidence only, not evidence of Safari autoplay behavior.
      // Intercept only the real DJ element's play boundary; success always uses the browser.
      await page.evaluate(() => {
        const original = HTMLMediaElement.prototype.play;
        const enabled = new WeakSet<HTMLMediaElement>();
        let blocked = 0, gestures = 0;
        HTMLMediaElement.prototype.play = function () {
          if (this.dataset.testid !== 'dj-media') return original.call(this);
          if (!enabled.has(this)) {
            // window.event exists only during this actual event dispatch. A deferred
            // play() cannot borrow activation from an earlier click or a timer.
            const click = window.event;
            const localClick = click?.type === 'click' && click.isTrusted
              && (click.target as Element).closest('button')?.textContent === 'Enable sound';
            if (!localClick) {
              document.documentElement.dataset.djBlocked = String(++blocked);
              return Promise.reject(new DOMException('Controlled gesture requirement', 'NotAllowedError'));
            }
            enabled.add(this);
            document.documentElement.dataset.djGestures = String(++gestures);
          }
          return original.call(this);
        };
      });
    }
    host.on('request', request => {
      if (request.method() === 'GET' && new URL(request.url()).pathname === `/api/channels/${channel}/dj/playback`) playbackRequests++;
    });
    // Fail once at the actual playback GET boundary, then restore the real gateway.
    await host.route(`**/api/channels/${channel}/dj/playback`, route => route.fulfill({ status: 503,
      contentType: 'application/json', body: JSON.stringify({ error: 'Controlled playback outage' }) }), { times: 1 });
    await queueSong('Queue');
    for (const page of pages) await expect(page.getByTestId('screen-dj').locator('.hc-steve__now h3')).toHaveText(title);
    const snapshot = () => json(request, `/api/channels/${channel}/activity`, undefined, auth[0], 'GET');
    const selected = await snapshot();
    const assertSameTrack = async () => {
      const current = await snapshot();
      expect(current.playback.media_id).toBe(selected.playback.media_id);
      expect(current.revision).toBe(selected.revision);
      expect(sharedCommands).toEqual([]);
      for (const page of pages) await expect(page.getByTestId('call-stage')).toHaveAttribute('data-phase', 'live');
    };
    const enable = (page: Page) => page.getByTestId('screen-dj').getByRole('button', { name: 'Enable sound', exact: true });
    const advanced = async (page: Page) => {
      const media = page.getByTestId('dj-media');
      await expect.poll(() => media.evaluate((audio: HTMLAudioElement) => audio.readyState >= 2 && !audio.paused && audio.currentTime > 0)).toBe(true);
      const time = await media.evaluate((audio: HTMLAudioElement) => audio.currentTime);
      // This must be decoded playback advancing beyond the captured time, not just a shared-clock seek.
      await expect.poll(() => media.evaluate((audio: HTMLAudioElement, time: number) => {
        let played = 0;
        for (let i = 0; i < audio.played.length; i++) played += audio.played.end(i) - audio.played.start(i);
        return !audio.paused && !audio.seeking && audio.currentTime > time + 0.2 && played > 0.2;
      }, time)).toBe(true);
    };
    const retry = host.getByTestId('app-tile').getByRole('button', { name: 'Try again', exact: true });
    const retryAffordance = async () => {
      await expect(retry).toHaveClass(/\bhc-btn--primary\b/);
      await expect(retry).toBeEnabled();
      await reachable(retry, host.viewportSize()!.width === 390);
      expect(await retry.evaluate(element => {
        const surface = getComputedStyle(element).backgroundColor;
        const channels = surface.match(/[\d.]+/g)?.map(Number) ?? [];
        return channels.length >= 3 && (channels.length === 3 || channels[3] > 0);
      })).toBe(true);
      await retry.focus();
      await host.keyboard.press('Tab');
      await host.keyboard.press('Shift+Tab');
      await expect(retry).toBeFocused();
    };
    const recoveryShot = async (state: string, hostOnly = false) => {
      for (const page of (hostOnly ? [host] : pages)) await page.screenshot({
        path: info.outputPath(`steve-recovery-${state}-${page.viewportSize()!.width}.png`),
        mask: [page.locator('.hc-steve__now > p'), page.locator('.hc-apptile__head > small')],
      });
    };
    await expect(host.getByTestId('app-tile').getByRole('alert')).toContainText("Steve isn't available right now.");
    await expect(host.getByTestId('dj-media')).toHaveCount(0);
    await reachable(enable(guest), true);
    await expect(guest.getByTestId('screen-dj').getByRole('button', { name: /^(Play|Pause)$/ })).toHaveCount(0);
    await expect(guest.getByTestId('screen-dj').getByRole('button', { name: 'Vote to skip', exact: true })).toBeEnabled();
    const guestBlocked = await guest.evaluate(() => Number(document.documentElement.dataset.djBlocked));
    const requestsBeforeRetry = playbackRequests;
    expect(requestsBeforeRetry).toBe(1);
    await retryAffordance();
    await recoveryShot('before-retry');
    const hostViewport = host.viewportSize()!;
    await host.setViewportSize({ ...hostViewport, width: 390 });
    await retryAffordance();
    await recoveryShot('host-phone-before-retry', true);
    const reloadedPlayback = host.waitForResponse(response => response.request().method() === 'GET'
      && new URL(response.url()).pathname === `/api/channels/${channel}/dj/playback`);
    await retry.click();
    const firstBinding = await (await reloadedPlayback).json();
    expect(firstBinding.track.id).toBe(selected.playback.media_id);
    await expect.poll(() => playbackRequests).toBeGreaterThan(requestsBeforeRetry);
    await expect(host.getByTestId('app-tile').getByRole('alert')).toHaveCount(0);
    await recoveryShot('host-phone-after-retry', true);
    await host.setViewportSize(hostViewport);
    await reachable(enable(host));
    for (const [index, page] of pages.entries()) {
      await expect(page.getByTestId('dj-media')).toHaveJSProperty('paused', true);
      await reachable(enable(page), index === 1);
      const gestures = await page.evaluate(() => Number(document.documentElement.dataset.djGestures ?? 0));
      expect(gestures).toBe(0);
      await enable(page).click();
      await advanced(page);
      await expect(enable(page)).toHaveCount(0);
      expect(await page.evaluate(() => Number(document.documentElement.dataset.djGestures))).toBe(1);
    }
    // The host's recovery must not allow a guest timer retry to pass before its own click.
    expect(await guest.evaluate(() => Number(document.documentElement.dataset.djBlocked))).toBe(guestBlocked);
    await assertSameTrack();
    await recoveryShot('recovered');

    // Fail an already bound current player's real range request. Seeking only selects an
    // unbuffered failure target; no success, media bytes or application state is injected.
    const faultURL = `**/api/channels/${channel}/dj/audio/${selected.playback.media_id}`;
    let releaseFault!: () => void;
    const faultGate = new Promise<void>(resolve => { releaseFault = resolve; });
    let outageActive = true;
    const faultCounts = { requests: 0, ranges: 0, fulfilled: 0, aborted: 0 };
    const faultRoute = async (route: Route) => {
      const request = route.request();
      if (request.method() !== 'GET') { await route.fallback(); return; }
      faultCounts.requests++;
      if (request.headers().range) faultCounts.ranges++;
      resetTrace.mark('route-hit');
      await faultGate;
      try {
        if (!outageActive) { await route.fallback(); return; }
        await route.fulfill({ status: 404 });
        faultCounts.fulfilled++;
        resetTrace.mark('route-fulfilled');
      } catch (error) {
        // A real seek may cancel a held fetch; keep the outage armed for its replacement.
        if (request.failure()?.errorText !== 'net::ERR_ABORTED') throw error;
        faultCounts.aborted++;
        resetTrace.mark('route-aborted');
      }
    };
    resetTrace.mark('route-register-before');
    await host.route(faultURL, faultRoute);
    resetTrace.mark('route-register-after');
    const oldSource = await (async () => {
      try {
        if (process.env.HOUSECALL_STEVE_HOLD_EARLY_RANGE === '1') {
          await expect.poll(() => faultCounts.ranges).toBeGreaterThan(0);
          resetTrace.mark('held-pre-guard-range-observed');
        }
        resetTrace.mark('guard-dispatch');
        const oldSource = await host.getByTestId('dj-media').evaluate((audio: HTMLAudioElement) => {
          window.steveResetTrace?.record(audio, 'guard-entry');
          const target = audio.duration - 5;
          if (!Number.isFinite(target) || target < 40) {
            const buffered = Array.from({ length: audio.buffered.length }, (_, i) => [audio.buffered.start(i), audio.buffered.end(i)]);
            throw Error(`Expected ninety-second fixture: duration=${audio.duration} currentTime=${audio.currentTime} readyState=${audio.readyState} seeking=${audio.seeking} paused=${audio.paused} buffered=${JSON.stringify(buffered)}`);
          }
          for (let i = 0; i < audio.buffered.length; i++) {
            if (audio.buffered.start(i) <= target && target < audio.buffered.end(i)) throw Error('Failure target already buffered');
          }
          const source = audio.src;
          const observation = {
            duration: audio.duration,
            currentTime: audio.currentTime,
            readyState: audio.readyState,
            seeking: Number(audio.seeking),
            paused: Number(audio.paused),
            buffered: Array.from({ length: audio.buffered.length }, (_, i) => [audio.buffered.start(i), audio.buffered.end(i)]),
            target,
          };
          window.steveResetTrace?.record(audio, 'seek-before');
          audio.currentTime = target;
          window.steveResetTrace?.record(audio, 'seek-after');
          return { source, observation };
        });
        await info.attach('steve-pre-seek-observation', { body: JSON.stringify(oldSource.observation), contentType: 'application/json' });
        resetTrace.mark('guard-seek-complete');
        releaseFault();
        await expect(host.getByTestId('app-tile').getByRole('alert')).toContainText('Media range unavailable (404)');
        resetTrace.mark('bound-current-404-observed');
        return oldSource;
      } finally {
        outageActive = false;
        releaseFault();
        await host.unroute(faultURL, faultRoute);
        resetTrace.mark('fault-route-removed');
        await info.attach('steve-fault-counts', { body: JSON.stringify(faultCounts), contentType: 'application/json' });
      }
    })();
    await expect(host.getByTestId('dj-media')).toHaveJSProperty('src', '');
    await assertSameTrack();
    const boundRequests = playbackRequests;
    await retryAffordance();
    await recoveryShot('bound-before-retry');
    const reboundPlayback = host.waitForResponse(response => response.request().method() === 'GET'
      && new URL(response.url()).pathname === `/api/channels/${channel}/dj/playback`);
    await retry.click();
    const secondBinding = await (await reboundPlayback).json();
    expect(secondBinding.track.audio_url).toBe(firstBinding.track.audio_url);
    expect(secondBinding.track.id).toBe(selected.playback.media_id);
    await expect.poll(() => playbackRequests).toBeGreaterThan(boundRequests);
    await reachable(enable(host));
    expect(await host.getByTestId('dj-media').evaluate((audio: HTMLAudioElement) => audio.src)).not.toBe(oldSource.source);
    await enable(host).click();
    await advanced(host);
    await expect(enable(host)).toHaveCount(0);
    await expect(host.getByTestId('app-tile').getByRole('alert')).toHaveCount(0);
    await assertSameTrack();
    await recoveryShot('bound-recovered');
    // Queue the second fixture while the first is playing; compare the actual shared queue rows.
    await queueSong('Queued');
    for (const page of pages) await expect(page.getByTestId('dj-queue').locator('strong')).toHaveText([title]);
    await shot(pages, info, 'steve-queue');
    const header = pages[1].locator('.hc-header.is-calling');
    await expect(header.locator('.hc-signal')).toBeVisible();
    const geometry = await header.evaluate(el => {
      const box = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
      const middle = (r: DOMRect) => r.top + r.height / 2;
      const center = middle(box('.hc-header__menu'));
      return {
        controls: ['.hc-header__glyph', '.hc-signal', '.hc-header__side'].map(s => Math.abs(middle(box(s)) - center)),
        text: Math.abs((box('h1').top + box('.hc-header__meta').bottom) / 2 - center),
        hit: box('.hc-signal').height,
      };
    });
    expect(Math.max(...geometry.controls, geometry.text)).toBeLessThanOrEqual(1);
    expect(geometry.hit).toBeGreaterThanOrEqual(44);
    await header.locator('.hc-signal').tap();
    await expect(header.getByRole('tooltip')).toBeInViewport({ ratio: 1 });
    await header.locator('.hc-signal').tap();
    await closeApp(pages[0], 'Steve');
    for (const page of pages) await expect(page.getByTestId('screen-dj')).toHaveCount(0);
    } finally { await resetTrace.finish(); }
  }
});

test('a DM with an established peer key sends no app/provider requests and shows no picker', async ({ browser, request }) => {
  const a = await member(request, 'securea'), b = await member(request, 'secureb');
  await json(request, '/api/me/keys', { identity_key: b64u(publicIdentityKey(new Uint8Array(32).fill(91))) }, b, 'PUT');
  const dm = await json(request, '/api/channels', { name: b.user.username, kind: 'dm', member_ids: [b.user.id] }, a);
  const context = await browser.newContext({ permissions: ['camera', 'microphone'] });
  try {
    const page = await context.newPage(); await page.goto('/'); await signIn(page, a.user.username);
    const outbound: string[] = [];
    page.on('request', request => { if (/\/(?:activity|plex|dj|vm)(?:\/|$)/.test(new URL(request.url()).pathname)) outbound.push(new URL(request.url()).pathname); });
    await page.getByRole('button', { name: 'Direct messages', exact: true }).click();
    await page.getByRole('button', { name: `Open ${b.user.username}`, exact: true }).click();
    await expect(page.getByTestId('screen-composer').getByLabel('Message', { exact: true })).toBeDisabled();
    await page.locator('.hc-header').getByRole('button', { name: `Call ${b.user.username}`, exact: true }).click();
    await expect(page.getByTestId('call-stage')).toHaveAttribute('data-phase', 'live');
    await expect(page.getByTestId('app-picker-button')).toHaveCount(0);
    await expect(page.getByTestId('app-tile')).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Apps', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Sidebar', exact: true }).click();
    expect(outbound.filter(path => path.includes(`/channels/${dm.id}/`))).toEqual([]);
  } finally { await cleanup([context]); }
});

}

// Opt-in real-fixture negative harness. Run without retries/max-failures so the next case executes.
if (process.env.HOUSECALL_APPS_CLEANUP_PROBE === '1') {
  for (const mode of ['failure', 'timeout', 'foreign-owner'] as const) {
    test(`cleanup probe negative ${mode}`, async ({ app, request }, info) => {
      const bodyStarted = performance.now();
      const { pages, auth } = await app.open('light');
      for (const [index, page] of pages.entries()) await join(page, index === 1);
      const channel = app.channel = await lounge(request, auth[0]);
      await absentActivity(request, channel, auth[0]);
      await start(pages[0], 'Shared Browser');
      await pages[0].getByRole('button', { name: 'Start the browser', exact: true }).click();
      const fixture = JSON.parse(await readFile(resolve(process.env.HOUSECALL_TEST_APPS_FIXTURE ?? 'test-results/apps-fixture.json'), 'utf8')) as { directory: string };
      await app.guard(async () => {
        await app.publish(fixture.directory);
        for (const page of pages) await expect(page.getByTestId('vm-media')).toHaveJSProperty('videoWidth', 640);
        if (mode === 'foreign-owner') {
          await expect(teardownApp(request, channel, auth[1], [], info, false, undefined, 'foreign-owner-probe')).rejects.toThrow('App teardown failed');
          const response = await request.get(`/api/channels/${channel}/activity`, { headers: headers(auth[0]), timeout: 5000 });
          expect(response.status()).toBe(200); expect((await response.json()).host).toBe(auth[0].user.id);
          return;
        }
        await info.attach('cleanup-probe-induced', { body: mode, contentType: 'text/plain' });
        if (mode === 'failure') {
          test.fail(true, 'Expected negative: deliberate failure after real media admission');
          throw Error('APPS_CLEANUP_PROBE_INDUCED_FAILURE');
        }
        // Genuine whole-body timeout after admission. Intentional timedOut status / nonzero exit.
        test.setTimeout(Math.ceil(performance.now() - bodyStarted) + 1500);
        await new Promise<void>(() => {});
      });
    });
    test(`cleanup probe next dark case is clean after ${mode}`, async ({ app, request }) => {
      const { pages, auth } = await app.open('dark');
      for (const [index, page] of pages.entries()) await join(page, index === 1);
      app.channel = await lounge(request, auth[0]);
      await absentActivity(request, app.channel, auth[0]);
      for (const page of pages) await expect(page.getByTestId('app-tile')).toHaveCount(0);
    });
  }
}