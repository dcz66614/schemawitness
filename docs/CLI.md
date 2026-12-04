# SchemaWitness CLI

Offline command-line interface for SchemaWitness (SPEC 1.0.0, P039-T010).
The CLI compares two Draft 2020-12 JSON Schemas with the same shared
core the UI uses, and writes the same `schema-witness.report/v1`
report as JSON and/or Markdown.

## Target command

```bash
node dist/cli/index.js compare \
  --left examples/original.schema.json \
  --right examples/converted.schema.json \
  --seed 39001 \
  --cases 2000 \
  --out artifacts/report.json
```

## Building

```bash
npm ci
npm run build          # web app + CLI: emits dist/cli/index.js (see below)
```

### Build wiring (FIX-T011-03)

`npm run build` is `tsc -b && vite build && npm run build:cli`, and it
emits `dist/cli/index.js` (+ `dist/core/*.js`) alongside the web
bundle. The CLI step is a separate TypeScript project,
`tsconfig.cli.json`, which extends the root tsconfig with
`"noEmit": false`, `"outDir": "dist"`, `"rootDir": "src"`,
`"include": ["src/cli", "src/core"]` (it also switches
`"allowImportingTsExtensions"` off, since that flag forbids emit —
no CLI/core source imports a `.ts` extension, so nothing changes).
The CLI step runs **last** on purpose: `vite build` empties `dist/`
first, so compiling the CLI before it would delete the output.

`node src/cli/compile.mjs` is retained unchanged as the standalone
fallback: it invokes the same compiler with explicit flags and
produces byte-identical output to `npm run build:cli` (verified in
FIX-T011-03: same SHA-256 for `dist/cli/index.js`). The built-CLI
tests (`tests/cli/cli-built.test.ts`) still self-rebuild through it
when `dist/cli/index.js` is missing or stale, so `npm run test:cli`
stays green on a fresh checkout. Either entry point may be used
after `vite build`; running either one *before* it is pointless,
since the web build empties `dist/`.

Before FIX-T011-03, `npm run build` (`tsc -b && vite build`) did
**not** emit `dist/cli/index.js`: the root tsconfig sets
`"noEmit": true`, so `tsc -b` type-checks only, and the vite config
builds only the web entry (`index.html`), emptying `dist/` first.
`compile.mjs` was then the only way to produce the CLI, and the
UI's Copy-CLI-command affordance advertised a file a plain build
did not create. That gap is closed: a plain `npm run build` now
produces the file the UI advertises.

## Usage

```bash
schema-witness compare --left <path> --right <path> [--seed N] [--cases N]
                       [--out <path>] [--markdown <path>] [--timeout-ms N]
schema-witness --help
schema-witness --version
```

| Option | Meaning | Default |
|---|---|---|
| `--left <path>` | Left schema file (JSON). Required. | — |
| `--right <path>` | Right schema file (JSON). Required. | — |
| `--seed N` | Probe seed. | `39001` |
| `--cases N` | Probe count. The frozen range is 1–5000; a count outside it reports `RESOURCE_LIMIT` (exit 4), as the core defines it. | `2000` |
| `--out <path>` | Write the JSON report (`schema-witness.report/v1`) here. Parent directories are created. Without `--out` the JSON report goes to stdout (and no summary lines are printed, so stdout stays parseable JSON). | stdout |
| `--markdown <path>` | Also write the Markdown rendering of the report here. | — |
| `--timeout-ms N` | Wall-clock budget for the run in ms. A run that exceeds it reports `RESOURCE_LIMIT` (exit 4). | `30000` |

Both `--flag value` and `--flag=value` are accepted. Unknown flags,
positional arguments, duplicates and missing values are invalid
input (exit 2).

## Exit codes (frozen, plan §7.2)

| Exit code | Status | Meaning |
|---:|---|---|
| 0 | `NO_DIFFERENCE_FOUND` | No witness in the finite probe corpus |
| 1 | `DIFFERENCE_FOUND` | At least one minimized witness in the report |
| 2 | `INVALID_SCHEMA` / invalid input | Bad flags, unreadable file, malformed JSON, invalid schema, unwritable output path |
| 3 | `UNSUPPORTED` | A keyword or construct outside the frozen subset |
| 4 | `RESOURCE_LIMIT` | A frozen limit or the time budget was exceeded |
| 5 | `INTERNAL_ERROR` | An unexpected internal failure |

Exit codes come from the frozen `STATUS_EXIT_CODES` table in
`src/core/types.ts` (`exitCodeForStatus`), never from numbers written
in the CLI. A terminal core report (`UNSUPPORTED`, `INVALID_SCHEMA`,
`RESOURCE_LIMIT`) is still written to `--out` / `--markdown` when
those are given, so the evidence is kept; only CLI-level input
failures (unreadable file, malformed JSON, bad flags) have no report
to write.

## What the output looks like

A difference run prints a short summary to stdout and writes the
full report files:

