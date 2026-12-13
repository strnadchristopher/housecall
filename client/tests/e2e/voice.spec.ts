
async function openShareQuality(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByTestId("screen-settings").getByRole("button", { name: "Audio and video", exact: true }).click();
  await page.getByTestId("screen-settings").getByRole("button", { name: "Share quality", exact: true }).click();
}
import { test, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { fillSignIn, logInButton, openMenu, openSidebarTab } from "./helpers";
const password = "correct horse battery staple";

/** Joining is one click on the Lounge voice channel (a phone asks in a sheet first). */
async function joinLounge(page: import("@playwright/test").Page) {
  await page.getByTestId("voice-channel").getByRole("button", { name: "Open Lounge", exact: true }).click();
  const sheet = page.getByRole("button", { name: "Join voice", exact: true });
  if (await sheet.isVisible().catch(() => false)) await sheet.click();
}

/** Wait for the server to remove the peer, not just for the local bar to become idle. */
async function leaveVoice(page: Page) {
  const [response] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "DELETE" && /\/voice\/\d+$/.test(new URL(response.url()).pathname)),
    page.getByTestId("call-bar").getByRole("button", { name: "Leave", exact: true }).click(),
  ]);
  // close() can remove the SFU peer before DELETE arrives, so its status is not
  // proof of cleanup. Check the authenticated server roster after it settles.
  await response.finished();
  const sent = await response.request().allHeaders();
  const headers = { Authorization: sent.authorization, "X-Device-Key": sent["x-device-key"] };
  const origin = new URL(response.url()).origin;
  const channel = new URL(response.url()).pathname.split("/")[3];
  const me = await page.request.get(`${origin}/api/me`, { headers });
  expect(me.ok()).toBeTruthy();
  const { user } = await me.json();
  await expect.poll(async () => {
    const roster = await page.request.get(`${origin}/api/voice/rooms`, { headers });
    expect(roster.ok()).toBeTruthy();
    const { rooms } = await roster.json();
    return rooms[channel] ?? [];
  }, { message: "Leaving user must disappear from the server voice roster", timeout: 15000 }).not.toContain(user.id);
}

/** Closing a browser waits for ICE expiry; explicitly leave so the next test gets an empty room. */
async function closeVoiceContexts(contexts: BrowserContext[]) {
  await Promise.all(contexts.map(async context => {
    try {
      for (const page of context.pages()) {
        // A failed phone assertion can leave Chat over the call controls.
        if (await page.locator(".hc-shell[data-sheet]").count()) await page.keyboard.press("Escape");
        if (await page.getByTestId("call-bar").getByRole("button", { name: "Leave", exact: true }).isVisible()) {
          await leaveVoice(page);
        }
      }
    } finally {
      await context.close();
    }
  }));
}

async function loungeId(request: import("@playwright/test").APIRequestContext, headers: Record<string, string>): Promise<string> {
  const list = await (await request.get("/api/channels", { headers })).json();
  return list.channels.find((channel: { name: string; kind: string }) => channel.kind === "voice" && channel.name === "Lounge").id;
}

