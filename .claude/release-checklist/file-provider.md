# Release checklist: File Provider (no direct filesystem access)

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, audit and fix modes, testing and commits apply.

**Goal:** Unless we're implementing an interface or an instance of a generic provider, this app should **never directly access the filesystem** — it should go through our generic file provider.

## Scope

Files changed since the last release:

```bash
LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
echo "Auditing changes since ${LAST_TAG:-<no tag found>}"
git diff --name-only "${LAST_TAG}"..HEAD -- '*.ts' '*.tsx' 2>/dev/null | sort -u
```

With `--whole-tree`, audit the whole `lib/`, `app/`, and `packages/` trees instead.

## Audit (read-only)

1. Run the ratchet first: `npx jest __tests__/unit/lib/fs-boundary-chokepoint.test.ts`. It fails on any new `fs` importer outside its allowlist, and on any allowlisted file that no longer imports `fs`. The grep below still catches `path.join` and calls in files that are already allowlisted.
2. Grep the in-scope files for raw filesystem access:
   ```bash
   grep -rnE "require\('fs'\)|from '(node:)?fs'|from '(node:)?fs/promises'|fs\.(readFile|writeFile|mkdir|readdir|unlink|stat|createReadStream|createWriteStream)|path\.join\(" \
     lib app packages --include='*.ts' --include='*.tsx'
   ```
3. For each hit, decide whether it is **legitimate** or a **violation**:
   - **Legitimate:** the file *is* a file-provider implementation/interface, a generic provider instance, migration scripts under `migrations/`, CLI internals under `packages/quilltap/`, build tooling, or tests.
   - **Violation:** feature/business logic reaching for `fs` directly instead of going through the file provider abstraction.
4. For each violation, locate the abstraction it should use (the file-provider/storage interface) and name it in the finding.

## Fix

1. Refactor each violation to use the file provider. A new importer that is a genuine provider or disk infrastructure goes on the ratchet's allowlist under the right heading instead.
2. Add or update a unit test that would have caught the violation where practical.
3. Re-run the ratchet test and `npx tsc`.

## Report

List each hit as **OK** (with the reason it's allowed) or **VIOLATION** (with `file:line` and the fix proposed, or applied in fix mode). If there are no violations, say so explicitly.
