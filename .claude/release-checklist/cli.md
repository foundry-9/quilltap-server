# Release checklist: Quilltap CLI Docs, Completions & Tooling

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, audit and fix modes, testing and commits apply.

**Goal:** Verify that documentation, shell completions, and tooling for the [Quilltap CLI](../../packages/quilltap/) are up to date.

## Audit (read-only)

1. See what changed in the CLI since the last release:
   ```bash
   LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
   git diff --name-only "${LAST_TAG}"..HEAD -- 'packages/quilltap/**' | sort -u
   ```
2. Enumerate the CLI's current commands/subcommands and options (read `packages/quilltap/`'s command definitions, or run the help):
   ```bash
   node packages/quilltap/bin/quilltap.js --help
   ```
3. Confirm each new/changed command, flag, or subcommand (every one, with `--whole-tree`) is reflected in:
   - [packages/quilltap/README.md](../../packages/quilltap/README.md) — **the full reference**, and the one that ships to npm users. Every new subcommand/flag documented, examples current.
   - **Shell completions** shipped with the CLI (look for completion scripts under `packages/quilltap/`). New commands/flags must appear there.
   - [CLI.md](../../docs/developer/CLI.md) — developer-only notes: the Docker startup script, the bind planner, the sync module map, completion-template internals. Not a command reference; it only needs a change when one of those changes.
   - Any other CLI tooling (man pages, `--help` text).
4. Sanity-check that the CLI still runs. `--help` needs no instance; do not open the human's instances — the **startup** step exercises the CLI against a fresh one.

## Fix

Update the package README, completions and help text for anything that drifted.

## Report

List CLI changes this cycle and, for each, mark **DOCS / COMPLETIONS / HELP** current or drifted, with what was proposed or updated.
