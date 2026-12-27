# Release checklist: Open Bugs

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on testing and commits apply. Runs in the coordinator's own session, not a subagent: its whole point is to ask the human. It runs first (after the optional **bug-hunt**), so that every fix it leads to passes through the audits, the tests step, the verification gate and the startup test like any other change in the release.

**Goal:** Before the release work starts, look at every open bug, work out which can be fixed now, and **ask the human what to do with each**. Nothing is fixed, closed, commented on or filed without their answer.

## Gather

1. Open bug issues ([how bugs are filed](../../docs/developer/rules/workflow.md#filing-bugs)):
   ```bash
   gh issue list --state open --label bug --limit 200 --json number,title,labels,createdAt,updatedAt,body
   ```
   If `gh` is not signed in or the repository has no remote here, say so and ask the human how to proceed — do not skip the step quietly.
2. The findings handed over by the **bug-hunt** step, if it ran.
3. Unfixed private findings in `.claude/plans/` (untracked, so present only in the checkout where they were written). Read them; never copy their content into a tracked file or an issue.

## Triage

Sort each bug into one group. Read the issue's Root cause and Fix site, then **read the code at that site** — an issue written two releases ago may describe code that has since moved or been fixed. This reading can be handed to read-only subagents, a batch of issues each.

- **Workable** — the cause is known (or you found it), the fix site is clear, and it needs no decision from the human beyond "yes". Give a size: small (an hour, one file), medium, large.
- **Probably already fixed** — the code at the fix site no longer has the defect. Name the commit that fixed it if you can find it.
- **Needs a decision** — fixable, but the fix is a design choice or changes behavior a user relies on. Say what the choice is.
- **Needs information** — cannot be reproduced or located from what the issue says. Say what is missing.
- **Not for this release** — large, risky this close to a release, or blocked on something else. Say why.

## Ask

Show the human one table — number (or "hunt" for an unfiled finding), title, severity, group, size, and your recommendation — sorted with blockers and workable bugs first. Then ask what to do, group by group, with `AskUserQuestion` where the choices are few enough and in plain text where they are not. The answers available for each bug:

- **Fix now** — in this walk, before the audits.
- **Defer** — leave it open for a later release. For a hunt finding, this means *file it* as an issue (Bug form), and filing is outward-facing: the human's yes to "defer" is the yes to file, and you show the issue text first.
- **Close** — already fixed, not a bug, or won't fix. Closing or commenting on an issue is outward-facing; do it only for the issues the human named, with a comment that says why (and the fixing commit, for one already fixed).
- **Drop** — for a hunt finding the human judges not worth an issue.

Then end your turn and wait. Do not start fixing on a guess at the answer.

## Fix what was approved

One bug at a time, in the order the human gave or by severity. Each fix can go to a subagent, briefed with the issue, the triage notes and the fix site:

1. Fix the root cause at the fix site — not the symptom.
2. **Fix the class, not the report** ([fault-classes.md](../../docs/developer/rules/fault-classes.md#fixing-a-bug-the-class-not-the-report)). Name the rule the bug breaks, then look at every place that rule applies: the function's other callers, the sibling tools, routes, providers and surfaces, and the opposite direction (source and destination, create and overwrite). Put the fix in the door they share, or fix each sibling here. If the fix adds a guard (a wait, a drop, a dedupe, a refusal), check what it does to the next request that is not a duplicate. A sibling too large for this fix is a new finding: report it, and it goes to the human like any other.
3. Add a regression test that fails without the fix, and one for each neighbor you looked at: the other input, the other order, the second caller. A test that asserts the faulty result is changed, and the report says so.
4. Correct the comments, rules files and help pages that state the old behavior.
5. Add a `docs/CHANGELOG.md` entry (plain voice) and a `help/*.md` update if the change is user-visible.
6. Run `npx tsc` and the tests you touched.
7. The commit message carries `Fixes #N`. On an unprotected branch the coordinator commits each fix on its own; on `main` or `bugfix` it is left for the human's `/commit`, and the ledger lists the issue numbers so the message can carry them.

A fix that turns out larger or riskier than its triage said goes back to the human before it goes any further.

## Report

The table again, with each bug's outcome: **FIXED** (test, and commit if there is one), **DEFERRED** (issue number), **CLOSED**, **DROPPED**, or **STILL OPEN — awaiting the human**. For each fixed bug, say where the fix looked for siblings and what it found there: fixed with it, newly reported, or none. Count what is left open at each severity: an open blocker is a reason not to release, and the final report says so.
