# Application map: T3 Code (AdiPatel095 fork)

Purpose: T3 Code, a GUI for coding agents. A Node WebSocket server (`t3`) wraps provider CLIs and agents and serves the web, desktop and mobile clients. This fork adds panel chats (several models debate a topic) and the `t3_panel` agent tool.

- Toolchain: Node 26.13.1 (`~/.local/node26/node-v26.13.1-linux-x64/bin` on the Linux box), pnpm 12.14.0, `vp` (vite-plus) from `node_modules/.bin`. Each shell: `export PATH=$HOME/.local/node26/node-v26.13.1-linux-x64/bin:$PWD/node_modules/.bin:$PATH`.
- Install: `vp i`. Dev: `vp run dev` (see `docs/operations/00_development.md`; never point a dev server at `~/.t3/userdata`).
- Test: `vp test run <files>` (`-t "<name>"` for one case). Typecheck: `vp run typecheck` in a package (`effect-tsgo tsrs --noEmit`). Before pushing: `vp run check:changed`. No repo-wide checks unless asked.
- Fork build for the Linux box (`~/t3-panel-build/build-<version>.sh`): `APP_VERSION=<v> vp run --filter t3 build` (server + web client into `apps/server/dist`), then `APP_VERSION=<v> node apps/server/scripts/cli.ts build-exe` (single binary `apps/server/dist-exe/t3`; needs Node 26.13.1). Stage = the official `t3-<v>-linux-x64.tar.gz` release archive (its `lib/`, `node_modules/`, `resource-monitor/`) with our `t3` and `client/` (without `*.map`) swapped in, plus `.install-complete` containing `<v>`. Smoke-test with `t3 serve --base-dir <tmp> --port <p> --host 127.0.0.1 --no-browser`. Install with `~/t3-panel-build/install-<v>.sh`: waits until no run is active, copies the stage to `~/.t3/runtime/versions/<v>`, sets `activeVersion` in `~/.t3/runtime/service-state.json` and the `ExecStart` path in `~/.config/systemd/user/t3code.service`, restarts, and restores both from `~/.t3/runtime-backup/pre-<v>/` if T3 Connect does not come up.
- Fork build for the Mac app: `APP_VERSION=<v> node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64 --build-version <v>` with Node 26.13.1 and `~/.cargo/bin` on `PATH` (resource monitor). Output `release/T3-Code-<v>-arm64.dmg`: ad-hoc signed, same bundle id as the official app, no `app-update.yml` (never auto-updates). `.env.local` (git-ignored) must carry the four public Connect values from `.env.example` or the tunnel never starts.
- Rules for agents: `AGENTS.md` (read first). Area docs: `docs/internals/` (table in `AGENTS.md`).

Last verified: 2026-12-07 (branch `panel-chat-0.1.14`: panel chat v2 merged with upstream v0.1.14)

## Layout

