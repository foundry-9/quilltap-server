# Release checklist: Published Packages & Consistent Installs

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, testing and commits apply. Runs in the coordinator's own session.

**Goal:** If any `packages/` changed, make sure its version was bumped so the release publishes it.

> **Hard stop (CLAUDE.md):** For `packages/` changes, bump the version; both packages publish at release (`release.yml`), so **never `npm publish` by hand**. `packages/plugin-sdk` is bumped by semver; `packages/quilltap` (the CLI) is synced by `scripts/update_version.sh`.
>
> **A package has changed only if what it publishes has changed** — its built `dist/`, or the `package.json` fields a consumer acts on. A dev-dependency, `scripts` or lockfile update is not a package change: no bump. [What counts](../../docs/developer/rules/workflow.md#packages-changes).

## Steps

1. Detect which packages changed since the last release (lockfiles are left out; they change on every dependency update and publish nothing):
   ```bash
   LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
   git diff --name-only "${LAST_TAG}"..HEAD -- 'packages/**' ':(exclude)packages/*/package-lock.json' | sed -E 's#(packages/[^/]+)/.*#\1#' | sort -u
   ```
   A package listed only for its `package.json` has changed only if that diff reaches beyond `devDependencies` and `scripts` — read it (`git diff "${LAST_TAG}"..HEAD -- packages/<name>/package.json`). If it does not, drop the package from the list.
2. For `packages/plugin-sdk`, if it changed:
   - Confirm its `version` in `package.json` was bumped by semver, a new major only with a new `CONTRACT_VERSION` (`sdk-version-major.test.ts`).
   - Check what npm has (`npm view @quilltap/plugin-sdk version`): the release's `publish-plugin-sdk` job publishes the version when it is not there yet. A version already on npm with different contents is a finding: bump again.
   - Confirm the host's lent copy is current (`node scripts/build-plugin-sdk-host-copy.mjs --check`).
3. For `packages/quilltap`: confirm the version bump only; it publishes at release.
4. Run `npx tsc`. The **verify** step, which runs after this one, runs the full suite against the updated dependencies.

## Report

List changed packages, their new versions and whether npm already has them.
