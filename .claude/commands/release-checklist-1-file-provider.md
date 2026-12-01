# Release Checklist 1 — File Provider (no direct filesystem access)

If you have not already done so, read [CLAUDE.md](../../CLAUDE.md) for how to work in this repository.

**Goal (checklist item 1 of 15):** Unless we're implementing an interface or an instance of a generic provider, this app should **never directly access the filesystem** — it should go through our generic file provider.

## Scope

By default, audit only what changed since the last release. Determine the range and scan it:

```bash
LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
echo "Auditing changes since ${LAST_TAG:-<no tag found>}"
git diff --name-only "${LAST_TAG}"..HEAD -- '*.ts' '*.tsx' 2>/dev/null | sort -u
```

If the user passes `all` as an argument, audit the whole `lib/`, `app/`, and `packages/` trees instead.

## Steps

0. Run the ratchet first: `npx jest __tests__/unit/lib/fs-boundary-chokepoint.test.ts`. It fails on any new `fs` importer outside its allowlist, and on any allowlisted file that no longer imports `fs`. A new importer that is a genuine provider or disk infrastructure goes on the allowlist under the right heading; anything else is a violation to refactor. The grep below still catches `path.join` and calls in files that are already allowlisted.
1. Grep the in-scope files for raw filesystem access:
   ```bash
   grep -rnE "require\('fs'\)|from '(node:)?fs'|from '(node:)?fs/promises'|fs\.(readFile|writeFile|mkdir|readdir|unlink|stat|createReadStream|createWriteStream)|path\.join\(" \
     lib app packages --include='*.ts' --include='*.tsx'
   ```
2. For each hit, decide whether it is **legitimate** or a **violation**:
   - **Legitimate:** the file *is* a file-provider implementation/interface, a generic provider instance, migration scripts under `migrations/`, CLI internals under `packages/quilltap/`, build tooling, or tests.
   - **Violation:** feature/business logic reaching for `fs` directly instead of going through the file provider abstraction.
3. Locate the correct abstraction (search for the file-provider/storage interface the codebase uses) and refactor each violation to use it.
4. Add or update a unit test that would have caught the violation where practical.

## Report

List each hit as **OK** (with the reason it's allowed) or **VIOLATION** (with `file:line` and the fix applied). If there are no violations, say so explicitly. Leave the commit to [/commit](commit.md) — see "Commits and branches" in [CLAUDE.md](../../CLAUDE.md): on `main` nothing is committed without an explicit `/commit`; on any other branch (a worktree, a cloud session) commit the fixes to that branch.