test.describe("failed join", () => {

  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    test(`failed join shows retry and dismiss only at ${viewport.width}`, async ({ browser, request }) => {
      let owner = await request.post("/api/setup", {
        data: { setup_token: "test-setup-token-at-least-32-characters", username: "owner", password, device_name: "failed call fixture" },
      });
      if (owner.status() === 409) owner = await request.post("/api/login", { data: { username: "owner", password, device_name: "failed call fixture" } });
      expect(owner.ok()).toBeTruthy();
      const session = await owner.json();
      const headers = { Authorization: `Bearer ${session.token}`, "X-Device-Key": session.device_key };
      const me = await (await request.get("/api/me", { headers })).json();
      expect(me.capabilities.voice).toBe(true);
      const list = await (await request.get("/api/channels", { headers })).json();
      const textChannel = list.channels.find((channel: { name: string }) => channel.name.toLowerCase() === "general");
      expect(textChannel).toBeDefined();
      const phone = viewport.width < 500;
      const context = await browser.newContext({
        permissions: ["camera", "microphone"], viewport,
        ...(phone ? { hasTouch: true, isMobile: true } : {}),
      });
      const measurements: { surface: string; width: number; height: number }[] = [];
      try {
        const page = await context.newPage();
        await page.goto("/");
        await fillSignIn(page, "owner", password);
        await logInButton(page).click();
        await expect(page.getByTestId("screen-composer")).toBeVisible();
        await expect(page.locator(".hc-header").getByRole("button", { name: "Sidebar", exact: true })).toBeVisible();
        // The call server refuses the media join: the real UI path to a failed call.
        await page.route("**/api/channels/*/voice/join", route => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "voice unavailable" }) }));
        await openMenu(page);
        await joinLounge(page);
        const stage = page.getByTestId("call-stage");
        await expect(stage).toHaveAttribute("data-phase", "failed", { timeout: 30000 });
        // A failed join hands you back to the chat you came from; open the call to see its stage.
        await page.getByRole("region", { name: "Current call" }).getByRole("button", { name: "Open Lounge", exact: true }).click();
        await expect(stage).toHaveClass(/is-full/);

        const noDeadControls = () => expect(page.getByRole("button", {
          name: /^(Mute|Unmute|Deafen|Undeafen|Camera on|Camera off|Share screen|Stop sharing|Share quality|Leave)$/,
        })).toHaveCount(0);
        const actions = async (surface: Locator, name: string) => {
          const retry = surface.getByRole("button", { name: "Try again", exact: true });
          const dismiss = surface.getByRole("button", { name: "Dismiss", exact: true });
          await expect(retry).toBeVisible();
          await expect(dismiss).toBeVisible();
          const box = await retry.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.width).toBeLessThanOrEqual(160);
          if (phone) {
            expect(box!.width).toBeGreaterThanOrEqual(44);
            expect(box!.height).toBeGreaterThanOrEqual(44);
            const dismissBox = await dismiss.boundingBox();
            expect(dismissBox!.width).toBeGreaterThanOrEqual(44);
            expect(dismissBox!.height).toBeGreaterThanOrEqual(44);
          }
          measurements.push({ surface: name, width: box!.width, height: box!.height });
        };
        await actions(stage, "stage");
        await noDeadControls();
        await page.screenshot({ path: test.info().outputPath(`call-failed-${viewport.width}-stage.png`) });
        // Retry performs another real join and returns to the same recoverable state.
        const attempted = page.waitForRequest(req => req.method() === "POST" && /\/voice\/join$/.test(new URL(req.url()).pathname));
        await stage.getByRole("button", { name: "Try again", exact: true }).click();
        await attempted;
        await expect(stage).toHaveAttribute("data-phase", "failed", { timeout: 30000 });

        // Retry hands you back to the chat again; the persistent call surface there offers only recovery.
        await expect(page.getByRole("heading", { name: textChannel.name, level: 1 })).toBeVisible();
        if (phone) {
          const strip = page.getByTestId("call-strip");
          await expect(strip).toBeVisible();
          await actions(strip, "strip");
          await expect(strip.getByRole("button")).toHaveCount(4); // connection signal + open-call row + Try again + Dismiss
          await noDeadControls();
          await page.screenshot({ path: test.info().outputPath(`call-failed-${viewport.width}-strip.png`) });
          await openMenu(page);
        }
        const dock = page.getByTestId("call-dock");
        await expect(dock).toHaveAttribute("data-state", "failed");
        await actions(dock, "dock");
        await expect(dock.getByRole("toolbar").getByRole("button")).toHaveCount(2);
        await noDeadControls();
        await page.screenshot({ path: test.info().outputPath(`call-failed-${viewport.width}-dock.png`) });
        await dock.getByRole("button", { name: "Dismiss", exact: true }).click();
        await expect(page.getByTestId("call-bar").filter({ has: page.getByRole("button", { name: "Try again", exact: true }) })).toHaveCount(0);
        await expect(page.getByTestId("call-stage")).toHaveCount(0);
        await expect(page.getByTestId("call-dock")).toHaveCount(0);
        await expect(page.getByTestId("call-strip")).toHaveCount(0);
      } finally {
        await writeFile(test.info().outputPath("failed-call-button-measurements.json"), JSON.stringify(measurements, null, 2));
        await context.close();
      }
    });
  }
});

