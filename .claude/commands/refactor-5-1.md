# Run the 5.1 backend refactor

If you have not already done so, read [CLAUDE.md](../../CLAUDE.md) for how to work in this repository.

You are the **coordinator** of the 5.1 backend refactor: seventeen specs under [docs/developer/features/](../../docs/developer/features/refactor-5-1.md), written from a whole-backend audit on 2026-12-28. [The runbook](../../docs/developer/features/refactor-5-1-runbook.md) puts their phases in one queue and is the ledger of what has landed. You take one row at a time: hand it to a subagent, check what comes back, stop for the human where this file says to, and keep the records. The order lives in the runbook and nowhere else. How to run it lives in this file and nowhere else.

This command releases nothing, publishes nothing and pushes nothing.

## Arguments

`$ARGUMENTS`

- *(none)* or `next` — carry on from the first open row.
- `status` — give the [status report](#the-status-report) and stop. Change nothing.
- `<row>` (for example `S3.P4`) — run that row if its Needs are met. If they are not, say which are missing and stop.
- `stage <n>` — start at that stage. The runbook says which stages can be taken out of order.

## Before you start

1. **Where am I?** `git branch --show-current`, and whether this is a worktree or a cloud session (see "Commits and branches" in CLAUDE.md). That decides who commits — see [Commits](#commits).
2. **A clean tree.** `git status --short`. A row never starts on top of uncommitted work. If the tree holds a finished row waiting for its commit, finish its checks and commit it. If it holds anything else, stop and ask.
3. **Read the runbook in full**, and the Decisions section of [the index](../../docs/developer/features/refactor-5-1.md). The twenty-six decisions there bind every row.
4. **Find the next row** by the runbook's order rule. A row's commit is the one whose subject ends with its id (`git log --grep='(S6\.P3)$' --format=%h -1`).
5. Show the plan as a task list: the open rows of the current stage.

## Stage boundaries

The owner asked for the whole runbook with no waiting (decision 12). At the start of each stage, post one short report and carry on without waiting for an answer:

1. The stage's purpose in a sentence, and its open rows: id, title, flags.
2. The stops inside it: migrations, high-risk rows, steps only the human can take.
3. What the stage before it landed: rows, issues filed and closed, anything struck, anything deferred.

A row whose spec has changed since it was written (a decision changed, another spec got there first) gets a line in that report.

## Running a row

1. **Say which row** in a line, and mark it running in your task list.
2. **Read** its phase entry in the spec's §6, the parts of §5 that entry cites, the §4 items it fixes, the tests §7 names for it, §8, and §9 (what earlier rows of this spec left). Read the runbook's log for decisions changed since the spec was written, and its notes on what another spec has already done in the same place.
3. **Check the spec against the tree.** Line numbers drift; names should not. If files or functions the phase relies on are gone, or reshaped in a way the earlier rows do not explain, stop ([Stops](#stops-for-the-human)).
4. **Brief a subagent** ([below](#the-brief)) and wait for it. A row of a few lines you may do yourself.
5. **Check the work** ([below](#checking-the-work)). Send problems back to the same subagent with the specifics. After two rounds, take the row over or stop and report. Do not loop.
6. **File the row's bugs** ([below](#bugs)), so the commit can name them.
7. **Record** ([below](#records)) in the same change as the row.
8. **Commit** as [Commits](#commits) says, and go to the next row.

Rows flagged `M` or `!`, and any row you choose to keep in hand, run this way. The rest may run as [an unattended stretch](#an-unattended-stretch).

## The brief

A subagent knows only what you tell it, and you see only what it sends back. Every brief carries:

- the row id, the spec's path, and the instruction to read CLAUDE.md, then the rules file for the area (CLAUDE.md's table) and [fault-classes.md](../../docs/developer/rules/fault-classes.md), then the spec's §6 entry for the phase and the sections it cites, before touching anything;
- where the audit's detail for the row's items is: the private lane reports under `.claude/plans/refactor-5-1/audit/`, by the audit ids in the spec's Items table. They are private scratch: nothing in them is cited or copied into a tracked file;
- what has landed that this row builds on, and what another spec has already done in the same place;
- every decision that differs from the spec's text (the runbook's log);
- **the failing test first.** Every item in this refactor was found by reading and is "traced, not reproduced" unless its spec says otherwise. For each item the row closes, write the test that shows the fault and run it before the fix. If it passes on `HEAD`, stop work on that item and report it: it is struck, not fixed. Make a mocked failure fail the way the real thing fails;
- **the class, not the report.** Name the rule the item breaks, find every place it applies (the function's other callers, the sibling tools, routes, providers and surfaces, the opposite direction), and fix it at the door in this row, or list each case left for filing;
- what done means: the phase's files, tests and docs, and nothing beyond them; a `docs/CHANGELOG.md` entry under the current section, in plain English; help pages for anything a user will see; `DDL.md`, `API.md` (through its generator) or a rules file where the phase names it; debug logging on every touched backend path; `npx tsc`, `npm run typecheck:tests` and the tests it touched passing;
- the standing rules: **do not commit, stash, switch branches or create worktrees**; do not push, publish, file or comment on an issue, or run `scripts/update_version.sh`; do not start, stop or restart any dev server; do not touch the human's instances (V4test only, and read-only unless you say otherwise for this row); no stubs or `TODO`s; nothing from any instance in a tracked file; report failures as failures, with output;
- when to stop and report and not decide: the spec is wrong about the code in a way that changes the design; the row needs a choice the spec did not make; a bug outside the row turns up; a migration, a publish or another step for the human is reached;
- the report wanted: files changed, tests added and their results (each new test's result before and after the fix), the commands run and how they ended, every departure from the spec and why, each item struck, anything found on the way, anything left undone.

Use a cheaper model than your own: `opus` for a row that needs judgment, `sonnet` for a sweep that follows a list or a script. Never fan work out on the coordinator's own model. Keep your own model for the checking, the reports and the decisions.

In one checkout, one subagent writes at a time. Rows are built side by side only in [lanes](#lanes), each of which is a checkout of its own. Subagents that only read (a search, a second review, a verification pass) may run together. No git worktrees and no `git stash`.

## Checking the work

A subagent's report is a claim. Before a row is recorded as done:

1. **Nothing it should not have done.** `git status --short`, `git log -1`, `git stash list`, `git worktree list`: no commit, no stash, no new branch or worktree, and only files the row should touch.
2. **The diff against the phase.** Read all of it for a row flagged `B`, `M` or `!`. For a sweep, read the script or the pattern, and a sample from each directory. Everything the phase names is there, and nothing beyond it. Take out what goes beyond it, or hold it for the row it belongs to.
3. **The five questions**, put to the diff: what can change while this runs, what a failed step leaves, who else writes this and who keeps a copy, where else it runs, and the empty, doubled, huge and slow cases. If the row adds a guard, what does the guard do to the next request that is not a duplicate?
4. **A row flagged `n`** has edited no existing test, unless its phase says it does. If a test had to change to pass, the row is not neutral: stop.
5. **The gate**, run by you: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:unit`, `npm run test:integration`; and `npm run build:web` with `npm run test:web` for a row flagged `W` or one that changes a `lib/` module the Angular app imports. Fix what fails, whoever caused it. If the fix is large, stop.
6. **The phase's own proof**: the checks its §6 entry and §7 name. Where they name the scratch instance, start it with `preview_start` (`quilltap-v4test-angular`, port 3006). Never stop or restart the dev server on port 3000, and never point a check at another instance. If the scratch server will not start because a dev server holds this checkout, defer the pass: it goes under "Waiting on the owner" in the runbook, and the queue carries on.
7. **`M`**: the three checks in step 3 of [/commit](commit.md); exports, the export schema, backups and `DDL.md`; `npm run build:schema-bootstrap` and `npm run build:cli-migrations`; then the migration run on V4test, with a backup of V4test first when it deletes or rewrites rows, and the counts before and after that §7 asks for.
8. **`P`**: the bundles are rebuilt (`npm run build:plugins`) and in the change; an SDK change has its version bumped by semver.
9. **`C`**: the CLI's generated bundles are current; nothing is published by hand.
10. **`!`**: a second review by a fresh subagent that is given the phase entry and the diff, not your reading of them, and asked what is wrong. Then the human looks at the diff before it lands.
11. **Docs and privacy.** The CHANGELOG entry is there and plain. The help pages say what the app now does. Nothing from the human's instances is in a tracked file, and nothing from a private security finding. `npm run lint` has passed its spelling sweep.

## Bugs

The owner asked for an issue for each bug, filed without asking per issue (decision 3).

- **File when the failing test has proved it**, before the commit that fixes it: `gh issue create --label bug`, with the Bug form's headings in the body (Severity, Who it bites, How it was found, Symptom, Root cause, Why it survived, Class, Fix site, How to verify). "How it was found" is the 5.1 backend audit and the ledger id. Class is one option of the form, copied as the form words it. The Fix site is known, so fill it in.
- **One issue per ledger item**, not per site: the ledger has already merged the reports of one defect. An item struck because its test passed on `HEAD` gets no issue; the spec's §4 says it was struck.
- **Nothing from an instance** in an issue, and **nothing from a security finding**: those are never filed. Their record says only "private findings: see .claude/plans/".
- **A bug found on the way** that the row does not fix is filed the same way and added to the ledger and to the spec that should own it.
- The commit body has a `Fixes #N` line for each issue the row closes.

## Commits

**One row is one commit** (one per part, for a row marked *(parts)*), made with [/commit](commit.md)'s checks. The subject ends with the row id in parentheses:

```text
fix: a strict read of stored files now fails when the read fails (S1.P1)

Fixes #1170
```

Two things may commit: you, and the committer agent of an [unattended stretch](#an-unattended-stretch) (decision 15). An implementing or reviewing subagent never commits.

- **On `main`:** the owner gave a standing go-ahead for this refactor's rows on 2026-12-28 (decision 1), and running this command renews it for the session: a row is committed when its checks pass. If the owner says otherwise in this session, that stands. The pre-commit hook stops the dev server; say so in the stage report.
- **On any other branch:** commit each row when its checks pass, without a version bump. In a cloud session, push and open the pull request as CLAUDE.md says, and never merge it.
- **A cloud session or worktree that finds itself on `main`, `bugfix` or detached** makes a branch first (`git switch -c claude/refactor-5-1-stage-<n>`).

Never start a row on top of an uncommitted one. Never push a protected branch, never tag, never start a release.

## An unattended stretch

The owner chose this on 2026-12-28 (decision 15): with about 450 rows, a row need not pass through the coordinator's hands before it lands, provided the coordinator audits each stage.

**Which rows.** Consecutive rows of the queue that are flagged neither `M` nor `!`, whose Needs are met, and whose proof is not a live pass that cannot be deferred. A stretch ends at the first row that is flagged, and at the end of a stage.

**How.** One workflow, one row at a time, never two writers at once. For each row:

1. **An implementer** (`opus`; `sonnet` for a sweep that follows a list) gets [the brief](#the-brief) and does the row: failing tests first, then the change, its docs and its records. It commits nothing.
2. **A reviewer**, a fresh agent that is given the phase entry and the working-tree diff and not the implementer's account, checks the diff against the phase, puts the five questions to it, and checks that each new test failed before the fix: it reads the output the implementer recorded from the run before the fix, and runs the test again now. It never stashes or reverts to do so. It answers pass, or a list of defects. Defects go back to an implementer once; a second failure ends the stretch at this row, with the tree left as it is for the coordinator.
3. **A committer** runs the gate (`npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:unit`, `npm run test:integration`, and the web build and specs for a `W` row), fixes nothing itself, and on a green gate files the row's bugs as [Bugs](#bugs) says, puts the issue numbers into the spec's Items table and the runbook's Closes cell, stages the row's files **by path** (never `git add -A`, `git add .` or a directory that may hold another's work), and commits with [/commit](commit.md)'s checks: the CHANGELOG entry, the version bump on `main`, no credit lines, the subject ending in the row id, a `Fixes #N` line per issue. A red gate ends the stretch at this row.

A row that reaches a stop (a decision, a bug outside the row, a spec that is wrong about the code, a security finding) ends the stretch there, uncommitted, with its report.

**The audit.** Before the next stage starts, you: list the stretch's commits (`git log --oneline`) against the queue, one commit per row and nothing else; read every diff of a row flagged `B` and a sample of each sweep; check that nothing from an instance or a private finding is in a tracked file or an issue; rerun the whole gate yourself; and check the records (the spec's §9, the runbook's cells, the CHANGELOG). A defect found in the audit is a follow-up row placed next in the queue, not an amended commit. Say what the audit found in the stage report.

## Lanes

On 2026-12-28, with nine rows landed at about nineteen minutes a row, the owner asked for the run to be made parallel wherever it could be. Rows are now built side by side in **lanes**, and land on `main` one at a time.

**Set aside on 2026-12-30 (decision 24).** The owner asked for one row at a time for the rest of that week, with no lane runs: a row is built by one writing agent (a single clone may serve as its bench), read by its two readers, gated on `main`, landed, recorded and pushed before the next starts, and the push's CI is checked while the next row is built. Ask the owner before starting a lane run again. What follows describes the lanes as they ran until then.

**From 2026-12-31 (decision 25):** two rows may be in hand at once, each with its own writing agent in its own bench clone (`lane-1`, `lane-2`) and its own readers. They land one at a time: the first is committed and pushed after the whole gate; the second is then brought into `main`'s tree on top of it and gets the whole gate of its own. Rows that change the same files are not taken together; a generated bundle both changed is built again at the landing. Readers of one row keep the machine quiet while the other row's gate runs. There are still no lane runs.

**From 2027-01-01 (decision 26):** a row flagged neither `!` nor `M` has one reader, who does both readings: the diff against the phase, and what the change breaks for callers, screens and siblings. A row flagged `!` or `M` keeps two separate readers. A brief for a coding tool outside the run is written by one agent that reads the code and writes the failing tests; the row is not built first to prove the brief.

**What a lane is.** A plain clone of the repository in its own folder outside this checkout (`~/source/qt51-lanes/lane-<n>`), on its own branch (`refactor-5-1/lane-<n>`), with a copy-on-write copy of `node_modules`. It is not a git worktree and nothing is stashed: the rule against worktrees and `git stash` with agents stands. A lane has no pre-commit hook and never bumps the version. The lanes are scratch: a lane is reset to `main` before each row.

**How a row runs.** Steps 1 to 3 of [an unattended stretch](#an-unattended-stretch) happen inside the lane, with these differences:

- The implementer first resets the lane to the newest state of `main` that has passed the whole gate, and reads the coordinator's notes for the row (a private file per row, which a triage may add to while a run is going). It edits only its own spec file, adds one line to the CHANGELOG and changes no other line of it, and never edits the runbook.
- Two readers go through the diff side by side: the ordinary second reader, and one whose only question is what the change breaks for callers, screens and siblings that worked before it. Up to three rework rounds follow; from the second, the implementer is told to close the class, in one of two ways. Where the rule fits inside the row (about ten places or fewer, in the area its phase names, owned by no other row), it gets a door and a gate. Where the rule is wider than the row, the row stays inside its phase: it takes back what it changed outside the phase, narrows every sentence it adds to what the diff does, and lists the other places, with the row that owns each, for the coordinator. A row that grew past its phase was read again from the start each time and stopped twice on 2026-12-28.
- The committer runs the lane's gate: lint, both type checks, and a test step (`tools/lane-tests.sh`) that runs the suites depending on the files the row changes, every test that reads source files, directly or through a helper (`tools/source-readers.js` finds them), and the architecture tests. It runs the whole suites only when the row changes something every test rests on. For the Angular app it builds the app and runs the specs the row changed or added and the spec beside each web source the row changed (`tools/lane-web-tests.sh`); the whole web suite runs on `main`. Ten lanes each running the whole suites for every row kept every processor busy and doubled the time of every step, so the whole suites now run on `main` for every batch. The committer then files the row's bugs, and makes one commit on the lane branch: no version bump, no runbook edit. A red gate goes back to an implementer once, with the gate's output.
- **Landing.** One step at a time on `main`: the lane's commit is cherry-picked. If it does not apply, nothing on `main` changes; the lane rebases the row onto `main`, resolves the conflict so that both changes stand, runs the whole gate again and offers the row again (twice at most). Some conflicts are settled at the landing, by `tools/land-settle.sh`, and need no second lane gate. The endpoint reference in `docs/developer/API.md` is generated, so it is written again from the merged code. A spec, a rules page, a help page or the changelog keeps a paragraph or a table row on one line, so two rows that changed different sentences of it conflict by line only: they are merged word by word, and text that both rows added at one place is kept, the text on `main` first. A count list under `architecture/` is merged key by key. If anything is left in conflict after that, in those files or in code, the pick is undone and the row goes back to its lane. When a rebased row fails a test that `main` fails without it, the fault belongs to a row that landed and is not gated yet: the run gates `main` at once, which mends it or halts the run, and offers the row again without counting that try.
- **The gate on `main`.** After every eight rows, and at the end of a run, the whole gate runs on `main`. It is the first run of the whole suites over those rows, so a red gate may belong to one row by itself as well as to two that do not agree. On green, one `docs:` commit writes those rows' runbook cells, the Status line and any deferred live passes, and bumps the version. On red, one fix-forward attempt is allowed (a `fix:` commit naming the rows); if that does not settle it, nothing more lands and the coordinator takes over. A test that failed only because it depends on timing (a fixed sleep, a race with background work) is mended in the test, which is made to wait for the condition it asserts; when nothing can be found to mend and the suite passes alone three times, the gate is run once more as it stands. While the gate on `main` runs, no new lane gate starts. A run that halts lets its lanes finish and parks each finished row under `refactor-5-1/hold/<row>`; the coordinator lands those that still apply and runs the whole gate before the next run.
- **Counting gates.** Some gates count, file by file, what is left of an old way, and fail on a count above or below the number in their list: `architecture/repository-failures.json` (hidden repository failures, and the two strict ways that S1.P28 folds into the default), `architecture/repository-mocks.json` (repository mocks made by hand) and `architecture/read-or.json`. A row lowers a number in the change that earns it. One exception holds until S1.P28: a row outside the S1 sweeps that needs a read to throw on failure, where no strict reader exists, may add a strict scope (or a `withRepositoryFallbacks` that keeps detached work out of one) or a call to an existing `OrThrow` finder, and sets that file's `strictScope` or `orThrowCalls` number to the new count in the same commit. It never raises `fallbacks`, `silentCatches`, `literalCatches` or `orThrowNames`, and a new or changed test uses `fakeRepositories`, never a mock made by hand. The coordinator's notes carry this rule to every row.

**What runs together.** A row starts when every row it needs is on `main` and has passed the gate there. At most two rows of a spec are in flight at a time, and three of S1, whose sweeps go folder by folder: rows of one spec share its file and much of their code, and what they share in documents and count lists is settled at the landing. A run can be limited to a list of rows, as D21 does for the foundations; the rest are skipped, and so is a row that is out with a coding tool outside the run (D23). Among the rows that are ready, the order is: a row that a chain of fifteen or more rows waits on, then stage 1, then the follow-up rows, then stages 2 and 3; within each, the row with the longest chain of rows waiting on it.

**A row that stops** (a decision, a spec that is wrong about the code, a security finding, checks failed twice) does not stop the others. Its unfinished work is kept under `refactor-5-1/blocked/<row>`, the rows that need it wait, and the coordinator settles it. A row that stopped only because its second reader still held a defect open is carried on by the next run: any lane brings the kept commit onto the newest green state of `main` and goes on from the reader's open defects.

**Flagged rows** (`M` and `!`) follow [Stops for the human](#stops-for-the-human). For a flagged row the second of its two readers is the risk reader, who also asks what is left when a destructive step stops halfway and what a migration does to rows an older version wrote.

**The audit.** It no longer waits for a stage to end. As rows land, the coordinator checks `git log` against the queue (one commit per row, plus the records commits), reads the diffs of rows flagged `!` or `M` and a sample of the others, has an independent reader go through every other diff, and reruns the gate. A defect found in the audit is a follow-up row.

**Tools** (private scratch, under `.claude/plans/refactor-5-1/tools/`): `lanes-plan.js` reads the queue and simulates a schedule; `lanes-bake.js` writes the runnable workflow with the queue as it stands; `lanes.workflow.js` is the workflow.

**Live passes** run from a lane of their own, so a commit on `main` does not stop the server under test.

## Stops for the human

These are the only places the job waits. Everywhere else, carry on.

- An **`M`** row no longer waits for a go-ahead (decision 18, 2026-12-28). It is built and checked like a high-risk row. Then a prover inside the run boots its commit on a copy of the scratch instance and on a copy of a large instance (one proof at a time, in a clone of its own, beside a control boot of the code just before it) and compares the row counts before and after with what the migration's own rule gives. If the proof passes, the row lands; if not, its commit is held under `refactor-5-1/hold/<row>` for the coordinator. The table of every migration's results goes to the human before they next start one of their own instances on this code: that start is what runs the migrations there.
- A row flagged **`!`** no longer waits either (decision 17, 2026-12-28). It gets two separate readers, one of whom asks only what the change can break, and the full gate; then it lands. The human reviews afterwards from a list the coordinator keeps: each row's plain summary, and what the risk reader said to look at. Nothing is pushed, so a row can be reverted before it leaves the machine.
- A step **only the human can take**: a push, an `npm publish`, a desktop-shell run, a dev server in the way of a live pass that cannot be deferred.
- Anything **outward-facing** other than filing a bug as above: pushing, opening a pull request, closing or commenting on an issue. After the human pushes, list the issues the pushed rows closed and ask once whether to add each closing comment.
- A **decision**: the spec's choice cannot be built as written; the row needs a choice the spec did not make and it is more than a detail; or the work would touch one of the twenty-six decisions.
- A **security finding**. Write it under `.claude/plans/`, tell the human, and put nothing about it in a tracked file, an issue or a commit message.
- A row that has **failed its checks twice** after rework.
- **The human is using the app.** The dev server serves a saved change under `lib/` and `server/` on the next request, and a save under `web/src` reaches the open page at once. If the human says they are working in the app, hold source edits until they say otherwise; docs can go on. Ask before a `W` row's first save in a session. On 2026-12-28 the human said that no dev server of theirs runs during this job, so this stop is lifted until they say otherwise.

Do not stop for what the spec settles; for a name, a file's place or a test's shape inside the row; for line numbers that drifted; for a site the spec missed that plainly belongs to the same sweep (list it in the report); for an item struck because its test passed; or for a small failure the gate turns up that was there before (fix it and say so).

When you stop, say what you need and what the human should tell you when it is done. If the stop holds only this row, and no finished row is waiting for its commit, take the next row whose Needs are met.

## When a decision changes

The human may overrule a spec's choice at any time, and a row may force a choice the spec did not make.

1. **Change the spec first.** In §8, move the item under the owner's decisions with the date and the new decision, or add it there. Then fix every place in §5, §6 and §7 that states the old choice; search the spec for it. If a sibling spec leans on the old choice, fix that too.
2. **Change the runbook** if the order, a Needs cell, a flag or a row is affected, and add a line to its log: the date, the row, the decision, what changed.
3. **A row that has landed is not rewritten.** Add a follow-up row to the queue straight after the current one, and note it in the log.
4. **A choice you make yourself**, small and inside the row, goes in the spec's §9 as a departure with its reason. If later rows will lean on it, add it to §8 under "Settled in this spec", marked "(during the run, YYYY-MM-DD)".

These edits go in the row's commit, or in a docs commit of their own when no row is in hand.

## Records

Update them as each row finishes, not at the end. They land in the row's commit.

- **The spec's §9 Outcome**: the date, what landed, each departure from the plan and why, each item struck. Do not edit the spec's Status line: it says where the log is, and the coordinator changes it when the spec's last row lands. A line that listed the landed rows was the commonest conflict between two rows of one spec. In §4, give each closed item its issue number.
- **The runbook**: the row's Done cell and Closes cell (the issue numbers), "Waiting on the owner", and the log.
- **`docs/CHANGELOG.md`** and the docs listed in [update-documentation](update-documentation.md), as for every commit. A spec's own entry in that list changes when the spec's first row lands and when its last does, as its Status line does. Give it no count of phases or rows.
- **The rules file** for the area, in the row that builds or finishes a door: where the door is, and the gate that holds it.

Unfixed security findings never go in these records. They say only "private findings: see .claude/plans/".

## The status report

1. Where the queue stands: for each stage, rows done out of rows in it; the next row, and what it is waiting for, if anything.
2. Waiting on the human, from the runbook.
3. Since the last release (`scripts/last-release-tag.sh`): the rows landed, with the `B` rows marked for the release notes.
4. Issues: how many ledger items are closed, struck and open, and which rows close the rest.
5. Decisions changed during the run: how many, and the latest three from the log.
