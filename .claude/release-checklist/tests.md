# Release checklist: Test Coverage & Regression Tests

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, testing and commits apply. Runs in a subagent, after the audit fixes have landed, so it also covers the code those fixes changed.

**Goal:** Expand unit-test coverage for any new functionality, and add regression tests that specifically reproduce every bug fixed since the last release (so it can never silently come back).

## Scope

```bash
LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
echo "Reviewing changes since ${LAST_TAG:-<no tag found>}"
# New/changed source files that should have tests
git diff --name-only "${LAST_TAG}"..HEAD -- 'lib/**/*.ts' 'server/**/*.ts' 'web/src/**/*.ts' | grep -vE '__tests__|\.test\.|\.spec\.' | sort -u
# Commits that look like bug fixes (candidates for regression tests)
git log --oneline "${LAST_TAG}"..HEAD | grep -iE 'fix|bug|regress|revert'
```

## Steps

The fixes made by the audit steps of this walk are uncommitted or freshly committed work in the same range — treat each one that changed behavior as a bugfix needing a regression test, unless its fix step already added one.

1. For each new feature/module in the diff, confirm a matching test exists. If missing, write one. Follow the conventions in [TESTING_GUIDE.md](../../docs/developer/TESTING_GUIDE.md) (Jest: GLOBAL `jest`, subject-imports-first, BARE `jest.mock` factories; a test runs in node by default, so never write `@jest-environment node`). A test of the Angular app is a `*.spec.ts` beside its file in `web/src/`, run by Vitest.
2. For each bugfix commit, confirm there is a test that **fails without the fix**. If none exists, write a regression test that reproduces the original bug and passes only with the fix in place.
3. Run the full suite and confirm green. This is also the proof that the audit fixes (dead-code removal above all) broke nothing:
   ```bash
   npm run test:unit
   npm run test:integration
   npm run test:web
   ```
4. Optionally check the coverage delta — coverage should not regress:
   ```bash
   npm run test:unit -- --coverage 2>/dev/null | tail -40
   ```

## Report

List each new feature/bugfix with **HAS TEST** or **ADDED TEST** (`file:line`). End with the `npm run test:unit`, `npm run test:integration` and `npm run test:web` results (pass/fail counts for each). If any tests fail, show the failing output — do not paper over it.
