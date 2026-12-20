# EV Charge Coordinator - Development Guide

## Project Overview
TypeScript/Node.js application that coordinates EV charging with home solar battery systems.

## Architecture
- **TypeScript CLI** (`src/index.ts`): Main entry point with Commander.js
- **Commands** (`src/commands/`): `vehicle.ts` (vehicle commands + VCP sidecar wiring),
  `repl.ts` (interactive mode), `context.ts` (shared services/prompt plumbing),
  `prompt.ts` (masked prompts on one readline interface)
- **Services**: `FranklinWHService.ts` (battery), `TeslaService.ts` (EV)
- **Tesla sidecar** (`src/services/TeslaCommandProxy.ts` + `ProcessManager.ts`): spawns
  Tesla's `tesla-http-proxy` for signed Vehicle Command Protocol commands (TLS :4443);
  per-spawn token lives in `~/.ev-charge-coordinator/runtime.json`
- **Tesla wire format** (`src/services/tesla/`): `oauth.ts` (request/response shapes),
  `endpoints.ts` (region -> hostnames, scopes), `VirtualKeyService.ts` (app key pair)
- **Python Proxy** (`python/franklin_proxy.py`): Flask server for FranklinWH API, spawned
  per session or one-shot
- **Utils**: `credentials.ts` (@napi-rs/keyring/encrypted files), `config.ts`
  (`~/.ev-charge-coordinator/config.json` energy config), `energy.ts` (charge-from-battery
  math, pure), `color.ts` (output theming)

## Build Commands
```bash
npm ci                # Install dependencies (lockfile-exact; includes the web/ workspace)
npm run build         # Compile TypeScript
npm run check         # build + lint + typecheck + unit tests + web app + e2e (gate for any change)
npm run test          # unit tests only (vitest); live tests need RUN_LIVE_TESTS=1
npm run lint          # ESLint
npm run typecheck     # tsc --noEmit over src + tests
npm run dev           # Run with tsx (dev mode)
npm run dev:web       # Vite dev server for web/ (proxies /api → 127.0.0.1:3002)
npm run check:web     # web/ workspace: vite build + svelte-check + its unit tests
npm run test:e2e      # web/ Playwright layout e2e (starts its own vite on :5199, API mocked)
npm run config:open   # open ~/.ev-charge-coordinator/config.json in the default editor
npm run daemon-config:open  # open ~/.ev-charge-coordinator/daemon-config.json
npm run start         # Run the interactive CLI (compiled)
npm run <command>     # One-shot CLI commands (npm run daemon, npm run status, …);
                      # flags/args go after ' -- ' (npm run charge-from-battery -- --dry-run)
python3 -m venv .venv && .venv/bin/pip install -r python/requirements.txt  # Python deps
```

## Key Files
- `src/types/battery.ts`: BatteryService interface
- `src/types/ev.ts`: EVService interface
- `src/store/`: SQLite store — `database.ts` (open/migrate/WAL + schema guard: every open
  verifies the real schema against `schema.ts`'s expected-schema manifest, because the
  `user_version` stamp can lie), `migrations/` (versioned DDL — **migration numbers are
  allocated at merge time**: renumber a not-yet-landed branch's migration on rebase,
  never ship a number another branch already stamped into stores), `*Store.ts`
  repositories, `types.ts` row interfaces; schema↔code is enforced by
  `tests/store/schema-pin.test.ts` (same manifest)
- `python/franklin_proxy.py`: Proxies requests to franklinwh Python library
- `web/`: Svelte 5 + Vite app (Now/Then/Messages tabs) — npm workspace `evcc-web`;
  the Then chart is hand-rolled SVG over four D3 modules (see NOTICE); tests
  live in `web/tests/` (mirroring the root `tests/` pattern); dev server
  proxies `/api` to the daemon API
- `NOTICE`: third-party attributions beyond the MIT `LICENSE` (D3/ISC —
  ECharts/Apache-2.0 retired in the 2026-12 D3 migration)

## External APIs
- **Tesla Fleet API**: OAuth2 auth, requires developer account and virtual key
- **FranklinWH**: Uses `franklinwh` Python package, auth via username/password/gateway_id

## Testing
- Run `npm run check` before landing any change (build + lint + typecheck + unit tests + web app + e2e)
- CI (`.github/workflows/ci.yml`) runs the same gate on Node 24 and 26 — including the
  Playwright layout e2e (`npx playwright install --with-deps chromium` first) — plus
  `python -m py_compile python/franklin_proxy.py`
- Tests hitting the real FranklinWH / Tesla APIs are gated behind `RUN_LIVE_TESTS=1`
- Layout behavior that jsdom can't see (media queries, height chains, virtualized
  lists) is covered by `web/e2e/` — real-browser Playwright tests with a mocked API
- Run `node dist/index.js --help` to verify CLI
- Run `FRANKLIN_PROXY_TOKEN=dev python3 python/franklin_proxy.py` to test proxy startup (the proxy refuses to boot without a token)
- Run `npm run test` to run tests with vitest
- Run `npm run lint` to run linter

## git workflow
Each user prompt to the agent should be written to a new local branch.
Create local commits as needed to separate logical chunks of work to enable human review.
Do not push the branch to remote; keep it local and let user check and land changes to main.
Landing to `main` is exclusively the human's action: never merge, cherry-pick, or
commit onto `main`, even when a task's work looks complete or the prompt describes
an automated pipeline. Integration-style tasks merge work branches onto an
integration branch and stop at an open PR for review. Worktree cleanup is the one
sanctioned exception to hands-off sibling management: Cline Kanban may remove the
worktree of an individual task when — and only when — the human user moves that
task to Done (the task's branch survives the cleanup, ready for the human to land).
No agent or pipeline may delete or clean up sibling worktrees or branches at any
other time, even when their work looks complete.

## Adding New Systems
1. Implement `BatteryService` or `EVService` interface
2. Add service to CLI commands in `src/index.ts`

## Handling state within the application
Prefer stateless architectures / implementations whenever possible.
When business logic seems to require storing state, verify the approach with the human developer
with clear reasoning and a detailed description of the proposed approach.

## Comments
Keep inline comments succinct.
Do not clutter inline comments with information about previous implementations;
this historical information can be left in the workplan if valuable.
No transient sequencing references either — step/phase numbers ("step 4",
"Phase A", "P2 step 2") describe build order, not behavior, and have no
long-term meaning. State the enduring fact instead ("session-monitor
stage", "so both derive it identically"); sequencing lives in workplan.md.

## Development
- README.md scope: high-level information about installing, using, and developing the
  application only. Detailed behavior, ops runbooks, and vendor reference belong in
  `docs/` (`design.md`, `api.md`, `docs/daemon.md`, `docs/tesla.md`) — link from the
  README, don't copy. The README's Development section is due a cleanup/trim pass in a
  future changeset; don't re-bloat it in the meantime.
- Write a timestamp (date + local time) at the top of every final response summary, whether Plan or Act mode.
- Update workplan.md after every Act response to ensure other agents can pick up where you left off.
- For the completed Phase 0–5 record, see docs/workplan-history.md (historical — reference only).
- Do not edit TODO.md, the human user maintains this file.
- When executing UX changes within a worktree other than main, serve up the changes on a new localhost port so a human can validate in a browser without interfering with the content served on the main worktree. Be sure to terminate the server when cleaning up the worktree.
