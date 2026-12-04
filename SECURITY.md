# Security Policy — SchemaWitness (P039)

## Scope

SchemaWitness is a local-first tool. It compares two Draft 2020-12 JSON
Schemas on the user's own machine and never sends schemas, instances,
reports, or any other data anywhere.

## What the tool does not do

- No network access. The CLI never fetches a remote `$ref`, never contacts
  a registry, and never phones home. The Web UI runs entirely in the
  browser; the Dedicated Worker lives only for the lifetime of the page.
- No telemetry, analytics, or crash reporting.
- No persistence of user schemas by default: nothing is written to
  `localStorage`, `IndexedDB`, or any cloud store. The UI keeps schemas
  in memory only. The CLI only reads the files named on its command line
  and only writes the report paths the user asked for (`--out`,
  `--markdown`).
- No credential handling of any kind. There are no accounts, tokens, or
  secrets in the product.

## Input limits (fail closed)

The frozen limits in `src/core/support-profile.ts` (PROJECT_BOOK.md §5.3)
are enforced before any comparison runs:

- Each schema at most 256 KiB; each JSON instance at most 64 KiB.
- Schema/instance depth at most 64; schema nodes at most 10,000.
- One comparison at most 5,000 probes (default 2,000).
- Regular expressions at most 128 characters.
- Only local JSON Pointer `$ref`s; remote `$ref`, `$dynamicRef`, and
  cyclic references are rejected as `UNSUPPORTED`.
- Any keyword, dialect, or construct outside the frozen Draft 2020-12
  subset returns `UNSUPPORTED` instead of a comparison result. An
  unsupported input is never reported as a successful comparison.

## Dependencies

Runtime dependencies are `ajv`, `react`, and `react-dom` (see
`THIRD_PARTY_NOTICES.md` and `release/SBOM.json`). They are pinned by
`package-lock.json`; no dependency is fetched at run time.

## Reporting a vulnerability

This is a research prototype with no hosted service and no security
mailbox. If you find a flaw in the shipped code (for example a way to
make the tool exfiltrate data, or a fail-closed bypass where an
unsupported schema is reported as compared), open an issue against the
public repository with a minimal reproduction using synthetic schemas
only — do not include real customer schemas or real business data.

## Known limitations

- Both sides of a comparison are validated by the same Ajv implementation
  (two isolated instances with identical options). A defect shared by
  both instances cannot be detected by this tool; the project does not
  claim cross-engine validation.
- A `NO_DIFFERENCE_FOUND` result means only that no witness was found in
  the finite probe corpus. It is not a proof about all instances.
- The UI compiles a second pair on the main thread purely to render
  explanation hints (guarded, with a fallback); it does not change the
  comparison result.
