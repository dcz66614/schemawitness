# npm audit — P039 SchemaWitness (FIX-R1-07)

- Date: 2026-12-04 ~03:34 UTC
- Base commit: be11376 (branch fix-r1-07)
- Environment: node v24.22.1, npm 10.9.4, workdir
  /home/hatch/workspace/projects/P039-schema-witness

## Commands run

1. `npm audit` — exit code 1
2. `npm audit --omit=dev` — exit code 1

## Result: BLOCKED — audit could not run

Both attempts failed identically at the audit endpoint, before any
vulnerability data was returned:

```
npm warn audit 403 Forbidden - POST https://registry.npmjs.org/-/npm/v1/security/audits/quick - policy_denied
{
  detail: 'POST /-/npm/v1/security/audits/quick not permitted by policy',
  error: 'policy_denied',
  policy: 'zz_managed_internal_spaces_package_registries',
  rule: 'POST /-/npm/v1/security/audits/quick'
}
npm error audit endpoint returned an error
```

## Interpretation

- The VM egress policy denies POST to the npm registry audit endpoint
  (`/-/npm/v1/security/audits/quick`); this is an environment block, not
  a project or lockfile problem. No packages were installed, and
  package.json / package-lock.json were not modified.
- No vulnerability counts exist for this run: severity counts are
  unknown, not zero. The dependency audit therefore remains NOT RUN —
  P2-R1-07 is recorded as blocked, not passed.
- To complete the audit, run `npm audit` from a machine whose egress
  permits the npm audit endpoint (or with an approved registry mirror),
  on the same lockfile, and attach that log here.

## Evidence

- docs/logs/npm-audit-2026-12-04.log (full `npm audit` output, exit 1)
- docs/logs/npm-audit-omit-dev-2026-12-04.log (full `--omit=dev` output, exit 1)
