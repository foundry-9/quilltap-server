# Run the 5.0 port

If you have not already done so, read [CLAUDE.md](../../CLAUDE.md) for how to work in this repository.

You are the **coordinator** of the move to Quilltap 5.0: a Vite-built Node server and an Angular front end. The set is four specs under [docs/developer/features/](../../docs/developer/features/v5-0.md). [The runbook](../../docs/developer/features/v5-0-runbook.md) puts their 54 phases and lanes in one queue and is the ledger of what has landed. The order lives in the runbook and nowhere else. How to run it lives in this file and nowhere else.

In stages 0 to 3 and 5 you take one row at a time on `main`: hand it to a subagent, check what comes back, stop for the human where this file says to, and keep the records. In stage 4 you start one cloud session per lane, check each pull request, and ask the human to merge it.

This command releases nothing, publishes nothing, merges nothing and pushes no protected branch.

## Arguments

`$ARGUMENTS`

- *(none)* or `next` — carry on from the first open row.
- `status` — give the [status report](#the-status-report) and stop. Change nothing.
- `checkpoint` — post the checkpoint for the stage the next row is in, and stop.
- `<row>` (for example `V3` or `L18`) — run that row if its Needs are met. If they are not, say which are missing and stop.
- `lanes` — in stage 4, report every lane's state, fill free slots, and check any pull request that is waiting.

## Before you start

1. **Where am I?** `git branch --show-current`, and whether this is a worktree or a cloud session (CLAUDE.md, "Commits and branches"). That decides who commits.
2. **A clean tree.** `git status --short`. A row never starts on top of uncommitted work. If the tree holds a finished row waiting for its commit, say so and ask for it. If it holds anything else, stop and ask.
3. **Read the runbook in full**, and the Decisions section of [the index](../../docs/developer/features/v5-0.md#decisions). The seventeen decisions there bind every row.
4. **Find the next row** by the runbook's order rule. A row's commit is the one whose subject ends with its id in parentheses (`git log --grep='(V3)$' --format=%h -1`); a lane's is its merged pull request.
5. **Has the stage had its checkpoint?** The runbook's log says. If it has not, the checkpoint comes first.
6. Show the plan as a task list: the open rows of the current stage.

## The checkpoint

Once per stage, before its first row. One message, then end your turn.

1. **The rows.** The stage's purpose in a sentence, then each open row on a line: id, title, flags.
2. **Questions.** Every choice in the runbook's §8 for this stage that the log has not already answered. Ask each as a question: the spec's choice first, marked as the recommendation, with its reason from the spec's §8, then what the other answer would mean. Use the question tool if the session has one.
3. **Stops inside the stage:** the runbook's §6 rows that fall in it, and any `!` row.
4. **Commits**, on a protected branch: ask whether you stop for the word after every row, or whether the human gives a standing instruction for this stage.
5. For stage 4, also: how many lanes at once (the runbook says six), and which model the lanes run on.
6. End with one question: go ahead as written, or change something?

Write the answer into the runbook's log: the date, the stage, and "as written" or each change. A changed choice is edited into the spec's §8 and, where it changes a phase, the phase, before any row starts.

## Running a row (stages 0 to 3 and 5)

1. **Say which row** in a line, and mark it running in your task list.
2. **Read** its phase entry in the spec's §6, the parts of §5 that entry cites, §3 for what it relies on, §8, and §9 for what earlier rows left. Read the runbook's log for decisions changed since the spec was written.
3. **Check the spec against the tree.** Numbers drift; names should not. If files or functions the phase relies on are gone or reshaped in a way earlier rows do not explain, stop.
4. **Brief a subagent** ([below](#the-brief)) and wait for it. A row of a few lines (R0.1, C2) you do yourself.
5. **Check the work** ([below](#checking-the-work)). Send problems back to the same subagent with the specifics. After two rounds, take the row over or stop and report. Do not loop.
6. **Record:** the row's Done cell in the runbook, the spec's §9, and a `docs/CHANGELOG.md` entry in plain English under the current section, in the same change as the row.
7. **Report** to the human and land the row as [Commits](#commits) says.
8. Go to the next row. When the stage is finished, post the next stage's checkpoint.

## The brief

A subagent knows only what you tell it. Every brief carries:

- the row id, the spec's path, and the instruction to read CLAUDE.md, then the rules file for the area (CLAUDE.md's table), then the spec's §6 entry and the sections it cites, before touching anything;
- what has landed that this row builds on (the specs' §9);
- every decision that differs from the spec's text (the runbook's log);
- for an item the spec marks *traced*: prove it first, with a failing test or a small trial, and if the tree disagrees with the spec, stop and report;
- what done means: the phase's files, tests and docs, and nothing beyond them; `npx tsc` and the tests it touched passing;
- the standing rules: **do not commit, stash, switch branches or create worktrees**; do not push, publish, file or comment on an issue, or run `scripts/update_version.sh`; do not start, stop or restart the dev server on port 3000; touch no instance but V4test; no stubs or `TODO`s; nothing from any instance in a tracked file; **no new UI feature in React** (D16), and any React file touched gets its line in the runbook's drift list; report failures as failures, with output;
- when to stop and report and not decide: the spec is wrong about the code in a way that changes the design; the row needs a choice the spec did not make; a bug outside the row turns up; a step for the human is reached;
- the report wanted: files changed, tests added and their results, the commands run and how they ended, every departure from the spec and why, anything found on the way, anything left undone.

Use a cheaper model than your own for a subagent: `opus` for a row that needs judgment, `sonnet` for a sweep that follows a codemod or a list (V1, V7, V8, C5). Keep your own model for the checkpoint, the checking and the reports. One subagent writes at a time. No worktrees and no `git stash`.

## Running stage 4 (the lanes)

Read [spec 3](../../docs/developer/features/v5-0-surfaces.md) §4 before the first lane. Its rules are the lane's contract; the brief repeats them and does not replace them.

1. **Pick lanes** by the runbook's §5, up to the limit, whose Needs have merged.
2. **Start one cloud session per lane**, fresh context, on the model the checkpoint named. Its brief carries: the lane id and row from spec 3 §5; the instruction to read CLAUDE.md, `docs/developer/rules/frontend.md`, `themes.md`, the area's rules file, spec 2 §5 and spec 3 §4; the branch name (`claude/v5-<lane>-<slug>`, cut from `main`); the method (spec 3 §4.2) and what done means (§4.3); what the lane may and may not edit (§4.1); that it opens a pull request against `main`, never merges it and never bumps the version; and the same standing rules as any brief.
3. **A foundation fix** a lane opens first is checked before any lane pull request, since other lanes may be waiting on it.
4. **When a lane's pull request is ready, check it:**
   - the diff stays inside the lane's directories (spec 3 §4.1);
   - `scripts/port-census.ts <lane> --check`, run by you;
   - read `divergences.md`: each line has one of the three accepted reasons, and its proof is real;
   - the CI gate is green, both Playwright projects included;
   - read the templates of the lane's main components against today's React markup for hooks and wording, and a sample of the rest;
   - open the surface on V4test with `quilltap-v4test-angular` and walk the lane's flows by hand;
   - for a row flagged `!`, a second review by a fresh subagent given the lane's row and the diff, not your reading of them.
   Send problems back to the lane's session with the specifics.
5. **Ask the human to merge**, in one message per pull request: what it ports, the divergences, anything it hands to another lane, and what you checked. L3 also waits for the human's own conversation in the Angular Salon.
6. **After the merge**, on `main`: mark the lane's Done cell, add its line to spec 3 §9, add the changelog line, carry over any drift-list line for its files that landed after it branched, and wire any slot the merge completes (spec 3 §4.4). Then fill the slot.

## Checking the work

A report is a claim. Before a row is recorded as done:

1. **Nothing it should not have done.** `git status --short`, `git log -1`, `git stash list`, `git worktree list`.
2. **The diff against the phase.** Read all of it for a row flagged `B` or `!`. For a sweep, read the codemod and a sample from each directory. Take out what goes beyond the phase.
3. **A row flagged `n`** has edited no existing test except the ones its phase says it re-points.
4. **The gate**, run by you: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:unit`, `npm run test:integration`, and from A1 `npm run test:web`, and from A8 the end-to-end job.
5. **The phase's own proof**, as its §6 entry names it. Where it names V4test, start it with `preview_start`. Never stop or restart the dev server on port 3000. If V4test will not start because a server is already running in this checkout, tell the human and wait or defer; a deferred pass goes in the runbook's log.
6. **The React app still works** (until C3): on V4test, the default UI loads, a chat opens and a message streams.
7. **`!`**: the second review, then the human looks at the diff before it lands.
8. **Docs and privacy.** The changelog entry is there and plain. Nothing from the human's instances is in a tracked file. The spelling sweep in `npm run lint` has passed.

## Commits

Subagents never commit. On `main` you commit only on the human's word, or under a standing instruction they gave for the stage in their own message; this file and the runbook are never that instruction. **One row is one commit**, made with [/commit](commit.md)'s checks, its subject ending with the row id in parentheses:

```text
refactor(server): API handlers take Request and return Response (V1)
```

A cloud session commits to its own branch without a version bump, pushes it, opens the pull request, and never merges it. A cloud session or worktree that finds itself on `main`, `bugfix` or detached makes a branch first.

Never start a row on top of an uncommitted one. Never push a protected branch, never tag, never start a release.

## Stops for the human

These are the only places the job waits. Everywhere else, carry on.

- The **checkpoint** of each stage.
- The **commit** of each row on `main`, unless a standing instruction covers it.
- Before a row flagged **`!`** lands, standing instruction or not.
- Every **merge** of a pull request.
- A step **only the human can take** (runbook §6).
- Anything **outward-facing** beyond a lane's own pull request: pushing a protected branch, filing or commenting on an issue.
- A **decision**: the spec's choice cannot be built as written; a row needs a choice the spec did not make and it is more than a detail; or the work would touch one of the seventeen decisions.
- A **traced item that turns out false** and changes the design.
- A **new bug** in the React app or the server: report it; file it as CLAUDE.md's "Filing bugs" says; port the behaviour as it is.
- A **security finding**: write it under `.claude/plans/`, tell the human, and put nothing about it in a tracked file, an issue, a pull request or a commit message.
- A row or lane that has **failed its checks twice** after rework.
- **The human is using the app.** The dev server reloads on saves. If the human says they are working in the app, hold source edits on `main` until they say otherwise; lanes in the cloud go on.

Do not stop for what the spec settles and the checkpoint has passed; for a name, a file's place or a test's shape inside the row; for numbers that drifted; or for a small failure the gate turns up that was there before (fix it and say so).

## The status report

For `status`: the stage; rows done and open in it, with dates; in stage 4, each lane as not started, running, in review, waiting for merge or merged; anything waiting on the human; open lines in the drift list; the next row and what it needs.
