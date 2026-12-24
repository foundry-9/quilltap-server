# Release checklist: Verification Gate (lint / type-check / tests / GitHub Actions)

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, testing and commits apply. Runs in a subagent, after every step that changes code and before the **startup** step. This is the one place the whole walk runs lint, both type-checks, the full unit suite, the integration suites and the Angular app's build and specs together; the coordinator runs it again at the end if anything but docs changed after it.

**Goal:** Lint, both type-checks (`npx tsc` and the test type-check), the full unit suite, the integration suites and the Angular app's build and specs pass on the tree as it now stands, and lint, test and build are passing in GitHub Actions.

## Steps

1. Run the local gates, in this order, and fix every failure whether or not this walk caused it:
   ```bash
   npm run lint
   npx tsc           # type-check; the project uses `npx tsc`, not `npm run build`
   npm run typecheck:tests   # __tests__/ and scripts/ against a baseline that only shrinks
   npm run test:unit
   npm run test:integration
   npm run build:web         # the Angular app's type-check, templates included
   npm run test:web
   ```
   A crashed Jest worker (SIGSEGV) is a finding, not a flake — don't just rerun it.
2. Inspect the workflows so you know what CI actually runs, and run locally anything they run that the commands above do not:
   ```bash
   ls .github/workflows/
   ```
   Run the actual build only if a workflow does and you need to reproduce a build-specific failure: `npm run build:standalone`, then `node scripts/check-standalone-start.mjs` (CI's **Build** and **Start check** jobs). The release workflow starts the tarball it packs too, and publishes nothing to Docker Hub, GitHub or npm unless that passes.
3. Check the latest CI runs on the current branch via the `gh` CLI:
   ```bash
   gh run list --branch "$(git branch --show-current)" --limit 10
   ```
   For any failed/most-recent run, drill in:
   ```bash
   gh run view <run-id>
   gh run view <run-id> --log-failed
   ```
   CI only sees what has been pushed. If the walk's commits are not pushed, say so: the local gates stand in for CI until they are. Never push `main`, `bugfix` or `release`.
4. Fix any failures. Re-run the relevant command until green.

## Report

Give the result of each local gate (for each suite, pass/fail counts) and the status of the latest Actions run. List any failures found and the fixes applied — show failing output rather than papering over it. If CI can only be confirmed after pushing, say so.
