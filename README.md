# SchemaWitness — P039

**PROJECT_ID:** P039 · **SPEC_VERSION:** 1.0.0 · **Status:** `SPEC_FROZEN` (built; frozen review candidate)

SchemaWitness is a local-first differential-testing tool for two Draft 2020-12
JSON Schemas: it runs the same deterministic JSON instances through two
isolated Ajv validators, finds instances accepted on one side and rejected on
the other, shrinks the counterexample, and exports an auditable report
(`schema-witness.report/v1`).

> **Current state: built.** The comparison engine (`src/core`), Dedicated
> Worker (`src/worker`), offline CLI (`src/cli`), and Web UI (`src/ui`) all
> exist in this repository. `NO_DIFFERENCE_FOUND` does not prove the two
> schemas accept the same instances.

## Quick start

```bash
npm ci
npm run typecheck
npm test -- --run
npm run build
npm run dev        # local web UI
```

## Scripts

| Script | Purpose |
|---|---|
| `dev` | Vite dev server |
| `build` | `tsc -b && vite build && npm run build:cli` |
| `typecheck` | `tsc --noEmit` |
| `test` | Vitest (watch) |
| `test:unit` | `vitest run tests/unit` |
| `test:conformance` | `vitest run tests/conformance` |
| `test:repro` | `vitest run tests/regression` |
| `test:worker` | `vitest run tests/worker` |
| `test:cli` | `vitest run tests/cli` |
| `test:e2e` | `playwright test` |
| `verify:release` | `node scripts/verify-release.mjs` — real release verifier (T012): 31 checks in release mode (release files present, SHA-256 recomputation, ZIP↔manifest match, banned entries, REVIEW_INDEX coverage, log `EXIT_CODE: 0` trailers, SBOM, banned-word sweep), exits 1 on any failure; source-tree mode (22 checks) when no `release/` directory exists |
| `build:cli` | `tsc -p tsconfig.cli.json` — compiles the offline CLI to `dist/cli/index.js` (also run as part of `build`; extra script beyond plan §7.1) |
| `test:contracts` | `vitest run tests/unit/types.test.ts tests/unit/support-profile.test.ts` — contract tests only (extra script beyond plan §7.1; the T002-permitted addition, recorded in `docs/CONTRACTS.md` §10) |

Scripts match `IMPLEMENTATION_PLAN.md` §7.1, except `build` additionally
runs `build:cli` (T011-03, so the build emits `dist/cli/index.js`); `build:cli`
and `test:contracts` are extra scripts beyond §7.1.

## Environment

See [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md) for the measured OS / Node /
npm / git / CPU / RAM / disk / browser values from the build VM.

## Product contract

- Spec: `PROJECT_BOOK.md` 1.0.0 (§5 support config, §10 tech stack).
- Plan: `IMPLEMENTATION_PLAN.md` 1.0.0.
- Dialect: Draft 2020-12 only. Default seed `39001`, default 2,000 probes,
  hard cap 5,000. No remote `$ref`, no network fetch, no telemetry.
- Unsupported keywords / dialects / references fail closed to `UNSUPPORTED`
  or `RESOURCE_LIMIT`.

## License

MIT — see [`LICENSE`](LICENSE).
