# HouseCall

Self-hosted chat, calls and watch-together: a Rust/axum + SQLite server and a React client, wrapped by Tauri 2 for desktop, iOS and Android. Remote: `github.com/strnadchristopher/housecall`. A local checkout may still use the project's old folder name; it is the same repo.

## Find code

Run `code-where "words of the request"` from the repo. Results are hints: read the source before editing. If the command is missing, use ordinary search.

| Area | Owns | Read first |
|---|---|---|
| `server/` | HTTP API, auth, SQLite, integrations | [API](docs/API.md) |
| `crates/` | Calls (`sfu`), encrypted uploads (`media`), shared activity state (`activities`) | [SFU](crates/sfu/README.md), [activities](docs/ACTIVITIES.md) |
| `client/src/` | Web client; everything visual is in `ui/` | [components](docs/design/COMPONENTS.md) |
| `client/src-tauri/` | Desktop and mobile shells, native plugins | [native auth](docs/NATIVE-AUTH.md), [native push](docs/NATIVE-PUSH.md) |
| `portal/`, `website/` | Hosted `/app/` with optional accounts; the public homepage | [portal](portal/README.md), [website](website/DESIGN.md) |
| `infra/vm/` | Shared-browser VM | [VM](docs/apps/VM.md) |
| `patches/` | Vendored GTK/GLib crates with small fixes. Not app code; leave alone | [why](patches/README.md) |

## Build and test

Commands are in [CONTRIBUTING](CONTRIBUTING.md); running locally is in [SETUP](docs/SETUP.md). Run the narrowest check that covers your change.

- Server, client and portal: any Linux host with the packages CONTRIBUTING lists (a missing `pkg-config` breaks the server build). Use Node 22 for the client. `cargo test --workspace` skips `crates/`; `bash scripts/test-server.sh` includes them.
- One server test file: `cargo test -p housecall-server --test invites`.
- E2E: run `cargo build --locked` first, and only one run per machine (fixed ports 3031 and 1420). `npm run e2e` runs only the chat and composer specs; `client/playwright.config.ts` lists the variable for each other spec. Some of those overwrite tracked screenshots.
- macOS and iOS builds need a Mac with Xcode. Android needs the SDK, NDK and JDK 21; see the `android` job in `.github/workflows/ci.yml`.
- Releases and deploys are manual and need the owner's go-ahead. Maintainer agents: load the `desktop-app-release-and-updates` skill.

## Easy to get wrong

- This repo is public. Keep personal names, hostnames and addresses out; run `scripts/check-public-safe.sh` before pushing.
- New client unit tests run only if you add them to `scripts.test` in `client/package.json`.
- A new public route must be added on purpose to the `public` set in `server/tests/route_inventory.rs`.
- UI text goes in `client/src/ui/copy.ts`, colours and sizes in `client/src/ui/tokens/`. Text is labels, states and errors only.
- Never put session tokens, device keys or invite secrets in localStorage, URLs or logs.
- Only one-to-one DMs are end-to-end encrypted ([DM-V1](docs/security/DM-V1.md), [LINK-V1](docs/security/LINK-V1.md)). `docs/security/PROTOCOL.md` is a future design.
- [DECISIONS](docs/DECISIONS.md), [UI-CONTRACT](docs/UI-CONTRACT.md) and [THREAT-MODEL](docs/THREAT-MODEL.md) explain intent but are partly out of date. Where they disagree with the source, the source wins.
