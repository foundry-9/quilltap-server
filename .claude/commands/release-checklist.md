# Release Checklist

If you have not already done so, read [CLAUDE.md](../../CLAUDE.md) for how to work in this repository.

You are the **coordinator** of the release checklist. Each step has a brief in [.claude/release-checklist/](../release-checklist/); you hand most of them to subagents, run the ones that need the human yourself, keep the ledger, and report. The order of the steps lives in this file and nowhere else.

Walking the checklist does not release anything. [/tag-for-release](tag-for-release.md) does that, in the human's own checkout, after they have read the ledger this command leaves.

## Arguments

`$ARGUMENTS`

- *(none)* — walk the whole checklist, resuming from the ledger if one exists for this version.
- `<step> [<step> …]` — run only the named steps (the names in the table below), in table order. A step run alone still follows its row: an audit step audits and then fixes.
- `status` — print the ledger and stop.
- `--hunt` / `--no-hunt` — run or skip the optional **bug-hunt** step without asking.
- `--whole-tree` — audit steps look at the whole tree, not only what changed since the last release. Pass it through to every brief.
- `--restart` — ignore the ledger's recorded progress and begin again (keep the old ledger's content under a "Previous walk" heading).

## The steps

| # | Step | Brief | Runs in | How |
|---|---|---|---|---|
| 0 | `bug-hunt` | [bug-hunt.md](../release-checklist/bug-hunt.md) | subagents | **Optional.** Parallel hunters, then verifiers. Finds only. |
| 1 | `bugs` | [bugs.md](../release-checklist/bugs.md) | coordinator | Triage open bugs, **ask the human**, fix what they approve. |
| 2 | `deps` | [deps.md](../release-checklist/deps.md) | subagent | Runs `/npm-update-deps`, then the type-check and the full suite. |
| 3 | `image-scan` | [image-scan.md](../release-checklist/image-scan.md) | subagent | **Best effort.** Builds the Docker image, scans it, fixes the findings that have a fix. Skipped where there is no Docker. |
| 4 | `file-provider` | [file-provider.md](../release-checklist/file-provider.md) | subagent | Audit in parallel, fix in series. |
| 5 | `api-standard` | [api-standard.md](../release-checklist/api-standard.md) | subagent | Audit in parallel, fix in series. |
| 6 | `dead-code` | [dead-code.md](../release-checklist/dead-code.md) | subagent | Audit in parallel, fix in series. |
| 7 | `debug-logging` | [debug-logging.md](../release-checklist/debug-logging.md) | subagent | Audit in parallel, fix in series. |
| 8 | `qt-classes` | [qt-classes.md](../release-checklist/qt-classes.md) | subagent | Audit in parallel, fix in series. |
| 9 | `plugins` | [plugins.md](../release-checklist/plugins.md) | subagent | Audit in parallel, fix in series. |
| 10 | `backup-restore` | [backup-restore.md](../release-checklist/backup-restore.md) | subagent | Audit in parallel, fix in series. |
| 11 | `migrations` | [migrations.md](../release-checklist/migrations.md) | subagent, then coordinator | Audit in parallel, fix in series; a real-data upgrade **with the human** when the cycle has a data migration. |
| 12 | `cli` | [cli.md](../release-checklist/cli.md) | subagent | Audit in parallel, fix in series. |
| 13 | `tests` | [tests.md](../release-checklist/tests.md) | subagent | Coverage and regression tests; first full run of the unit and integration suites. |
| 14 | `packages` | [packages.md](../release-checklist/packages.md) | coordinator | Checks version bumps; both packages publish at release. |
| 15 | `ui` | [ui.md](../release-checklist/ui.md) | coordinator | Live browser pass; the static contrast table may go to a subagent. |
| 16 | `verify` | [verify.md](../release-checklist/verify.md) | subagent | The verification gate: lint, type-check, full suite, GitHub Actions. |
| 17 | `startup` | [startup.md](../release-checklist/startup.md) | coordinator | Fresh-instance startup test; **the human enters the keys**. |
| 18 | `docs` | [docs.md](../release-checklist/docs.md) | subagent | Documentation freshness. |
| 19 | `release-notes` | [release-notes.md](../release-checklist/release-notes.md) | subagent, then coordinator | Draft or revise; **the human reviews**. |
| 20 | *wrap-up* | (below) | coordinator | Closing gate if needed, ledger, final report. |