| Path                                                                                            | Responsibility                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`                                                                                   | `t3` server: WebSocket RPC (`src/ws.ts`), HTTP (`src/http.ts`), event-sourced orchestration (`src/orchestration-v2/`), provider adapters, MCP server for agents (`src/mcp/`), checkpoints, git, terminals, scheduled tasks, workflows, T3 Connect relay (`src/relay/`). |
| `apps/web`                                                                                      | React/Vite client. Chat UI in `src/components/chat/`, routes in `src/routes/`, state in `src/state/`, translations in `src/i18n/translations/`. Served by `t3` and bundled into desktop.                                                                                |
| `apps/desktop`                                                                                  | Electron shell (`src/main.ts`, `src/preload.ts`); bundles the server and web client.                                                                                                                                                                                    |
| `apps/mobile`                                                                                   | React Native app (iOS/Android); thread UI in `src/features/threads/`. Store builds are official upstream, not this fork.                                                                                                                                                |
| `apps/marketing`                                                                                | Marketing site.                                                                                                                                                                                                                                                         |
| `packages/contracts`                                                                            | Effect Schema wire contracts (orchestration v2 commands/events/projections in `src/orchestrationV2.ts`, MCP tool schemas in `src/orchestratorMcp.ts`). Old events must stay decodable.                                                                                  |
| `packages/shared`                                                                               | Shared runtime helpers, subpath exports, no barrel (for example `@t3tools/shared/panelChat`).                                                                                                                                                                           |
| `packages/client-runtime`                                                                       | Connection and domain state shared by web and mobile (`src/state/`, `src/panelChat.ts`, work-log presentation).                                                                                                                                                         |
| `packages/provider-*`                                                                           | Provider protocols behind adapters (ACP, OpenCode, Cursor, Grok, Kiro, Pi, Muse, fx). Claude and Codex adapters live in `apps/server/src/orchestration-v2/Adapters/`.                                                                                                   |
| `packages/source-control-*`, `packages/secret-provider-*`, `packages/ssh`, `packages/tailscale` | Forge, secret store and remote-access integrations.                                                                                                                                                                                                                     |
| `native/resource-monitor`                                                                       | Rust helper; reused prebuilt from the installed app when `cargo` is missing.                                                                                                                                                                                            |
| `scripts/`                                                                                      | Dev runner, release/build scripts (`build-cli-archive.ts`, `build-desktop-artifact.ts`), checks, scenarios, metrics.                                                                                                                                                    |
| `evals/`                                                                                        | Model-behavior evals for model-facing text (tool descriptions, instructions); see `evals/README.md`.                                                                                                                                                                    |
| `docs/`                                                                                         | `internals/` (architecture decisions), `user/` (product docs), `operations/` (runbooks).                                                                                                                                                                                |
| `.repos/`                                                                                       | Vendored read-only references (Effect source). Never edit or import.                                                                                                                                                                                                    |

## Entry points

- Server CLI: `apps/server/src/bin.ts` → `binMain.ts` / `binCli.ts`; `t3 serve` starts `src/server.ts` (layers, RPC, HTTP, MCP).
- Server build tooling: `apps/server/scripts/cli.ts` (`build-exe`).
- Web: `apps/web/src/main.tsx` → `AppRoot.tsx`, router `src/router.ts` / `src/routes/`.
- Desktop: `apps/desktop/src/main.ts`. Mobile: `apps/mobile/src/App.tsx`.
- Background reactors started with the server: `orchestration-v2/EffectWorker.ts`, `orchestration-v2/panel/PanelTurnReactor.ts`, scheduled tasks (`src/scheduledTasks/`), workflows (`src/workflows/`).

## Key flows

**Message → provider turn**: client RPC (`ws.ts`) → `orchestration-v2/ThreadMessageIntake.ts` → `Orchestrator.ts` `dispatchMessage` (decides run, provider thread, session; events only, no I/O) → `EventSink.ts` (events + projections + outbox in one transaction) → `EffectWorker.ts` → `ProviderTurnStartService.ts` (opens/resumes the provider session, builds the provider message, starts the turn) → adapter (`Adapters/ClaudeAdapterV2.ts`, `Adapters/CodexAdapterV2.ts`, `packages/provider-*`) → `ProviderEventIngestor.ts` → `ProjectionStore.ts`.

**Runtime policy**: `RuntimePolicy.ts` resolves sandbox, approval and runtime mode per turn (`withPanelPolicy` for panel threads); adapters map it to provider settings.

**Agent tools (MCP)**: `apps/server/src/mcp/McpHttpServer.ts` → `OrchestratorMcpService.ts` and toolkits in `src/mcp/toolkits/<area>/{tools,handlers}.ts`; access rules in `McpToolAccess.ts`.

**Panel chat**: see [docs/map/panel-chat.md](docs/map/panel-chat.md). Each participant keeps its provider conversation across turns; official clients read panels from server-written speaker headers and notices (messages with a `panelParticipantId`); a person's plain message to a panel thread becomes a post or a control (`ThreadMessageIntake.ts`).

## Boundaries and contracts

- Wire contracts only in `packages/contracts`; server, web and mobile follow. Retained events must decode after upgrades: add fields as optional.
- Official clients (App Store mobile, app.t3.codes, official desktop) connect to this server and ignore fork-only fields; anything they must show has to be in fields they already render (message text).
- Providers expose capabilities (`getCapabilities().runtimePolicy`), never names, to orchestration.
- The live database `~/.t3/userdata/statev2.sqlite` belongs to the running install: read or copy only.

## Change recipes

- **New orchestration command or event**: schema in `packages/contracts/src/orchestrationV2.ts`; decide in `Orchestrator.ts` (no I/O); project in `ProjectionStore.ts`; client state in `packages/client-runtime/src/state/`; tests next to each file.
- **New MCP tool or action**: schema in `packages/contracts/src/orchestratorMcp.ts`, toolkit in `apps/server/src/mcp/toolkits/<area>/`, service method in a `*Service.ts`; check `apps/server/src/provider/agentContextBudget.json` (tool-list size budget) and `evals/`.
- **User-facing copy**: `apps/{web,mobile}/src/i18n/translations/*.json` (`vp run i18n:generate`, `vp run i18n:check`).
- **Ship to the Linux box**: build + stage + smoke + install as in the header.
- **Take a new upstream release**: branch `panel-chat-<v>` from the last panel branch, `git merge v<v>`, resolve, then `node .github/scripts/set-release-version.cjs <v>` and commit the stamp.

## Invariants and gotchas

- Orchestrator decisions are pure and replayable; side effects run only in the effect worker after commit.
- Never kill processes by name pattern; never start a server against `~/.t3/userdata`; never set `VITE_HTTP_URL`/`VITE_WS_URL` for dev.
- Replacing the running `t3` binary: copy then `mv` (plain `cp` fails with "Text file busy"). Restarting `t3code.service` ends every running agent session on this box, including the one doing the install.
- `AGENTS.md` forbids committing plans; specs for fork features live outside the repo (`~/Programs/CIT/handoff/2026-11-24-or-might-agent-panels/specs/`).
- The fork's version is stamped to the upstream release it merged (0.1.14), so the update prompt stays quiet until the next official release; accepting an official update would replace these builds with ones that have no panel chat (merge the release instead).
- Translations use gt v12 tagged templates (`` gt`…${{ name }}` ``, `msg`, `plural`/`select` with `part`); the old `gt("…{name}", vars)` form no longer type-checks.
- Grok's SDK adapter (upstream v0.1.14) declares no `runtimePolicy.panelChat`, so Grok cannot join panels.
