# Release checklist: Prune Leftover Debug Logging

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, audit and fix modes, testing and commits apply.

**Goal:** We always add debug logging to new backend work. Before release, remove the noisy scaffolding logging we no longer need — while keeping the deliberate, appropriately-leveled logs the logging convention calls for.

## Scope

```bash
LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
git diff --name-only "${LAST_TAG}"..HEAD -- '*.ts' '*.tsx' | grep -vE '__tests__|\.test\.' | sort -u
```

## Audit (read-only)

1. Find logging added since the last release:
   ```bash
   git diff "${LAST_TAG}"..HEAD -- '*.ts' '*.tsx' | grep -nE '^\+.*(console\.(log|debug)|logger\.(debug|trace)|\.debug\()'
   ```
   With `--whole-tree`, grep `lib/` and `app/` for `console\.(log|debug)` instead.
2. Classify each:
   - **Remove:** stray `console.log`, one-off "got here"/dump-the-variable traces, temporary correlation prints — the debugging detritus.
   - **Convert:** a `console.*` in a backend path that should be a real logger call.
   - **Keep:** structured logs through the built-in logging system at the right level. CLAUDE.md requires every new/touched backend path to fire debug logs, so **don't strip the intentional debug logging** — only the throwaway scaffolding.

## Fix

1. Remove the throwaway lines. Convert surviving `console.*` in backend paths to the built-in logging system at an appropriate level.
2. Run `npx tsc`.

## Report

List lines to remove and lines to convert (`file:line`), plus a count of intentional debug logs kept. In fix mode, confirm `npx tsc` passes.
