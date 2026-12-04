# ENVIRONMENT.md — P039 SchemaWitness (T001)

**Measured on the build VM, not assumed.** All values below are real command
output captured during T001 (2026-12-03). Raw logs: `docs/logs/`.

## Snapshot

| Item | Measured value |
|---|---|
| Timestamp (UTC) | 2026-12-03T23:45:49Z (snapshot); install/acceptance runs 23:43–23:46Z |
| OS / kernel | Linux htch-runtime 7.0.0-44-generic #1 SMP PREEMPT_DYNAMIC Fri Nov 6 01:23:31 UTC 2026 x86_64 GNU/Linux |
| Platform / arch | `linux x64` (`node -p "process.platform + ' ' + process.arch"`) |
| Node.js | v24.22.1 |
| npm | 10.9.4 |
| git | 2.43.0 |
| CPU | 4 cores (`nproc`) |
| RAM total | 8,124,608 kB (~8 GB) |
| RAM free at T001 start (23:42) | 159,120 kB (~151 MB free; MemAvailable 972,376 kB) |
| RAM free at snapshot (23:45) | 459,040 kB; MemAvailable 1,731,448 kB — **VM memory is tight; prefer low-parallelism runs** (npm `--no-audit --no-fund`, Vitest `maxWorkers: 2`, Playwright `workers: 1`) |
| Disk (`/home/hatch`) | 150 GB total, 85 GB used, **66 GB free** (57% used), `/dev/mapper/rv` |
| Work directory (absolute) | `/home/hatch/workspace/projects/P039-schema-witness` |
| Playwright | 1.65.2 (`npx playwright --version`) |
| Chromium (Playwright) | **Installed and launch-verified**: `npx playwright install chromium` exit 0 (browser already present in `~/.cache/ms-playwright/`, no download needed); headless launch check OK, Chromium **159.0.8154.6** (`docs/logs/playwright-launch-check.log`). Cache also holds chromium-1228/1248/1254/1255, headless-shell builds, ffmpeg-1011/1013 (pre-existing, from other work — not installed by T001). |

## Locked dependency versions (package-lock.json, lockfileVersion 3)

| Package | Locked version |
|---|---|
| TypeScript | 5.9.3 |
| React / React DOM | 19.3.1 / 19.3.1 |
| Vite | 7.3.8 |
| Ajv (Draft 2020-12) | 8.20.0 |
| Vitest | 3.2.7 |
| Playwright (`@playwright/test`) | 1.65.2 |
| `@vitejs/plugin-react` | 5.2.0 |
| `@types/react` / `@types/react-dom` | 19.3.3 / 19.3.0 |

No major-version upgrades without approval. No paid dependencies.

### Vitest version note

T001 first tried Vitest 4.x (`^4.0.0` → resolved 4.1.12). `npm install`
failed deterministically with an npm/arborist internal error:
`TypeError: Cannot read properties of null (reading 'edgesOut')` in
`build-ideal-tree.js` while resolving Vitest 4.1.12's peer set
(`@vitest/browser-playwright@5.1.2`). This is an npm 10.9.4/arborist bug,
not a project-code problem. Per the task's failure fallback (adjust only the
scaffold), Vitest was pinned to `^3.2.4` → locked **3.2.7**, after which
install succeeded. The failed attempt is preserved in this document's verbatim error text/stack
below (the npm debug log itself was not preserved — npm's log rotation had
already removed it by the time T001 tried to copy it into `docs/logs/`).
Revisiting Vitest 4.x is a later-task decision, not a T001 blocker.

## Acceptance evidence (all exit 0)

| Command | Log | Exit |
|---|---|---|
| `npm install --no-audit --no-fund` (Vitest 3 pin) | `docs/logs/npm-install.log` | 0 (110 packages) |
| `npm ci --no-audit --no-fund` (after `rm -rf node_modules dist`) | `docs/logs/npm-ci.log` | 0 (111 packages) |
| `npm run typecheck` | `docs/logs/typecheck.log` | 0 |
| `npm test -- --run` | `docs/logs/test.log` | 0 (1 file, 1 test — scaffold smoke only) |
| `npm run build` | `docs/logs/build.log` | 0 (27 modules, dist 222.73 kB JS) |
| `npm run verify:release` | `docs/logs/verify-release.log` | 0 — T001-era stub only (printed NOT_IMPLEMENTED); the real verifier landed in T012 — see `docs/logs/t012-verify-release.log` (31 checks passed, 0 failed, mode RELEASE) |
| Post-`npm ci` re-runs of typecheck / test / build | `docs/logs/typecheck-post-ci.log`, `test-post-ci.log`, `build-post-ci.log` | 0 / 0 / 0 |
| `npx playwright install chromium` | `docs/logs/playwright-install-chromium.log` | 0 (already cached) |
| Chromium headless launch check | `docs/logs/playwright-launch-check.log` | 0 (v159.0.8154.6) |

## Platforms NOT measured

Only this Linux VM was measured. No macOS / Windows run was performed in
T001; no platform other than the one above may be claimed as verified.

## npm scripts (IMPLEMENTATION_PLAN.md §7.1, with two later additions)

`dev`, `build` (`tsc -b && vite build && npm run build:cli`), `typecheck` (`tsc --noEmit`),
`test` (`vitest`), `test:unit`, `test:conformance`, `test:repro`,
`test:worker`, `test:cli`, `test:e2e` (`playwright test`),
`verify:release` (`node scripts/verify-release.mjs`). Two additions beyond
§7.1: `build:cli` (T011-03 — `build` runs it so the build emits
`dist/cli/index.js`) and `test:contracts` (the one line T002 was permitted
to add, recorded in `docs/CONTRACTS.md` §10).