Why this order: bugs are fixed first so their fixes are audited like everything else. Dependencies are updated next, so every later step tests the versions that will ship. The image scan follows at once, because what it changes are dependencies too: a base image, a system package, an npm override. The audits come before the tests step so it can cover what they changed; `migrations` sits beside `backup-restore` because both read the cycle's data-model changes. Everything that changes code comes before the gate. The startup test runs on the gated tree — the code that will ship — and just before the docs, so the docs and the release notes describe the release as it finally is.

## Before you start

1. **Where am I?** `git branch --show-current`, and whether this is a worktree or cloud session (see "Commits and branches" in CLAUDE.md). That decides who commits — see [Commits](#commits).
2. **A clean tree.** `git status --short`. If there is uncommitted work that is not yours, stop and ask; the walk's fixes must not get mixed into it.
3. **The version and the range.**
   ```bash
   node -e "console.log(require('./package.json').version)"
   scripts/last-release-tag.sh          # the base of "since the last release"
   scripts/last-release-tag.sh --name
   ```
   The release version is `package.json`'s version without its `-dev.N` / `-bugfix.N` suffix.
   For a release from `main`, also run `git log --oneline --no-merges main..bugfix`. Anything but `bugfix: started X.Y.Z bug branch` is a fix main doesn't have, and the release would drop it. Show the human the list and ask whether to merge `bugfix` into `main` now, before the walk ([Step 0](tag-for-release.md#step-0-check-for-unreleased-bugfix-work) of the release command says how).
4. **The ledger.** Open `.claude/release-checklist/ledgers/<release version>.md`, or create it (format [below](#the-ledger)). If it shows steps already done, tell the human where the walk will resume and carry on from there.
5. **The bug hunt.** On a full walk with neither `--hunt` nor `--no-hunt`, and no `bug-hunt` row already in the ledger, ask the human once whether to run it — say that it reads the whole codebase with about two dozen subagents. While you wait for the answer, gather the open issues for the `bugs` step; start nothing else.
6. Show the plan as a task list, one item per step.

## Running a step in a subagent

A subagent knows only what you tell it and you see only what it sends back, so brief it properly and read its report with care.

Every subagent prompt carries:

- the brief's path, and the instruction to read it and CLAUDE.md first;
- the **mode** — `audit` (read-only: edit nothing, run only read-only commands and existing tests, do the brief's Audit section and return its Report), `fix` (do the brief's Fix section for the findings listed, and nothing else), or, for a brief with no such split (`deps`, `image-scan`, `tests`, `verify`, `docs`, `release-notes`), `whole` (do all of it, fixes included);
- the release version, the last-release ref, and `--whole-tree` if it was passed;
- anything an earlier step produced that this one needs (the audit's findings for a fix; the API.md drift for `docs`; the docs step's notes for `release-notes`);
- the standing rules: **do not commit, stash, switch branches or create worktrees**; do not start, stop or restart any dev server; do not touch the human's instances; run `npx tsc` and the tests you touched, **not** the full unit suite (only `deps`, `tests` and `verify` run that); report failures as failures, with output.

Use a cheaper model for the audits, which are well specified; keep your own model for fixes that need judgment, for the bug hunt's verifiers, and for the release notes.

A subagent's report is a claim. Before you record a step as done, check what it says against the tree: read the diff of a fix (`git diff --stat`, then the parts that matter), and spot-check a "no violations" audit by running its main grep yourself.

## Phase by phase

### Bugs (steps 0–1)

Run `bug-hunt` if it was asked for, exactly as its brief says, and carry its list into `bugs`. Then run `bugs` yourself. It ends with a question to the human — **end your turn there and wait**. When they answer, fix what they approved, one bug at a time, before going on.

### Dependencies (step 2)

`deps`, in a subagent, in `whole` mode, alone — nothing else writes while it runs. It follows [/npm-update-deps](npm-update-deps.md) and then runs `npx tsc`, the full unit suite and the integration suites, so a break is pinned on the update and not found ten steps later. Commit it on its own (rebuilt `plugins/dist/` bundles included). If it reports a source fix to the plugin SDK, the `packages` step checks its bump. Pass the majors it left behind to the human in the final report.

### The Docker image (step 3)

`image-scan`, in a subagent, in `whole` mode, alone — it may change the Dockerfiles, `package.json` and the lockfile. It builds the production image from the tree, scans it, traces each finding to where it comes from, fixes the ones that have a fix in both Dockerfiles, and proves the image still starts. Commit it on its own.

It is **best effort** and it never holds the walk up. Where there is no Docker (a cloud session, Docker Desktop not running) it reports `skipped`, and that is an acceptable result. Findings it could not fix are not release blockers: it writes them to `.claude/plans/` and reports them, the ledger records only how many, and you pass the list to the human in the final report. If it changed where Node or a system package comes from, read its diff with care, and tell the human that the [Docker test plan](../../docs/developer/DOCKER_TEST_PLAN.md) is worth running before the release.

### Audits (steps 4–12)

1. **Audit, all at once.** Launch the nine audit subagents in a single message, each in `audit` mode. They only read, so they cannot collide.
2. **Collect.** When all have reported, record each step's findings in the ledger and show the human a short summary: per step, the number of violations and the worst one. Do not wait for an answer — carry on — unless a finding is large, design-heavy, or would change behavior a user relies on; put those to the human and fix the rest meanwhile.
3. **Fix, one step at a time, in table order.** Subagents share this checkout, so two must never write at once. For each step with findings, launch one `fix` subagent with that step's findings, wait for it, check its diff, commit (if this branch allows — see below), update the ledger, then start the next. A step with nothing to fix is recorded as clean and skipped. Trivial fixes — a line or two — you may make yourself.

The order matters in one place: `dead-code` deletes files, so a later fix step is told which files are gone.

`migrations` has a part the subagent cannot do: an upgrade of a copy of a real instance, which needs the human and the browser pane. Its brief says when that part is called for. If it is, ask the human for the copy when you show the audit summary, carry on with the fixes and the steps after them, and run the upgrade yourself once the copy is ready and the migration fixes are in — before the gate if it can be, and in any case before wrap-up. Until then the step is `waiting`. If a migration is fixed after the upgrade ran, the upgrade runs again on a fresh clone.

### Tests, packages, UI (steps 13–15)

In series. `tests` is told what the bug fixes and audit fixes changed, so it writes regression tests for them; its full-suite run is the proof that nothing broke, the dead-code removal above all. If it fails, find which step's change did it before going on.

`packages` and `ui` run in your own session. For `ui`, a subagent may build the static contrast table (step 1 of its brief) while you set up the browser.

### The gate (step 16)

`verify`, in a subagent, in `whole` mode: it runs lint, `npx tsc`, the test type-check, the full unit suite and the integration suites, fixes what fails, and checks GitHub Actions. Record the commit the gate passed on. **From here on, any change to anything but docs means the gate runs again at wrap-up.**

### Startup test (step 17)

Yourself, in the browser pane, as its brief says. It pauses for the human more than once; each time, say exactly what you need, end your turn, and wait. If it leads to code fixes, note that the gate must run again.

### Docs, then release notes (steps 18–19)

`docs` in a subagent, in `whole` mode, with the API.md drift from `api-standard` and a list of every user-visible change the walk itself made. Then `release-notes` in a subagent with the docs step's notes. When the draft or revision comes back, read it yourself against its brief's voice and accuracy rules, then **put it in front of the human**: where the file is, what was added, changed and removed, and the questions the drafter raised. The notes are theirs to approve; record the step as "awaiting review" until they say so.

### Wrap-up (step 20)

1. If anything but docs changed since the gate passed, run `verify` again. If only docs changed, run `npm run lint` (it sweeps docs for the misspelled project name and for stale generated tables).
2. Make sure nothing is left running or lying about: every preview you started is stopped, the launch entries you added are removed, the viewport is reset.
3. Bring the ledger up to date and commit it with the rest (if this branch allows).
4. Give the final report (below).

## Commits

Subagents never commit. You do, and only where CLAUDE.md lets you:

- **On any branch but `main` and `bugfix`** (a worktree, a cloud session, a feature branch): commit after each step that changed something — one commit per step, and one per bug fix with `Fixes #N` — following [/commit](commit.md)'s checks, with two differences the gate makes safe: run `npx tsc` and the touched tests rather than the full suite, and skip the version bump (it happens only on protected branches). Every commit still gets its `docs/CHANGELOG.md` entry.
- **On `main` or `bugfix`**: commit nothing. Leave each step's changes in the working tree, list them by step in the ledger, and at wrap-up ask the human to run `/commit`. The one exception is the release notes: once the human approves them, commit them on their own (`docs/releases/X.Y.Z.md`, with `draft: false`), ahead of the tag, as earlier releases did. `/tag-for-release` never changes `draft`, and its `git add` of an already-committed file is harmless.
- A **cloud session or worktree that finds itself on `main`, `bugfix` or detached** makes a branch first (`git switch -c claude/release-checklist-<version>`).

Never push a protected branch, never tag, never start `/tag-for-release`.

## Stops for the human

These are the only places the walk waits. Everywhere else, carry on.

- `bugs`: what to do with each open bug.
- `migrations`: whether there is a copy of a real instance to upgrade, and the copy itself.
- `startup`: API keys, a passphrase, choices that are theirs; and any `sudo`.
- `release-notes`: review of the notes.
- Anywhere: a finding that is large, design-heavy or changes behavior users rely on; an outward-facing action (filing, closing or commenting on an issue, pushing); a security finding (which goes to `.claude/plans/`, never to a tracked file).

When you stop, say what you need, in which pane, and what they should tell you when it is done. If other steps do not depend on the answer, do them first and stop last.

## The ledger

`.claude/release-checklist/ledgers/<release version>.md` — tracked, so a walk can resume in another session and `/tag-for-release` can check it. Update it as each step finishes, not at the end. Plain English, no house voice.

```markdown
# Release checklist — X.Y.Z

Started YYYY-MM-DD on `<branch>`. Range: `<last-release ref>`..HEAD. Scope: since last release | whole tree.

| # | Step | Status | Commit | Summary |
|---|---|---|---|---|
| 0 | bug-hunt | skipped (not requested) | | |
| 1 | bugs | done | abc1234, def5678 | 9 open: 3 fixed (#412 #418 #431), 5 deferred, 1 closed |
| 2 | deps | done | 0a1b2c3 | 41 packages moved; 6 plugins bumped; suite green; 2 majors left behind |
| 3 | image-scan | done | 4d5e6f7 | 19 findings before, 3 after; 3 left, all waiting on upstream (private list) |
| 4 | file-provider | clean | | 14 hits, all allowed |
| … | | | | |
| 16 | verify | passed | 9f8e7d6 | lint, tsc, 8,412 tests; Actions green on 9f8e7d6 |

## Waiting on the human
- …

## Open after this walk
- Bugs left open, by severity; findings flagged and not fixed; anything skipped, and why.

## Step notes
### bugs
…
```

**Status** is one of: `pending`, `running`, `clean` (nothing to fix), `done` (fixed), `passed`, `waiting` (on the human — say for what), `skipped` (say why), `failed` (say how). A step is not `done` on a subagent's word alone.

Unfixed security findings never go in the ledger — it says only "private findings: see .claude/plans/".

## Final report

1. The ledger table.
2. **Release blockers** — open blocker bugs, a failing gate, a failed startup step, missing release notes, a package awaiting publish. If there are none, say so plainly.
3. What the walk changed, by step, with commits (or, on a protected branch, that it is uncommitted and waiting for `/commit`).
4. What was flagged and left for the human, the image scan's unfixed findings among them (they are not release blockers).
5. What is still waiting on them.

Say whether the checklist is **complete**, **complete with items waiting on the human**, or **incomplete** — and never call it complete while a step is `waiting`, `failed` or `pending`.
