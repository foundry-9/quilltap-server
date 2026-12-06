# Release checklist: Dead Code and Stubs

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, audit and fix modes, testing and commits apply.

**Goal:** Find and remove dead code, find stubs and `TODO` code left behind, and update the [dead code report](../../docs/developer/DEAD_CODE_REPORT.md).

## Audit (read-only)

1. Run the dead-code analyzer:
   ```bash
   npx knip
   ```
   `knip` reports unused files, exports, dependencies, and types. Treat its output as **candidates**, not gospel — it has false positives here.
2. For each candidate, verify it's truly unused:
   - Dynamic imports, plugin entry points, migration scripts, CLI subcommands, theme specimens (`components/theme-specimens/specimens/`), and anything referenced only by string/config can look dead but aren't.
   - Confirm with a real search:
     ```bash
     grep -rn "theSymbolName" lib app packages plugins migrations --include='*.ts' --include='*.tsx'
     ```
3. Find stubs and `TODO` code added since the last release (the whole tree with `--whole-tree`). CLAUDE.md allows none unless agreed in advance:
   ```bash
   LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
   git diff "${LAST_TAG}"..HEAD -- '*.ts' '*.tsx' ':(exclude)__tests__' \
     | grep -nE "^\+.*(TODO|FIXME|XXX|HACK|not (yet )?implemented|placeholder|stub)"
   ```
   Read each hit. A stub is code that pretends to work: a function that returns a fixed value, throws "not implemented", or skips the job its name promises. A comment that only uses one of these words is not one.

## Fix

1. Remove genuinely dead code and its now-orphaned tests.
2. For each stub or `TODO`: implement it properly when the intent is clear and the work is small. Otherwise report it to the human — say what is missing and where — and leave it; do not delete the marker to make the grep quiet.
3. Run `npx tsc`. `jest --findRelatedTests` is unreliable in this repo, so a removal is proved by the full `npm run test:unit` — the **tests** step runs it right after the audit fixes land.
4. Update [DEAD_CODE_REPORT.md](../../docs/developer/DEAD_CODE_REPORT.md): record what was removed, and note any knip findings you're deliberately keeping (with the reason).

## Report

Summarize dead items (`file:line` or file) as **REMOVE** or **KEEP** (with the reason), and each stub or `TODO` as **IMPLEMENT**, **FLAG FOR HUMAN** or **NOT A STUB**. In fix mode, say what was done and confirm `npx tsc` passes and DEAD_CODE_REPORT.md was updated.
