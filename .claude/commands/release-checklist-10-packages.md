# Release Checklist 10 — Published Packages & Consistent Installs

If you have not already done so, read [CLAUDE.md](../../CLAUDE.md) for how to work in this repository.

**Goal (checklist item 10 of 15):** If any `packages/` changed, make sure they're published to npmjs and correctly installed everywhere they're consumed — other packages, plugins, and the root `package.json`.

> **Hard stop (CLAUDE.md):** For `packages/` changes, bump the version, then **stop and ask the human to `npm publish`** — never hand-copy package contents into place. **Exception:** `packages/quilltap` (the CLI) still gets its version bumped but publishes automatically at release, so no manual publish request.
>
> **A package has changed only if what it publishes has changed** — its built `dist/`, or the `package.json` fields a consumer acts on. A dev-dependency, `scripts` or lockfile update is not a package change: no bump, no publish. [What counts](../../docs/developer/rules/workflow.md#packages-changes).

## Steps

1. Detect which packages changed since the last release (lockfiles are left out; they change on every dependency update and publish nothing):
   ```bash
   LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
   git diff --name-only "${LAST_TAG}"..HEAD -- 'packages/**' ':(exclude)packages/*/package-lock.json' | sed -E 's#(packages/[^/]+)/.*#\1#' | sort -u
   ```
   A package listed only for its `package.json` has changed only if that diff reaches beyond `devDependencies` and `scripts` — read it (`git diff "${LAST_TAG}"..HEAD -- packages/<name>/package.json`). If it does not, drop the package from the list.
2. For each changed package (except `packages/quilltap`):
   - Confirm its `version` in `package.json` was bumped.
   - Check whether that version is on npm:
     ```bash
     npm view <package-name> version
     ```
   - If not published, **ask the human to `npm publish`** it. Do not work around a publish failure — fix the npm problem.
3. Once published, verify every consumer references the new version. Find dependents:
   ```bash
   grep -rn "\"<package-name>\"" --include='package.json' . | grep -v node_modules
   ```
   - **Root and plugins:** update the version range and run `npm install`, so the new version is what is installed and, for a plugin, bundled.
   - **Another package** (plugin-utils depends on plugin-types): leave a caret range that already admits the new version alone, and run plain `npm update <package-name>` there so its lockfile picks it up. Raising the floor would change that package's `dependencies` and force a publish of it for nothing. Raise it only when that package's source needs the newer version, or for a new major.
4. For `packages/quilltap`: confirm the version bump only; it auto-publishes at release.
5. Verify: `npx tsc` and `npm run test:unit` still pass with the updated deps.

## Report

List changed packages, their new versions, published-status, and the consumers you updated. Flag anything awaiting a human `npm publish`. Leave the commit to [/commit](commit.md) — see "Commits and branches" in [CLAUDE.md](../../CLAUDE.md): on `main` nothing is committed without an explicit `/commit`; on any other branch (a worktree, a cloud session) commit the fixes to that branch.