test("three browsers exchange real fake-device audio/video through the Rust SFU", async ({
  browser,
  request,
}) => {
  test.setTimeout(120000);
  let owner = await request.post("/api/setup", {
    data: {
      setup_token: "test-setup-token-at-least-32-characters",
      username: "owner",
      password,
      device_name: "voice fixture",
    },
  });
  if (owner.status() === 409)
    owner = await request.post("/api/login", {
      data: { username: "owner", password, device_name: "voice fixture" },
    });
  expect(owner.ok()).toBeTruthy();
  const session = await owner.json();
  const headers = {
    Authorization: `Bearer ${session.token}`,
    "X-Device-Key": session.device_key,
  };
  const me = await (await request.get("/api/me", { headers })).json();
  test.skip(
    me.capabilities.voice !== true,
    "SFU transport not configured in this backend binary",
  );
  const contexts: BrowserContext[] = [];
  let voiceHeaders: Record<string, string> | undefined;
  try {
    for (const username of ["voice_alice", "voice_bob", "voice_carol"]) {
      const invitation = await (
        await request.post("/api/invites", {
          headers,
          data: { email: "fixture@example.test", expires_in_seconds: 3600 },
        })
      ).json();
      expect(
        (
          await request.post("/api/invites/accept", {
            data: {
              token: invitation.token,
              username,
              password,
              device_name: "voice fixture",
            },
          })
        ).ok(),
      ).toBeTruthy();
      const context = await browser.newContext({
        permissions: ["camera", "microphone"],
      });
      contexts.push(context);
      await context.addInitScript(() => {
        const Base = window.RTCPeerConnection;
        const peers: RTCPeerConnection[] = [];
        const channels: RTCDataChannel[] = [];
        Object.assign(window, { testPeers: peers, testChannels: channels });
        window.RTCPeerConnection = class extends Base {
          constructor(configuration?: RTCConfiguration) {
            super(configuration);
            peers.push(this);
          }
          override createDataChannel(
            label: string,
            options?: RTCDataChannelInit,
          ) {
            const channel = super.createDataChannel(label, options);
            channels.push(channel);
            return channel;
          }
        };
      });
      const page = await context.newPage();
      await page.goto("/");
      await fillSignIn(page, username, password);
      const login = page.waitForResponse((response) =>
        response.url().endsWith("/api/login"),
      );
      await logInButton(page).click();
      const loginData = await (await login).json();
      voiceHeaders ??= {
        Authorization: `Bearer ${loginData.token}`,
        "X-Device-Key": loginData.device_key,
      };
      await expect(page.getByTestId("screen-composer")).toBeVisible({
        timeout: 30000,
      });
      await expect(page.locator(".hc-header").getByRole("button", { name: "Sidebar", exact: true })).toBeVisible();
    }
    for (const context of contexts) {
      const page = context.pages()[0];
      const bar = page.getByTestId("call-bar");
      await joinLounge(page);
      await expect(bar).toHaveAttribute("data-phase", "live", {
        timeout: 30000,
      });
      await bar.getByRole("button", { name: "Camera on", exact: true }).click();
      await expect(
        bar.getByRole("button", { name: "Camera off", exact: true }),
      ).toBeVisible();
      if (context === contexts[0] && contexts.length > 1) {
        // Finding 2: someone who has not joined sees the running call, in the bar and in the list.
        const other = contexts[1].pages()[0];
        await expect(other.getByRole("list", { name: "In Lounge" })).toBeVisible({ timeout: 15000 });
      }
    }
    const evidence = [];
    for (const context of contexts) {
      const page = context.pages()[0];
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              let video = 0,
                audio = 0;
              for (const peer of (
                window as unknown as { testPeers: RTCPeerConnection[] }
              ).testPeers)
                for (const stat of (await peer.getStats()).values())
                  if (stat.type === "inbound-rtp") {
                    if (stat.kind === "video" && stat.framesDecoded > 0)
                      video++;
                    if (stat.kind === "audio" && stat.packetsReceived > 0)
                      audio++;
                  }
              return { video, audio };
            }),
          { timeout: 30000 },
        )
        .toEqual({ video: 2, audio: 2 });
      evidence.push(
        await page.evaluate(async () => {
          const inbound: Record<string, unknown>[] = [];
          for (const peer of (
            window as unknown as { testPeers: RTCPeerConnection[] }
          ).testPeers)
            for (const stat of (await peer.getStats()).values())
              if (stat.type === "inbound-rtp")
                inbound.push({
                  kind: stat.kind,
                  packetsReceived: stat.packetsReceived,
                  bytesReceived: stat.bytesReceived,
                  framesDecoded: stat.framesDecoded,
                  jitter: stat.jitter,
                });
          return {
            inbound,
            audioConfiguration:(window as unknown as {testPeers:RTCPeerConnection[]}).testPeers.flatMap(peer=>peer.getSenders().filter(sender=>sender.track?.kind==='audio').map(sender=>({encodings:sender.getParameters().encodings,settings:sender.track?.getSettings()}))),
            remoteMediaElements: document.querySelectorAll(
              '[data-testid="remote-media"]',
            ).length,
          };
        }),
      );
    }
    for (const peer of evidence) {
      expect(
        peer.inbound.filter(
          (s) => s.kind === "video" && Number(s.framesDecoded) > 0,
        ).length,
      ).toBeGreaterThanOrEqual(2);
      expect(
        peer.inbound.filter(
          (s) => s.kind === "audio" && Number(s.packetsReceived) > 0,
        ).length,
      ).toBeGreaterThanOrEqual(2);
    }
    await writeFile(
      test.info().outputPath("client-voice-three-user.json"),
      JSON.stringify(
        {
          note: "Actual RTP from Chromium fake capture devices. Does not measure physical glass-to-glass latency.",
          peers: evidence,
        },
        null,
        2,
      ),
    );
    const publisher = contexts[0].pages()[0];
    await publisher.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 180;
        const context = canvas.getContext("2d")!;
        const paint = () => {
          context.fillStyle = "#ff00ff";
          context.fillRect(0, 0, 320, 180);
          const now = Date.now() >>> 0;
          for (let bit = 0; bit < 32; bit++) {
            context.fillStyle = (now >>> (31 - bit)) & 1 ? "white" : "black";
            context.fillRect(bit * 10, 0, 10, 80);
          }
        };
        paint();
        const timer = setInterval(paint, 1000 / 30),
          stream = canvas.captureStream(30);
        (window as any).testScreenStop = () => {
          clearInterval(timer);
          stream.getVideoTracks()[0].stop();
          stream.getVideoTracks()[0].dispatchEvent(new Event("ended"));
        };
        return stream;
      };
    });
    await publisher
      .getByTestId("call-bar")
      .getByRole("button", { name: "Share screen", exact: true })
      .click();
    const captureAge = await contexts[1].pages()[0].evaluate(
      () =>
        new Promise<number[]>((resolve) => {
          const samples: number[] = [];
          const watched = new WeakSet<HTMLVideoElement>();
          let lastTimestamp: number | undefined;
          let finished = false;
          const canvas = document.createElement("canvas");
          canvas.width = 320;
          canvas.height = 180;
          const context = canvas.getContext("2d", {
            willReadFrequently: true,
          })!;
          const finish = () => {
            if (!finished) {
              finished = true;
              clearTimeout(deadline);
              clearInterval(discovery);
              resolve(samples);
            }
          };
          // Sharing moves the receiver from the person tile to a new stream tile in 0.4.0.
          // Follow the current element instead of sampling a detached camera element forever.
          const discover = () => {
            for (const video of document.querySelectorAll<HTMLVideoElement>(
              '.hc-center .hc-tile--stream [data-testid="remote-media"][data-media-kind="video"]',
            )) {
              if (watched.has(video)) continue;
              watched.add(video);
              const frame = () => {
                if (finished || !video.isConnected) return;
                if (video.videoWidth) {
                  context.drawImage(video, 0, 0, 320, 180);
                  const marker = context.getImageData(160, 130, 1, 1).data;
                  if (marker[0] > 180 && marker[1] < 70 && marker[2] > 180) {
                    let value = 0;
                    for (let bit = 0; bit < 32; bit++) {
                      const pixel = context.getImageData(
                        bit * 10 + 5,
                        40,
                        1,
                        1,
                      ).data;
                      value = (value * 2 + (pixel[0] > 128 ? 1 : 0)) >>> 0;
                    }
                    const age = ((Date.now() >>> 0) - value) >>> 0;
                    if (age < 2000 && value !== lastTimestamp) {
                      samples.push(age);
                      lastTimestamp = value;
                    }
                    if (samples.length >= 30) finish();
                  }
                }
                video.requestVideoFrameCallback(frame);
              };
              video.requestVideoFrameCallback(frame);
            }
          };
          const deadline = setTimeout(finish, 30000);
          const discovery = setInterval(discover, 100);
          discover();
        }),
    );
    expect(
      captureAge.length,
      "Screen replacement must arrive and decode timestamp frames",
    ).toBeGreaterThanOrEqual(10);
    const sorted = [...captureAge].sort((a, b) => a - b);
    await writeFile(
      test.info().outputPath("client-screen-capture-latency.json"),
      JSON.stringify(
        {
          note: "Synthetic canvas timestamp capture to decoded browser video callback over localhost SFU; same host wall clock. Excludes physical camera exposure, display scanout and real OS screen-capture permissions. Not physical glass-to-glass.",
          samplesMs: captureAge,
          medianMs: sorted[Math.floor(sorted.length / 2)],
          p95Ms: sorted[Math.floor(sorted.length * 0.95)],
        },
        null,
        2,
      ),
    );
    await publisher.evaluate(() => (window as any).testScreenStop());
    for (const context of contexts) {
      const page = context.pages()[0];
      await leaveVoice(page);
      // Leaving returns to the chat you were in before (0.4.2), out of the call and off Lounge.
      await expect(page.locator(".hc-stage.is-full")).toHaveCount(0);
      await expect(page.locator(".hc-header h1")).not.toHaveText("Lounge");
    }
  } finally {
    const diagnostic = [];
    for (const context of contexts) {
      const page = context.pages()[0];
      if (page && !page.isClosed())
        diagnostic.push(
          await page
            .evaluate(async () => {
              const sample = [];
              for (const peer of (
                window as unknown as { testPeers: RTCPeerConnection[] }
              ).testPeers) {
                const stats = [];
                for (const stat of (await peer.getStats()).values())
                  if (
                    [
                      "inbound-rtp",
                      "outbound-rtp",
                      "codec",
                      "transport",
                    ].includes(stat.type)
                  )
                    stats.push(stat);
                sample.push({
                  connection: peer.connectionState,
                  signaling: peer.signalingState,
                  transceivers: peer
                    .getTransceivers()
                    .map((t) => ({
                      direction: t.direction,
                      currentDirection: t.currentDirection,
                      mid: t.mid,
                      senderKind: t.sender.track?.kind,
                      senderState: t.sender.track?.readyState,
                      receiverKind: t.receiver.track.kind,
                      receiverState: t.receiver.track.readyState,
                    })),
                  stats,
                });
              }
              return {
                peers: sample,
                channels: (
                  window as unknown as { testChannels: RTCDataChannel[] }
                ).testChannels.map((dc) => ({
                  label: dc.label,
                  state: dc.readyState,
                })),
                screen: document.querySelector('[data-testid="screen-voice"]')
                  ?.textContent,
              };
            })
            .catch(() => ({ error: "page unavailable" })),
        );
    }
    const server = await (
      await request.get(`/api/channels/${await loungeId(request, voiceHeaders ?? headers)}/voice/stats`, {
        headers: voiceHeaders ?? headers,
      })
    ).json();
    await writeFile(
      test.info().outputPath("client-voice-diagnostics.json"),
      JSON.stringify({ browser: diagnostic, server }, null, 2),
    );
    await closeVoiceContexts(contexts);
  }
});

