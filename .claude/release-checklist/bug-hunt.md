# Release checklist: Bug Hunt (optional)

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on testing and commits apply. **Optional** — it runs only when the human asks for it (`--hunt`, or a yes when the coordinator offers it at the start of a walk), because it reads the whole codebase with many subagents and costs accordingly. It runs first, just before the **bugs** step, which is where its findings are decided.

**Goal:** Look for defects nobody has reported yet — everywhere, not just in this cycle's diff — and hand a verified list to the **bugs** step. This step **finds**; it does not fix, and it does not file.

## Slices

One hunter subagent per area, all launched together. Each is read-only. The areas are the rows of the "One door per decision" table in [CLAUDE.md](../../CLAUDE.md), so every hunter has a rules file that says how its area is meant to work:

| Slice | Rules file | Where to look |
|---|---|---|
| Memory | [memory.md](../../docs/developer/rules/memory.md) | `lib/memory/` |
| Salon turn | [salon-turn.md](../../docs/developer/rules/salon-turn.md) | chat creation, a turn, prompt context, streaming, fallback, Carina |
| Tools and consoles | [tools-and-consoles.md](../../docs/developer/rules/tools-and-consoles.md) | tools, tool loops, Run Tool, research, Brahma, Calliope |
| Characters | [characters.md](../../docs/developer/rules/characters.md) | characters, vaults, fields, system prompts |
| Concierge and images | [concierge-and-images.md](../../docs/developer/rules/concierge-and-images.md) | moderation, refusals, image calls and bytes, the Lantern |
| Document stores | [document-stores.md](../../docs/developer/rules/document-stores.md) | the Scriptorium, stores, what a character can reach |
| Item families | [item-families.md](../../docs/developer/rules/item-families.md) | Wardrobe, Inventory, Atlas, scenarios |
| API and security | [api-and-security.md](../../docs/developer/rules/api-and-security.md) | `server/routes/`, request origin, served bytes, paths, server-side fetches |
| Data and jobs | [data-and-jobs.md](../../docs/developer/rules/data-and-jobs.md) | schema, migrations, background jobs, realtime, search, import/export, backup |
| Front end | [frontend.md](../../docs/developer/rules/frontend.md) | client data fetching, modals, settings, the workspace |
| Platform, plugins and CLI | [platform.md](../../docs/developer/rules/platform.md) | startup, native modules, `plugins/`, `packages/` |

Split a slice in two if its area is too large for one agent to read properly; merge none.

## What a hunter is told

- Read the area's rules file first, then [fault-classes.md](../../docs/developer/rules/fault-classes.md), then the code. Read whole files along the paths that matter — a hunt by grep alone finds style, not bugs.
- Put the five questions of that file to each path you read: what can change while it runs, what a failed step leaves behind, who else writes the data and who else reads it or keeps a copy, where else the code runs and on what older data, and the empty, doubled, very large and slow cases. Most of what earlier hunts found falls under one of the five.
- Look for **real defects**: wrong results, lost or corrupted data, races and ordering mistakes (job handlers run in a forked child and their writes are buffered — never read-your-writes), unhandled failures that leave a half-done state, a chokepoint bypassed, a path a user can reach that throws, a security hole. Not style, not naming, not "could be cleaner", not missing tests.
- Give special attention to code changed since the last release (`git diff --stat "$(scripts/last-release-tag.sh)"..HEAD -- <area>`), but do not stop there.
- Edit nothing. Run read-only commands and existing tests only.
- Return at most ten findings, most severe first. For each: a one-line title; severity (blocker / serious / minor); `file:line`; the concrete scenario — the inputs or state, and the wrong outcome; why it has survived (no test, rare path, masked by something); the rule it breaks, in a sentence that does not name the place, with any other place you saw the same rule broken; its class, as one option of the Bug form's Class field (`.github/ISSUE_TEMPLATE/bug.yml`); and the fix site. A finding without a concrete scenario is not a finding. Siblings of one rule are one finding with several sites, not several findings, so they do not use up the ten.

## Verify

Hunters report in the same confident voice whether they are right or wrong, so nothing goes to the human unverified.

1. For each finding, a second subagent — given the code and the claim, and told to **refute** it — reads the path and answers **CONFIRMED** (it can show the scenario happens; a failing test written to the scratchpad is the best proof), **PLAUSIBLE** (it could not rule it out) or **REFUTED** (with the line that prevents it). Batch findings by slice, one verifier per slice.
2. Drop the refuted ones. Merge duplicates across slices.
3. Check each survivor against what is already known, and drop or annotate matches:
   ```bash
   gh issue list --state all --label bug --limit 300 --json number,title,state
   ```
   An open issue for the same defect means the finding adds evidence to that issue; a closed one means a regression — say so.

## Security findings stay private

A finding that is a security hole is never written to a tracked file, the ledger, an issue or a commit message while it is unfixed. Write it to `.claude/plans/` (untracked) and tell the human there. The ledger records only that the hunt produced private findings.

## Report

Hand the **bugs** step a single list: each surviving finding with its verdict (CONFIRMED / PLAUSIBLE), severity, `file:line`, scenario, fix site, a size guess (small / medium / large), and any matching issue number. Add the count of refuted findings per slice, and which slices came back clean. Nothing is fixed or filed here — the human decides in the next step.