```text
status: DIFFERENCE_FOUND
seed: 39001  requested: 2000  evaluated: 2000  mismatches: 21
witnesses: 21 (first, RIGHT_ONLY): {"id":0}
hint: required at / — 1 related structural change adjacent to this failure path. Related hints, not a causal proof.
report: artifacts/report.json
markdown: artifacts/report.md
```

The hint line comes from the core's `explainWitness`: related
structural changes are clues, not a proof of cause. The report files
themselves carry no hints — the frozen `CompareReport` shape has no
hints field.

## Meaning of NO_DIFFERENCE_FOUND

`NO_DIFFERENCE_FOUND` means only that no probe in the finite corpus
differed between the two schemas. It does **not** prove the two
schemas accept the same instances. The CLI prints the frozen
limitation sentence verbatim on every such run, and every report —
whatever its status — carries the mandatory limitations block. The
CLI never words a no-difference result as a claim about all
instances.

## CLI / UI summary match

The CLI and the UI produce the same report for the same input, seed
and version: the CLI runs the pipeline
`compilePair -> generateProbes -> runDifferential -> minimizeWitness`
on the shared core, chunk for chunk the same way the worker does
(same 100-probe chunks, same merge rules, same 10 s shrink budget),
and the UI runs through that worker. `tests/cli/cli.test.ts`
asserts the CLI report deep-equals the worker's
`executeWorkerRun` report for the book pair at seed 39001 /
2000 cases, and that its summary counts match `compareSchemas`
for the same input.

## Worked examples (all synthetic)

The bundled examples are the book §8.1 worked example plus trivial
synthetic schemas — no real schemas or business data.

| Case | Command | Expected exit |
|---|---|---|
| Difference | `compare --left examples/original.schema.json --right examples/converted.schema.json --seed 39001 --cases 2000 --out artifacts/report.json --markdown artifacts/report.md` | 1 — `DIFFERENCE_FOUND`, 21 mismatches, first minimized witness `{"id":0}` (`RIGHT_ONLY`; the converted schema dropped `role` from `required`). The book's hand-written witness is `{"id":7}`; the generator's representative integer is 1 and the shrinker minimizes it to 0 — same witness shape. |
| No difference | `compare --left examples/same-a.schema.json --right examples/same-b.schema.json --seed 39001 --cases 2000 --out artifacts/report-nodiff.json` | 0 — `NO_DIFFERENCE_FOUND`, 0 mismatches, limitation text present. |
| Unsupported | `compare --left examples/unsupported.schema.json --right examples/plain.schema.json --cases 20 --out artifacts/report-unsupported.json` | 3 — `UNSUPPORTED` (`format` is outside the frozen subset, book §5.2). |
| Invalid JSON | `compare --left examples/invalid-json.schema.json --right examples/original.schema.json` | 2 — malformed JSON, no report written. |
| Invalid schema | `compare --left examples/invalid-schema.schema.json --right examples/original.schema.json --cases 20 --out artifacts/report-invalid-schema.json` | 2 — `INVALID_SCHEMA` report written (`"type": "nope"` fails Ajv compilation). |
| Resource limit (case count) | `compare --left examples/original.schema.json --right examples/converted.schema.json --cases 6000 --out artifacts/report-limit.json` | 4 — `RESOURCE_LIMIT` (`CASE_COUNT`, hard cap 5000). |
| Resource limit (budget) | `... --cases 2000 --timeout-ms 1 --out artifacts/report-timeout.json` | 4 — `RESOURCE_LIMIT` (`TIMEOUT`, 0 probes evaluated). |

Full logs for each run: `docs/logs/t010-cli-evidence-*.log`.

## Offline and privacy

The CLI reads only the two schema paths given on the command line
and writes only the output paths given. It makes no network
requests, resolves no remote `$ref` (the core rejects remote
references as `UNSUPPORTED`), and sends no telemetry.

## Tests

```bash
npm run test:cli    # tests/cli — in-process CLI tests + the real built binary
npm test -- --run   # full suite (404 passed, 1 skipped by design)
```

`tests/cli/cli-built.test.ts` executes `node dist/cli/index.js` as a
child process. It rebuilds the CLI first (via
`src/cli/compile.mjs`) when `dist/cli/index.js` is missing or older
than the CLI/core sources, so `npm run test:cli` stays green on a
fresh checkout; a rebuild is a build of the artifact under test, not
a weakening of any assertion.

## Known limitations

- `npm run build` now produces the CLI entry as well as the web
  bundle (FIX-T011-03); the standalone fallback is
  `node src/cli/compile.mjs` (see the wiring note above).
- The CLI has no interactive cancel: a run in progress can only be
  stopped by its `--timeout-ms` budget (or by killing the process).
  The UI's cancel is a worker feature and does not apply here.
- The CLI evaluates probes synchronously in chunks of 100; a single
  chunk that itself ran far past the deadline would only be noticed
  at the next chunk boundary. In practice a chunk of small probes
  takes milliseconds, and the frozen per-probe instance limits bound
  the work a chunk can do.
