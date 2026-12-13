import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir } from "node:fs/promises";
const apps = process.env.HOUSECALL_TEST_APPS === "1";
const stopPlex =
  (process.env.HOUSECALL_TEST_PLEX === "1" || apps)
    ? await (await import("./plex-fixture.mjs")).startPlexFixture()
    : undefined;
const directory = await mkdtemp(join(tmpdir(), "housecall-e2e-"));
const wantsScanner = process.env.HOUSECALL_TEST_SECURITY === "1" || process.env.HOUSECALL_TEST_REPORTS === "1" || process.env.HOUSECALL_TEST_UPLOAD_VIDEO === "1" || process.env.HOUSECALL_TEST_UPLOADS === "1" || process.env.HOUSECALL_TEST_SNAPS === "1" || process.env.HOUSECALL_TEST_SHOTS === "1" || process.env.HOUSECALL_TEST_PROFILE === "1" || process.env.HOUSECALL_TEST_UIFIX === "1";
// Real ClamAV when its socket exists; otherwise a local INSTREAM stand-in (OK unless EICAR).
let clamdSocket = resolve("../.runtime/scan/clamd.sock");
let stopClamd;
if (wantsScanner && !existsSync(clamdSocket)) {
  clamdSocket = join(directory, "clamd.sock");
  stopClamd = await (await import("./clamd-fixture.mjs")).startClamdFixture(clamdSocket);
}
const binary =
  process.env.HOUSECALL_TEST_BINARY ??
  resolve("../target/debug/housecall-server");
const environment = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(HOUSECALL_|SFU_|PLEX_|GIMME_|GIPHY_|SWITCHBOARD_|PUSH_|APNS_|FCM_|DJ_|SPOTIFY_|YT_DLP_|RESEND_)/.test(key))),
    GIMME_DRY_RUN: "true",
    DJ_ENABLED: "false",
    ...(wantsScanner ? { HOUSECALL_CLAMD_SOCKET: clamdSocket } : {}),
    HOUSECALL_BIND: "127.0.0.1:3031",
    ...(apps || process.env.HOUSECALL_TEST_PLEX === "1" || process.env.HOUSECALL_TEST_PHASE4 === "1" || process.env.HOUSECALL_TEST_VOICE === "1" || process.env.HOUSECALL_TEST_DM_CALLS === "1" || process.env.HOUSECALL_TEST_VOICECHANNELS === "1" || process.env.HOUSECALL_TEST_VOICESHOTS === "1" || process.env.HOUSECALL_TEST_MEDIASHOTS === "1" || process.env.HOUSECALL_TEST_SHELL === "1" || process.env.HOUSECALL_TEST_SHOTS === "1"
      ? { SFU_BIND: "127.0.0.1:50010", SFU_PUBLIC_IP: "127.0.0.1" }
      : {}),
    ...((process.env.HOUSECALL_TEST_PLEX === "1" || apps)
      ? { PLEX_URL: "http://127.0.0.1:3032", PLEX_TOKEN: "fixture-secret" }
      : {}),
    HOUSECALL_ORIGIN: "http://localhost:1420",
    HOUSECALL_PUBLIC_URL: "http://localhost:1420",
    HOUSECALL_DATABASE: join(directory, "database.sqlite"),
    HOUSECALL_MEDIA_DIR: join(directory, "media"),
    HOUSECALL_MEDIA_KEY: "11".repeat(32),
    HOUSECALL_SETUP_TOKEN: "test-setup-token-at-least-32-characters",
};
let stopVm;
let fixturePath;
if (apps && process.platform !== "win32") {
  // Initialize the normal disposable schema first; discover its actual generated Lounge id.
  // No credentials or application state are fabricated or modified in the database.
  // Keep Playwright's final readiness port closed until all app fixtures are ready.
  const bootstrapBind = "127.0.0.1:3033";
  const bootstrap = spawn(binary, [], { stdio: "inherit", env: { ...environment, HOUSECALL_BIND: bootstrapBind } });
  const exited = new Promise(resolve => bootstrap.once("close", resolve));
  let startupError;
  bootstrap.once("error", error => { startupError = error; });
  try {
    const deadline = Date.now() + 15000;
    while (true) {
      try { if ((await fetch(`http://${bootstrapBind}/api/health`)).ok) break; } catch {}
      if (startupError || bootstrap.exitCode !== null || Date.now() > deadline) throw Error("Apps fixture initialization failed");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const { stdout } = await promisify(execFile)("python3", ["-c", "import sqlite3,sys; db=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True); print(db.execute(\"SELECT id FROM channels WHERE kind='voice' AND name='Lounge'\").fetchone()[0])", environment.HOUSECALL_DATABASE]);
    environment.HOUSECALL_VM_CHANNEL_ID = stdout.trim();
  } finally { bootstrap.kill("SIGTERM"); await exited; }
  const vm = await (await import("./vm-fixture.mjs")).startVmFixture(directory);
  Object.assign(environment, vm.env); stopVm = vm.stop;
  fixturePath = resolve(process.env.HOUSECALL_TEST_APPS_FIXTURE ?? "test-results/apps-fixture.json");
  await mkdir(resolve(fixturePath, ".."), { recursive: true });
  await writeFile(fixturePath, JSON.stringify({ directory, channel: environment.HOUSECALL_VM_CHANNEL_ID }));
}
const child = spawn(binary, [], { stdio: "inherit", env: environment });
if (process.env.HOUSECALL_TEST_PID_PATH && child.pid)
  await writeFile(process.env.HOUSECALL_TEST_PID_PATH, String(child.pid));
let cleaning;
function cleanup() {
  return cleaning ??= (async()=>{
    child.kill("SIGTERM");
    if (process.env.HOUSECALL_TEST_PID_PATH) await rm(process.env.HOUSECALL_TEST_PID_PATH, { force: true });
    await stopPlex?.();
    await stopClamd?.();
    await stopVm?.();
    if (fixturePath) await rm(fixturePath, { force: true });
    await rm(directory, { recursive: true, force: true });
  })();
}
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => void cleanup());
child.on("error", async (error) => {
  console.error(`Unable to start backend test fixture: ${error.message}`);
  await cleanup();
  process.exit(1);
});
child.on("exit", async (code) => {
  await cleanup();
  process.exit(code ?? 0);
});
