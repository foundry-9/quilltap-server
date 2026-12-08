# Release checklist: Dependency Update

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on commits apply. Runs in a subagent, alone — it rewrites `package.json` files, lockfiles and plugin bundles, so nothing else may be writing. It runs right after the **bugs** step and before the audits, so that every later step — the audits, the tests, the verification gate and the startup test — runs against the versions that will ship.

**Goal:** The release ships on the latest version of every dependency its ranges allow: the root project (which carries the bundled plugins' dependencies), the packages and the CLI.

## Steps

1. Follow [/npm-update-deps](../commands/npm-update-deps.md) from its first step to its last, exactly as written. Its rules on what is and is not bumped are the ones that apply — above all, the hand-published packages (`packages/plugin-types`, `packages/plugin-utils`) are **not** bumped for a dependency update.
2. Prove the update broke nothing. This step is one of the few that runs the full suites, because a failure found later could not be traced back to the update:
   ```bash
   npx tsc
   npm run test:unit
   npm run test:integration
   ```
   A failure here is caused by a dependency that moved. Find which one (`git diff` on the `package.json` and lockfile it lives in), then fix our code if the new version is right and we were relying on old behavior, or hold that one dependency at its previous version and say why. A crashed Jest worker or an ABI error after a native module moved is a finding, not a flake.
3. List what is still behind after the update — the major versions the ranges do not allow:
   ```bash
   npm outdated
   ```
   Report these; do **not** take a new major version in this step. That is a decision for the human, and rarely one for the eve of a release.
4. If a hand-published package's source had to change (step 3 of `/npm-update-deps`), stop there for that package: it is bumped and waiting on the human's `npm publish`, and the **packages** step picks it up. Say so plainly in the report.

## Cautions

- `npm update` in the root replaces files under `node_modules` that a running dev server has loaded. In a worktree or cloud session that is nobody's problem. In the human's own checkout, with their dev server on port 3000, tell them before you start and let them decide when.
- Never stop or restart their dev server yourself.
- A root-owned directory in the npm cache (`EACCES`) needs the human's `sudo chown` — pause and ask; do not work around it.

## Report

The notable version changes (root, CLI); which plugin bundles the rebuild changed and that `npm run build:plugins` ran clean; the result of `npx tsc`, the unit suite and the integration suites (pass/fail counts); any dependency held back, and why; the majors left behind; and either "no package needs publishing" or the package that is waiting on `npm publish`, with its old and new version.