test("call stage owns center", async ({ browser, request }) => {
  test.setTimeout(120000);
  let owner = await request.post("/api/setup", {
    data: { setup_token: "test-setup-token-at-least-32-characters", username: "owner", password, device_name: "stage fixture" },
  });
  if (owner.status() === 409) owner = await request.post("/api/login", { data: { username: "owner", password, device_name: "stage fixture" } });
  expect(owner.ok()).toBeTruthy();
  const session = await owner.json();
  const headers = { Authorization: `Bearer ${session.token}`, "X-Device-Key": session.device_key };
  const me = await (await request.get("/api/me", { headers })).json();
  test.skip(me.capabilities.voice !== true, "SFU transport not configured in this backend binary");
  const invitation = await (await request.post("/api/invites", { headers, data: { email: "fixture@example.test", expires_in_seconds: 3600 } })).json();
  expect((await request.post("/api/invites/accept", { data: { token: invitation.token, username: "stage_erin", password, device_name: "stage fixture" } })).ok()).toBeTruthy();
  const contexts: BrowserContext[] = [];
  try {
    for (const username of ["owner", "stage_erin"]) {
      const context = await browser.newContext({ permissions: ["camera", "microphone"] });
      contexts.push(context);
      const page = await context.newPage();
      await page.goto("/");
      await fillSignIn(page, username, password);
      await logInButton(page).click();
      await expect(page.getByTestId("screen-composer")).toBeVisible({ timeout: 30000 });
      await expect(page.locator(".hc-header").getByRole("button", { name: "Sidebar", exact: true })).toBeVisible();
    }
    const [host, guest] = contexts.map(context => context.pages()[0]);
    for (const page of [host, guest]) {
      const bar = page.getByTestId("call-bar");
      await joinLounge(page);
      await expect(bar).toHaveAttribute("data-phase", "live", { timeout: 30000 });
    }
    // The stage is the center; the composer and the message list moved to the right column's Chat tab.
    await expect(host.locator(".hc-center [data-testid=call-stage]")).toBeVisible();
    await expect(host.locator(".hc-center [data-testid=screen-composer]")).toHaveCount(0);
    await expect(host.getByRole("tab", { name: "Chat", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(host.locator(".hc-center [data-testid=call-tile]")).toHaveCount(2, { timeout: 15000 });
    await expect(host.locator(".hc-center [data-testid=call-bar]")).toBeVisible();
    // A camera-off participant shows an avatar; turning the camera on shows the picture.
    const guestTile = host.locator(".hc-center [data-testid=call-tile]").filter({ hasText: "stage_erin" });
    await expect(guestTile).not.toHaveAttribute("data-picture", "");
    await guest.getByTestId("call-bar").getByRole("button", { name: "Camera on", exact: true }).click();
    await expect(guestTile).toHaveAttribute("data-picture", "", { timeout: 30000 });
    await expect(host.locator("[data-testid=remote-media]").first()).toBeAttached();
    // Chat from the side tab reaches the other participant's side tab.
    const text = `stage hello ${Date.now()}`;
    await host.locator(".hc-right textarea").fill(text);
    await host.locator(".hc-right textarea").press("Enter");
    await expect(host.locator(".hc-right").getByText(text)).toBeVisible();
    await expect(guest.locator(".hc-right").getByText(text)).toBeVisible({ timeout: 15000 });
    // Pin spotlights a tile; unpin returns to the grid.
    await guestTile.getByRole("button", { name: /^Focus / }).click();
    await expect(host.locator(".hc-stage__spot")).toBeVisible();
    await host.locator(".hc-stage__spot").getByRole("button", { name: /^Stop focusing / }).click();
    await expect(host.locator(".hc-stage__spot")).toHaveCount(0);
    // Leaving restores the normal layout.
    await leaveVoice(host);
    await expect(host.locator(".hc-center [data-testid=screen-composer]")).toBeVisible();
    await expect(host.getByRole("tab", { name: "Chat", exact: true })).toHaveCount(0);
    // ...and returns to the previous chat instead of the idle Lounge (0.4.2).
    await expect(host.locator(".hc-header h1")).not.toHaveText("Lounge");
    await expect(host.locator(".hc-stage.is-full")).toHaveCount(0);
  } finally {
    await closeVoiceContexts(contexts);
  }
});

test("call stage on a phone: stage is the screen, chat opens as the sheet", async ({ browser, request }) => {
  test.setTimeout(120000);
  const setup = await request.post("/api/setup", {
    data: { setup_token: "test-setup-token-at-least-32-characters", username: "owner", password, device_name: "phone stage fixture" },
  });
  expect([200, 201, 409]).toContain(setup.status());
  const context = await browser.newContext({ permissions: ["camera", "microphone"], viewport: { width: 390, height: 800 } });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await fillSignIn(page, "owner", password);
    await logInButton(page).click();
    await expect(page.getByTestId("screen-composer")).toBeVisible();
    await expect(page.locator(".hc-header").getByRole("button", { name: "Sidebar", exact: true })).toBeVisible();
    await openMenu(page);
    const bar = page.getByTestId("call-bar");
    await joinLounge(page);
    await expect(bar).toHaveAttribute("data-phase", "live", { timeout: 30000 });
    await expect(page.locator(".hc-center [data-testid=call-stage]")).toBeVisible();
    await expect(page.locator(".hc-center [data-testid=screen-composer]")).toHaveCount(0);
    await openSidebarTab(page, "Chat");
    await expect(page.locator(".hc-right [data-testid=screen-composer]")).toBeVisible();
    await expect(page.getByRole("tab", { name: "Chat", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.locator(".hc-right").getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.locator(".hc-shell")).not.toHaveAttribute("data-sheet");
    await expect(page.locator(".hc-right [data-testid=screen-composer]")).toBeHidden();
    await leaveVoice(page);
    await expect(page.locator(".hc-center [data-testid=screen-composer]")).toBeVisible();
  } finally {
    await closeVoiceContexts([context]);
  }
});

test("screen share presets, share audio as its own track, and a separate volume for it", async ({ browser, request }) => {
  test.setTimeout(150000);
  let owner = await request.post("/api/setup", {
    data: { setup_token: "test-setup-token-at-least-32-characters", username: "owner", password, device_name: "share fixture" },
  });
  if (owner.status() === 409) owner = await request.post("/api/login", { data: { username: "owner", password, device_name: "share fixture" } });
  expect(owner.ok()).toBeTruthy();
  const session = await owner.json();
  const headers = { Authorization: `Bearer ${session.token}`, "X-Device-Key": session.device_key };
  const me = await (await request.get("/api/me", { headers })).json();
  test.skip(me.capabilities.voice !== true, "SFU transport not configured in this backend binary");
  const invitation = await (await request.post("/api/invites", { headers, data: { email: "fixture@example.test", expires_in_seconds: 3600 } })).json();
  expect((await request.post("/api/invites/accept", { data: { token: invitation.token, username: "share_gina", password, device_name: "share fixture" } })).ok()).toBeTruthy();
  const contexts: BrowserContext[] = [];
  try {
    for (const username of ["owner", "share_gina"]) {
      const context = await browser.newContext({ permissions: ["camera", "microphone"] });
      contexts.push(context);
      await context.addInitScript(() => {
        const Base = window.RTCPeerConnection;
        const peers: RTCPeerConnection[] = [];
        Object.assign(window, { testPeers: peers });
        window.RTCPeerConnection = class extends Base {
          constructor(configuration?: RTCConfiguration) { super(configuration); peers.push(this); }
        };
      });
      const page = await context.newPage();
      await page.goto("/");
      await fillSignIn(page, username, password);
      await logInButton(page).click();
      await expect(page.getByTestId("screen-composer")).toBeVisible({ timeout: 30000 });
      await expect(page.locator(".hc-header").getByRole("button", { name: "Sidebar", exact: true })).toBeVisible();
    }
    const [sharer, viewer] = contexts.map(context => context.pages()[0]);
    for (const page of [sharer, viewer]) {
      await joinLounge(page);
      await expect(page.getByTestId("call-bar")).toHaveAttribute("data-phase", "live", { timeout: 30000 });
    }

    // The preset picker: three choices, a line that says what each is for, and the choice is remembered.
    const bar = sharer.getByTestId("call-bar");
    await openShareQuality(sharer);
    const picker = sharer.getByTestId("share-quality");
    await expect(picker.getByRole("radio")).toHaveCount(3);
    await expect(picker.getByRole("radio", { name: "Smooth" })).toBeChecked();
    await picker.getByText("Sharp", { exact: true }).click();
    await expect(sharer.getByTestId("share-quality-hint")).toContainText("Documents and code");
    expect(await sharer.evaluate(() => localStorage.getItem("hc.shareQuality"))).toBe("sharp");
    await picker.getByRole("button", { name: "Done", exact: true }).click();
    await sharer.keyboard.press("Escape");
    await expect(picker).toBeHidden();

    // Screen capture. Chromium's own fake capture is tried first; if this build has none that works headless,
    // a synthetic one stands in: a 1280x720 canvas at 30 fps and a 440 Hz tone.
    const source = await sharer.evaluate(async () => {
      const synthetic = () => {
        const canvas = document.createElement("canvas");
        canvas.width = 1280; canvas.height = 720;
        const context = canvas.getContext("2d")!;
        let tick = 0;
        const timer = setInterval(() => {
          tick++;
          context.fillStyle = "#103060"; context.fillRect(0, 0, 1280, 720);
          context.fillStyle = "#f0f0f0"; context.font = "48px monospace";
          for (let line = 0; line < 12; line++) context.fillText(`line ${line} of the document ${tick}`, 40 + (tick % 40), 60 + line * 52);
        }, 1000 / 30);
        const audio = new AudioContext();
        const oscillator = audio.createOscillator();
        oscillator.frequency.value = 440;
        const destination = audio.createMediaStreamDestination();
        oscillator.connect(destination);
        oscillator.start();
        const stream = canvas.captureStream(30);
        stream.addTrack(destination.stream.getAudioTracks()[0]);
        (window as unknown as { testScreenStop: () => void }).testScreenStop = () => { clearInterval(timer); oscillator.stop(); for (const t of stream.getTracks()) { t.stop(); t.dispatchEvent(new Event("ended")); } };
        return stream;
      };
      const native = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      let used = "chromium-fake";
      let nativeAudio = false;
      try {
        const probe = await native({ video: true, audio: true });
        nativeAudio = probe.getAudioTracks().length > 0;
        for (const t of probe.getTracks()) t.stop();
      } catch { used = "synthetic"; }
      // Chromium's fake capture has a picture but no tone; the share-audio check needs a tone, so a missing one also falls back.
      if (used === "chromium-fake" && !nativeAudio) used = "synthetic (fake capture has no audio)";
      if (used !== "chromium-fake") navigator.mediaDevices.getDisplayMedia = async () => synthetic();
      return { used, nativeAudio };
    });

    await bar.getByRole("button", { name: "Share screen", exact: true }).click();
    await expect(bar.getByRole("button", { name: "Stop sharing", exact: true })).toBeVisible({ timeout: 15000 });

    const outgoing = () => sharer.evaluate(async () => {
      const peer = (window as unknown as { testPeers: RTCPeerConnection[] }).testPeers.at(-1)!;
      const senders = peer.getSenders().filter(s => s.track);
      const video = senders.find(s => s.track!.kind === "video")!;
      const audio = senders.filter(s => s.track!.kind === "audio");
      const parameters = video.getParameters() as RTCRtpSendParameters & { degradationPreference?: string };
      return {
        hint: video.track!.contentHint, degradation: parameters.degradationPreference, maxBitrate: parameters.encodings[0].maxBitrate,
        audioSenders: audio.length, audioTrackIds: audio.map(s => s.track!.id),
      };
    });
    const sharp = await outgoing();
    expect(sharp).toMatchObject({ hint: "detail", degradation: "maintain-resolution", maxBitrate: 5_000_000 });
    // Two audio senders carry a track: the microphone, and the screen's sound when the capture has one.
    if (source.used.startsWith("synthetic") || source.nativeAudio) expect(sharp.audioSenders).toBe(2);

    // Changing the preset during the share applies at once.
    await openShareQuality(sharer);
    await sharer.getByTestId("share-quality").getByText("Smooth", { exact: true }).click();
    await expect.poll(async () => (await outgoing()).degradation).toBe("maintain-framerate");
    expect(await outgoing()).toMatchObject({ hint: "motion", maxBitrate: 2_500_000 });
    await sharer.getByTestId("share-quality").getByText("Source", { exact: true }).click();
    await expect.poll(async () => (await outgoing()).maxBitrate).toBe(8_000_000);
    await sharer.getByTestId("share-quality").getByRole("button", { name: "Done", exact: true }).click();
    await sharer.keyboard.press("Escape");

    // The viewer gets a picture and, separately, the screen's sound.
    const received = () => viewer.evaluate(async () => {
      const peer = (window as unknown as { testPeers: RTCPeerConnection[] }).testPeers.at(-1)!;
      const rows: Record<string, unknown>[] = [];
      for (const stat of (await peer.getStats()).values()) {
        const s = stat as unknown as Record<string, number | string>;
        if (s.type === "inbound-rtp") rows.push({ kind: s.kind, packets: s.packetsReceived, width: s.frameWidth, height: s.frameHeight, fps: s.framesPerSecond, decoded: s.framesDecoded, mid: s.mid });
      }
      return rows;
    });
    await expect.poll(async () => (await received()).filter(r => r.kind === "video" && Number(r.decoded) > 30 && Number(r.width) > 0).length, { timeout: 30000 }).toBeGreaterThanOrEqual(1);
    const hasSound = source.used.startsWith("synthetic") || source.nativeAudio;
    if (hasSound) {
      // voice from the sharer, plus the share audio, both with packets (the viewer's own microphone is outbound).
      await expect.poll(async () => (await received()).filter(r => r.kind === "audio" && Number(r.packets) > 0).length, { timeout: 30000 }).toBeGreaterThanOrEqual(2);
      const sharerTile = viewer.locator(".hc-tile--stream").filter({ hasText: "owner's screen" });
      const personTile = viewer.locator("[data-testid=call-tile]:not(.hc-tile--stream)").filter({ hasText: "owner" });
      await expect(sharerTile).toHaveCount(1);
      await expect(sharerTile.locator('video[data-media-kind="video"]')).toHaveCount(1);
      await expect(sharerTile.locator('video[data-share][data-media-kind="audio"]')).toHaveCount(1);
      await expect(personTile.locator('video[data-media-kind="audio"]:not([data-share])')).not.toHaveCount(0);
      // The slider changes the screen's sound and leaves the voice alone.
      const slider = sharerTile.getByTestId("share-volume");
      await slider.fill("30");
      await expect.poll(() => sharerTile.locator('video[data-share][data-media-kind="audio"]').evaluate((v: HTMLVideoElement) => v.volume)).toBeCloseTo(0.3, 1);
      expect(await personTile.locator('video[data-media-kind="audio"]:not([data-share])').evaluateAll((all: HTMLVideoElement[]) => all.map(v => v.volume))).toEqual(
        Array(await personTile.locator('video[data-media-kind="audio"]:not([data-share])').count()).fill(1));
    }
    // Measured: resolution and frame rate the viewer decodes, at the Source preset.
    await viewer.waitForTimeout(4000);
    const numbers = (await received()).filter(r => r.kind === "video" && Number(r.width) > 0);
    expect(numbers.length).toBeGreaterThanOrEqual(1);
    const picture = numbers[0];
    console.log(`share quality measured at Source: ${picture.width}x${picture.height} at ${picture.fps} fps (capture: ${source.used})`);
    expect(Number(picture.width)).toBeGreaterThanOrEqual(640);
    expect(Number(picture.fps)).toBeGreaterThan(5);
    // The same measurement at the other two presets, a few seconds after each is applied live.
    const perPreset: Record<string, unknown> = { source: picture };
    for (const name of ["Sharp", "Smooth"]) {
      await openShareQuality(sharer);
      await sharer.getByTestId("share-quality").getByText(name, { exact: true }).click();
      await sharer.getByTestId("share-quality").getByRole("button", { name: "Done", exact: true }).click();
    await sharer.keyboard.press("Escape");
      await viewer.waitForTimeout(6000);
      const row = (await received()).filter(r => r.kind === "video" && Number(r.width) > 0)[0];
      perPreset[name.toLowerCase()] = row;
      console.log(`share quality measured at ${name}: ${row.width}x${row.height} at ${row.fps} fps`);
    }
    await writeFile(test.info().outputPath("client-share-quality.json"), JSON.stringify({ note: "Viewer inbound-rtp video from getStats per preset, applied live during one share, localhost SFU", capture: source, perPreset, audio: (await received()).filter(r => r.kind === "audio") }, null, 2));

    // Muting the microphone does not silence the share.
    if (hasSound) {
      await bar.getByRole("button", { name: "Mute", exact: true }).click();
      expect((await outgoing()).audioSenders).toBe(2);
      await bar.getByRole("button", { name: "Unmute", exact: true }).click();
    }

    // Stopping: the button goes back, the preset is cleared from the sender.
    await sharer.evaluate(() => (window as unknown as { testScreenStop?: () => void }).testScreenStop?.());
    if (!source.used.startsWith("synthetic")) await bar.getByRole("button", { name: "Stop sharing", exact: true }).click();
    await expect(bar.getByRole("button", { name: "Share screen", exact: true })).toBeVisible({ timeout: 15000 });
  } finally {
    await closeVoiceContexts(contexts);
  }
});

test("video orientation is not negotiated on the publish leg, and the subscribe leg is recorded", async ({ browser, request }) => {
  test.setTimeout(90000);
  let owner = await request.post("/api/setup", {
    data: { setup_token: "test-setup-token-at-least-32-characters", username: "owner", password, device_name: "rotation fixture" },
  });
  if (owner.status() === 409) owner = await request.post("/api/login", { data: { username: "owner", password, device_name: "rotation fixture" } });
  expect(owner.ok()).toBeTruthy();
  const session = await owner.json();
  const headers = { Authorization: `Bearer ${session.token}`, "X-Device-Key": session.device_key };
  const me = await (await request.get("/api/me", { headers })).json();
  test.skip(me.capabilities.voice !== true, "SFU transport not configured in this backend binary");
  const invitation = await (await request.post("/api/invites", { headers, data: { email: "fixture@example.test", expires_in_seconds: 3600 } })).json();
  expect((await request.post("/api/invites/accept", { data: { token: invitation.token, username: "rotate_hana", password, device_name: "rotation fixture" } })).ok()).toBeTruthy();
  const contexts: BrowserContext[] = [];
  try {
    for (const username of ["owner", "rotate_hana"]) {
      const context = await browser.newContext({ permissions: ["camera", "microphone"] });
      contexts.push(context);
      await context.addInitScript(() => {
        const Base = window.RTCPeerConnection;
        const log: { step: string; type: string; sdp: string }[] = [];
        Object.assign(window, { sdpLog: log });
        window.RTCPeerConnection = class extends Base {
          override async setLocalDescription(description?: RTCLocalSessionDescriptionInit) {
            await super.setLocalDescription(description);
            log.push({ step: "local", type: this.localDescription!.type, sdp: this.localDescription!.sdp });
          }
          override async setRemoteDescription(description: RTCSessionDescriptionInit) {
            await super.setRemoteDescription(description);
            log.push({ step: "remote", type: description.type, sdp: description.sdp ?? "" });
          }
        };
      });
      const page = await context.newPage();
      await page.goto("/");
      await fillSignIn(page, username, password);
      await logInButton(page).click();
      await expect(page.getByTestId("screen-composer")).toBeVisible({ timeout: 30000 });
      await expect(page.locator(".hc-header").getByRole("button", { name: "Sidebar", exact: true })).toBeVisible();
    }
    const [publisher, viewer] = contexts.map(context => context.pages()[0]);
    await joinLounge(publisher);
    await expect(publisher.getByTestId("call-bar")).toHaveAttribute("data-phase", "live", { timeout: 30000 });
    await joinLounge(viewer);
    await expect(viewer.getByTestId("call-bar")).toHaveAttribute("data-phase", "live", { timeout: 30000 });
    await publisher.getByTestId("call-bar").getByRole("button", { name: "Camera on", exact: true }).click();
    await expect(viewer.locator("[data-testid=call-tile][data-picture]")).toHaveCount(1, { timeout: 30000 });
    // The viewer's picture is upright and landscape (the fake camera is 640x480); the sdp log is what the spike needs.
    const orientation = "urn:3gpp:video-orientation";
    const videoSection = (sdp: string) => sdp.split(/\r?\nm=/).filter(section => section.startsWith("video")).map(section => section.split(/\r?\n/).filter(line => line.startsWith("a=extmap:") || line.startsWith("m=") || line.startsWith("a=mid:")));
    const dump = async (page: typeof publisher) => (await page.evaluate(() => (window as unknown as { sdpLog: { step: string; type: string; sdp: string }[] }).sdpLog)).map(item => ({ ...item, video: videoSection(item.sdp) }));
    const publish = await dump(publisher);
    const subscribe = await dump(viewer);
    await writeFile(test.info().outputPath("client-video-extmap.json"), JSON.stringify({ publish, subscribe }, null, 2));
    const offer = publish.find(item => item.step === "local" && item.type === "offer")!;
    const answer = publish.find(item => item.step === "remote" && item.type === "answer")!;
    console.log("publish offer video extmaps", JSON.stringify(offer.video));
    console.log("publish answer video extmaps", JSON.stringify(answer.video));
    // The browser offers it; the answer must not accept it, so the phone rotates the pixels itself.
    expect(offer.sdp).toContain(orientation);
    expect(answer.sdp).not.toContain(orientation);
    // And no server offer to a viewer carries it either, whichever way it is negotiated.
    for (const item of subscribe.filter(entry => entry.step === "remote" && entry.type === "offer")) expect(item.sdp).not.toContain(orientation);
  } finally {
    await closeVoiceContexts(contexts);
  }
});

test("joins and shows a warning when a saved device is missing",async ({ browser, request }) => {
  const setup = await request.post("/api/setup", {
    data: { setup_token: "test-setup-token-at-least-32-characters", username: "owner", password, device_name: "missing device fixture" },
  });
  expect([200, 201, 409]).toContain(setup.status());
  const context = await browser.newContext({ permissions: ["camera", "microphone"] });
  try {
    // A saved microphone that is no longer plugged in: listed once, rejected by capture.
    await context.addInitScript(() => {
      const list = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
      navigator.mediaDevices.enumerateDevices = async () => [
        ...(await list()),
        { deviceId: "does-not-exist", kind: "audioinput", label: "Unplugged microphone", groupId: "gone", toJSON: () => ({}) } as MediaDeviceInfo,
      ];
    });
    const page = await context.newPage();
    await page.goto("/");
    await fillSignIn(page, "owner", password);
    await logInButton(page).click();
    await expect(page.getByTestId("screen-composer")).toBeVisible({ timeout: 30000 });
    await expect(page.locator(".hc-header").getByRole("button", { name: "Sidebar", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByTestId("screen-settings");
    await settings.getByRole("button", { name: "Audio and video", exact: true }).click();
    await settings.getByLabel("Microphone").selectOption("does-not-exist");
    await settings.getByRole("button", { name: "Close", exact: true }).click();
    const bar = page.getByTestId("call-bar");
    await joinLounge(page);
    await expect(bar).toHaveAttribute("data-phase", "live", { timeout: 30000 });
    await expect(page.getByText("Call failed")).toHaveCount(0);
    const warning = page.getByTestId("call-stage").getByRole("alert").filter({ hasText: "Using the default device" });
    await expect(warning).toBeVisible();
    await warning.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(warning).toHaveCount(0);
  } finally {
    await closeVoiceContexts([context]);
  }
});
