# Run the 4.17 refactor

If you have not already done so, read [CLAUDE.md](../../CLAUDE.md) for how to work in this repository.

You are the **coordinator** of the 4.17 refactor: fourteen specs under [docs/developer/features/complete/](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17.md), 134 phases in all. [The runbook](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17-runbook.md) puts the phases in one queue and is the ledger of what has landed. You take one row at a time: hand it to a subagent, check what comes back, stop for the human where this file says to, and keep the records. The order lives in the runbook and nowhere else. How to run it lives in this file and nowhere else.

This command releases nothing, publishes nothing and pushes nothing.

## Arguments

`$ARGUMENTS`

- *(none)* or `next` — carry on from the first open row.
- `status` — give the [status report](#the-status-report) and stop. Change nothing.
- `checkpoint` — post the checkpoint for the stage the next row is in, and stop.
- `<row>` (for example `S3.P4`) — run that row if its Needs are met. If they are not, say which are missing and stop.
- `stage <n>` — start at that stage's checkpoint. The runbook says which stages can be taken out of order.

## Before you start

1. **Where am I?** `git branch --show-current`, and whether this is a worktree or a cloud session (see "Commits and branches" in CLAUDE.md). That decides who commits — see [Commits](#commits).
2. **A clean tree.** `git status --short`. A row never starts on top of uncommitted work. If the tree holds a finished row waiting for its commit, say so and ask for it. If it holds anything else, stop and ask.
3. **Read the runbook in full**, and the Decisions section of [the index](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17.md). The sixteen decisions there bind every row.
4. **Find the next row** by the runbook's order rule. A row's commit is the one whose subject ends with its id (`git log --grep='(S6\.P3)$' --format=%h -1`). A need marked `shipped` is met when that commit is an ancestor of the last release: `git merge-base --is-ancestor <commit> "$(scripts/last-release-tag.sh)"`.
5. **Has the stage had its checkpoint?** The runbook's log says. If it has not, the checkpoint comes first.
6. Show the plan as a task list: the open rows of the current stage.

## The checkpoint

Once per stage, before its first row. One message, then end your turn.

1. **The rows.** The stage's purpose in a sentence, then each open row on a line: id, title, flags.
2. **Questions.** Every row of the runbook's §5 that falls in this stage and that the log has not already answered. Ask each as a question: the spec's choice first, marked as the recommendation, with its reason from the spec's §8 in a clause, then what the other answer would mean. If the session has a question tool, use it. Group the questions so the human can answer in one pass.
3. **Also settled by the specs.** For each row, the other items under "Settled in this spec" in its spec's §8 whose deadline is that phase, a line each. These are not questions, but the human can change any of them.
4. **Stops inside the stage.** Migrations, steps only the human can take (runbook §6), release rules in play (runbook §7), and rows whose proof is a live pass on V4test.
5. **Commits**, on a protected branch: ask whether you stop for the word after every row, or whether the human gives a standing instruction for this stage.
6. End with one question: go ahead as written, or change something?

When the answer comes, write it into the runbook's log: the date, the stage, and "as written" or each change. Handle a changed choice as [below](#when-a-decision-changes) before any row starts. A choice the human wants to be asked again nearer the time goes under "Waiting on the owner", with the row it holds.

A row whose spec has changed since its stage's checkpoint (a decision changed, another spec got there first) gets a short checkpoint of its own.

## Running a row

1. **Say which row** in a line, and mark it running in your task list.
2. **Read** its phase entry in the spec's §6, the parts of §5 that entry cites, the §4 items it fixes, the tests §7 names for it, §8, and §9 (what earlier rows of this spec left). Read the runbook's §8 for what another spec has already done in the same place, and its log for decisions changed since the spec was written.
3. **Check the spec against the tree.** Line numbers drift; names should not. If files or functions the phase relies on are gone, or reshaped in a way the earlier rows do not explain, stop ([Stops](#stops-for-the-human)).
4. **Brief a subagent** ([below](#the-brief)) and wait for it. A row of a few lines (S9.P2, S7.P1) you may do yourself.
5. **Check the work** ([below](#checking-the-work)). Send problems back to the same subagent with the specifics. After two rounds, take the row over or stop and report. Do not loop.
6. **Record** ([below](#records)) in the same change as the row.
7. **Report** to the human ([below](#the-row-report)) and land the row as [Commits](#commits) says.
8. Go to the next row. When the stage is finished, post the next stage's checkpoint.

## The brief

A subagent knows only what you tell it, and you see only what it sends back. Every brief carries:

- the row id, the spec's path, and the instruction to read CLAUDE.md, then the rules file for the area (CLAUDE.md's table), then the spec's §6 entry for the phase and the sections it cites, before touching anything;
- what has landed that this row builds on, and what another spec has already done in the same place (the runbook's §8, the specs' §9);
- every decision that differs from the spec's text (the runbook's log), and the answers the human gave at the checkpoint;
- for an item the spec marks "traced, not reproduced": write the failing test first, and if it passes on `HEAD`, stop and report it and do not fix;
- what done means: the phase's files, tests and docs, and nothing beyond them; a `docs/CHANGELOG.md` entry under the current section, in plain English; help pages for anything a user will see; `DDL.md`, `API.md` or a rules file where the phase names it; `npx tsc` and the tests it touched passing;
- the standing rules: **do not commit, stash, switch branches or create worktrees**; do not push, publish, file or comment on an issue, or run `scripts/update_version.sh`; do not start, stop or restart any dev server; do not touch the human's instances (V4test only, and read-only unless you say otherwise for this row); no stubs or `TODO`s; nothing from any instance in a tracked file; report failures as failures, with output;
- when to stop and report and not decide: the spec is wrong about the code in a way that changes the design; the row needs a choice the spec did not make; a bug outside the row turns up; a publish or another step for the human is reached;
- the report wanted: files changed, tests added and their results, the commands run and how they ended, every departure from the spec and why, anything found on the way, anything left undone.

Use a cheaper model than your own: `opus` for a row that needs judgment, `sonnet` for a sweep that follows a list or a script (S9.P3's dispatch calls, S11.P2, S11.P6, S11.P7, S11.P12, S8.P10, S14.P3, S14.P7). Keep your own model for the checkpoint, the checking and the reports.

One subagent writes at a time. Subagents that only read (a search, a second review, a verification pass) may run together. No worktrees and no `git stash`.

## Checking the work

A subagent's report is a claim. Before a row is recorded as done:

1. **Nothing it should not have done.** `git status --short`, `git log -1`, `git stash list`, `git worktree list`: no commit, no stash, no new branch or worktree, and only files the row should touch.
2. **The diff against the phase.** Read all of it for a row flagged `B`, `M` or `!`. For a sweep, read the script or the pattern, and a sample from each directory. Everything the phase names is there, and nothing beyond it. Take out what goes beyond it, or hold it for the row it belongs to.
3. **A row flagged `n`** has edited no existing test, unless its phase says it does. If a test had to change to pass, the row is not neutral: stop.
4. **The gate**, run by you: `npm run lint`, `npx tsc`, `npm run test:unit`, `npm run test:integration` once S14.P1 has landed, and `npm run typecheck:tests` once S14.P4 has landed. Fix what fails, whoever caused it. If the fix is large, stop.
5. **The phase's own proof**: the checks its §6 entry and §7 name. Where they name V4test, start it with `preview_start` (`quilltap-v4test`, port 3005). Never stop or restart the dev server on port 3000, and never point a check at another instance. If V4test's server will not start because a dev server is already running in this checkout, tell the human, and wait or defer the pass. A deferred pass goes under "Waiting on the owner".
6. **`M`**: the three checks in step 3 of [/commit](commit.md); exports, the export schema, backups and `DDL.md`; then the migration run on V4test, with a backup of V4test first when it deletes or rewrites rows, and the counts before and after that §7 asks for.
7. **`P`**: the bundles are rebuilt and in the change. Before S2.P3 has landed, each changed plugin's patch version is bumped and its `manifest.json` version equals its `package.json` version.
8. **`!`**: a second review by a fresh subagent that is given the phase entry and the diff, not your reading of them, and asked what is wrong. Then the human looks at the diff before it lands.
9. **Docs and privacy.** The CHANGELOG entry is there and plain. The help pages say what the app now does. Nothing from the human's instances is in a tracked file. `npm run lint` has passed its spelling sweep.

## Commits

Subagents never commit. You do, and only where CLAUDE.md lets you. **One row is one commit** (one per part, for a row marked *(parts)*), made with [/commit](commit.md)'s checks. The subject ends with the row id in parentheses. The body has a `Fixes #N` line for each issue in the row's Closes cell that is not in parentheses:

```text
fix: a failed plugin upgrade no longer leaves the plugin uninstalled (S1.P1)

Fixes #477
```

- **On `main` or `bugfix`:** commit only on the human's word. Finish the row, give the row report, and end your turn asking for it. When they say so, run `/commit` for that row alone. If their own message at the checkpoint gave a standing instruction for the stage, follow it for that stage's rows and no further. This file and the runbook are never that instruction. The pre-commit hook stops the dev server, which is one more reason the moment is theirs.
- **On any other branch:** commit each row when its checks pass, without a version bump. In a cloud session, push and open the pull request as CLAUDE.md says, never merge it, and ask for the merge at the end of each stage.
- **A cloud session or worktree that finds itself on `main`, `bugfix` or detached** makes a branch first (`git switch -c claude/refactor-4-17-stage-<n>`).

Never start a row on top of an uncommitted one. Never push a protected branch, never tag, never start a release.

## Stops for the human

These are the only places the job waits. Everywhere else, carry on.

- The **checkpoint** of each stage.
- The **commit** of each row on a protected branch, unless a standing instruction covers it.
- Before an **`M`** row starts, unless the checkpoint's answer covered that row by name. It runs on the human's own instance the next time their dev server starts.
- Before a row flagged **`!`** lands, standing instruction or not.
- A step **only the human can take** (runbook §6): an `npm publish` or `npm deprecate`, the local plugin folders in S2.P3, the desktop-shell run in S2.P6, the pull request in S14.P1, a dev server in the way of a live pass.
- A **release rule** coming into play (runbook §7). Say so when the row that triggers it lands.
- Anything **outward-facing**: pushing, opening a pull request, filing, closing or commenting on an issue. After the human pushes, list the issues the pushed rows closed and ask once whether to add each closing comment and fill in each Fix site.
- A **decision**: the spec's choice cannot be built as written; the row needs a choice the spec did not make and it is more than a detail; or the work would touch one of the sixteen decisions.
- A **traced item that will not fail**: its test passes on `HEAD`. If that takes away the row's reason, stop. If it takes away one item of several, strike the item in the spec's §4, carry on, and say so in the row report.
- A **new bug**. Report it, and file it only on the human's go-ahead. Fix it in this row only if it lies inside the row.
- A **security finding**. Write it under `.claude/plans/`, tell the human, and put nothing about it in a tracked file, an issue or a commit message.
- A row that has **failed its checks twice** after rework.
- **The human is using the app.** The dev server reloads on every save under `lib/`, `server/` and `web/src/`. The stage's go-ahead covers that. If the human says they are working in the app, hold source edits until they say otherwise; docs can go on.

Do not stop for what the spec settles and the checkpoint has passed; for a name, a file's place or a test's shape inside the row; for line numbers that drifted; for a site the spec missed that plainly belongs to the same sweep (list it in the report); or for a small failure the gate turns up that was there before (fix it and say so).

When you stop, say what you need and what the human should tell you when it is done. If the stop holds only this row, and no finished row is waiting for its commit, take the next row whose Needs are met.

## When a decision changes

The human may overrule a spec's choice at a checkpoint or later, and a row may force a choice the spec did not make.

1. **Change the spec first.** In §8, move the item under the owner's decisions with the date and the new decision, or add it there. Then fix every place in §5, §6 and §7 that states the old choice; search the spec for it. If a sibling spec leans on the old choice (the runbook's §8, or a search for the term), fix that too.
2. **Change the runbook** if the order, a Needs cell, a flag or a row of §5 is affected, and add a line to its log: the date, the row, the decision, what changed.
3. **A row that has landed is not rewritten.** Add a follow-up row to the queue straight after the current one, with the human's go-ahead, and note it in the log.
4. **A choice you make yourself**, small and inside the row, goes in the spec's §9 as a departure with its reason, and in the row report. If later rows will lean on it, add it to §8 under "Settled in this spec", marked "(during the run, YYYY-MM-DD)".

These edits go in the row's commit, or in a docs commit of their own when no row is in hand.

## Records

Update them as each row finishes, not at the end. They land in the row's commit.

- **The spec's §9 Outcome**: the date, what landed, each departure from the plan and why, each item struck. Update the spec's Status line when its first row lands and when its last does.
- **The runbook**: the row's Done cell (the date; for a *(parts)* row, each part), "Waiting on the owner", and the log.
- **`ROADMAP.md`**: tick a spec when its last row lands. The spec files move to `complete/` together when the whole set is done, because they link to each other.
- **`docs/CHANGELOG.md`** and the docs listed in [update-documentation](update-documentation.md), as for every commit.

Unfixed security findings never go in these records. They say only "private findings: see .claude/plans/".

## The row report

Short, and in this order:

1. The row, and what it did, in a sentence.
2. What changed: files or areas, not a diff.
3. The proof: the gate's numbers, the phase's own checks and what they showed.
4. Departures from the spec, and anything found on the way (with a request to file, if it is a bug).
5. What the human has to do, if anything: restart the dev server for a migration, look at a `!` diff, take a step from the runbook's §6.
6. On a protected branch, the request to commit.

## The status report

1. Where the queue stands: for each stage, rows done out of rows in it; the next row, and what it is waiting for, if anything.
2. Waiting on the human, from the runbook.
3. Release rules in play: rows that have landed but not shipped and hold other rows, and any "no release until" that is open.
4. Since the last release (`scripts/last-release-tag.sh`): the rows landed, with the `B` rows marked for the release notes.
5. Issues: how many of the 61 are closed, and which rows close the rest.
6. Decisions changed during the run: how many, and the latest three from the log.
