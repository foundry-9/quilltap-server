# Release checklist: Migrations

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, audit and fix modes, testing and commits apply. The audit and the fix run in a subagent; the [real-data upgrade](#real-data-upgrade-coordinator-with-the-human) at the end runs in the coordinator's own session, because it needs the human.

**Goal:** Two things are true of the release.

1. **A new instance runs no migration.** Its three databases are created at the current schema and the migrations are recorded as settled, unrun (#712). The only ones that run are the few marked `provisionsNewInstance`, and that list does not grow.
2. **Every migration added this cycle is correct and leaves nothing behind.** It brings an instance of the last release to exactly the schema a new instance is created at, answers and runs safely on any database it can meet, is recorded, and does nothing at the start after.

Read [data-and-jobs.md](../../docs/developer/rules/data-and-jobs.md) ("Writing migrations" and the paragraph above it) and [migrations/README.md](../../migrations/README.md) first. They hold the rules this step checks; this brief does not repeat them.

## Scope

```bash
LAST_TAG=$(scripts/last-release-tag.sh)   # rel/X.Y.Z on main-line branches; never a dev tag
# The migrations no release has shipped yet: this step's subject
node scripts/check-migration-labels.mjs --list | awk -F'\t' '$3 == "(unreleased)"' | sort -u
# Their files, and every released migration whose file changed this cycle
git diff --name-status "${LAST_TAG}"..HEAD -- migrations/scripts migrations/lib migrations/index.ts migrations/state.ts migrations/bootstrap
# Other things that change what a database holds: DDL modules, and tables or indexes a repository makes on first use
git diff --name-only "${LAST_TAG}"..HEAD -- lib/database/backends/sqlite lib/schemas 'lib/database/repositories/**'
```

With `--whole-tree`, part 4 below reviews every registered migration, not only the unreleased ones. Parts 1 to 3 always cover the whole registry.

## Audit (read-only)

Edit nothing. The suites below build throwaway instances under the OS temp folder and touch no real one.

### 1. The standing guards pass

```bash
node scripts/check-schema-bootstrap.mjs          # the snapshot lists exactly the registered migrations
node scripts/check-migration-labels.mjs          # every introducedInVersion is the release that first ships it
node scripts/build-cli-migrations.mjs --check    # the CLI's bundled migration list is current
npm run test:integration -- __tests__/integration/migrations
```

The five suites, and what a failure of each means:

| Suite | A failure means |
|---|---|
| `bootstrap-matches-chain` | The snapshot is stale, or a new instance differs from a chain-built one in schema, rows or ledger. It also fails when a new instance runs any migration that is not a provisioner. |
| `fresh-boot-settles` | A first start leaves a migration unrecorded. |
| `should-run-never-throws` | A `shouldRun` throws on the current schema (#744). |
| `rerun-leaves-schema` | A migration puts back a table, column or index a later one removed (#746, #762). |
| `upgrade-from-last-release` | See part 3. |

A stale snapshot is a finding to fix (`npm run build:schema-bootstrap`), never a reason to skip the comparison. A crashed Jest worker is a finding, not a flake.

### 2. A new instance runs no migration (#712)

`bootstrap-matches-chain` proves the mechanism. Check what it cannot: that the exceptions have not grown.

1. List the provisioners now and at the last release:
   ```bash
   grep -rl 'provisionsNewInstance: true' migrations/scripts | sort
   git grep -l 'provisionsNewInstance: true' "${LAST_TAG}" -- migrations/scripts | sed 's/^[^:]*://' | sort
   ```
   An empty second list means the last release predates the flag (4.19.0 and earlier); the expected set is then the baseline. The expected set is the three document-store provisioners (`provision-general-mount-v1`, `provision-user-uploads-mount-v1`, `provision-lantern-backgrounds-mount-v1`). **A provisioner added this cycle is a finding**: seed data belongs in a start-up step, so that a new instance runs no migration for it. Report it with what it provisions and where a start-up step would do the same.
2. Confirm the snapshot covers every registered migration (part 1's first command). A migration the snapshot does not list runs on every new instance, as on an upgrade; the lint check is what stops that shipping.
3. Look at the diff of `migrations/index.ts`, `migrations/bootstrap/` and `migrations/lib/baseline.ts` since the last release. Any new path by which the runner declines the bootstrap for a wholly new instance, or runs something after it, is a finding unless `bootstrap-matches-chain` was extended to cover it.
4. For each file from the third Scope command that adds or changes a table, column or index (a DDL module, a repository's `onTableEnsured`, a Zod schema field a repository writes as a column), confirm the snapshot changed with it in the same range. `bootstrap-matches-chain` catches the ones a repository makes on first use; a top-level schema field with no column behind it is caught by nothing, and its first write fails, so check each new field against [DDL.md](../../docs/developer/DDL.md).

The [startup](startup.md) step confirms the same thing on a live instance, from its log.

### 3. An instance of the last release upgrades cleanly

`upgrade-from-last-release` creates an instance from the schema snapshot in the last release's tree, with that release's migrations settled, and starts the current code on it. It prints which of the new migrations ran, which had nothing to do and which are waiting, and fails when one fails, is deferred or cannot answer, when the upgraded schema differs from the current snapshot in any of the three databases, or when a second start runs anything.

```bash
npm run test:integration -- __tests__/integration/migrations/upgrade-from-last-release
```

- Copy the printed list into the report. Every unreleased migration from Scope must be in it. One that **had nothing to do** and is meant to change the schema is a finding even if the suite passes.
- A migration listed as **not recorded (waiting)** has `skipMeansNotYet`: it waits for a start-up task the suite does not run. Name the task and the flag it sets, and check the task exists and sets it. Such a migration is proved only by the real-data upgrade.
- **If the suite reports itself skipped**, it had no released snapshot to start from (the last release predates #712, or the checkout has no release tags). Say so plainly in the report: this part is then **not covered** by the suite. To cover what can be covered, start from the oldest commit that has a snapshot, and say which migrations that leaves out:
  ```bash
  FIRST=$(git log --diff-filter=A --format=%H -- migrations/bootstrap/current-schema.generated.json | tail -1)
  UPGRADE_FROM_REF=$FIRST npm run test:integration -- __tests__/integration/migrations/upgrade-from-last-release
  ```
- The tables in this suite are empty. It proves the schema, not what a migration does to rows; that is part 4 and the real-data upgrade.

### 4. Each new migration, read

For every unreleased migration, read the whole file and answer each line. "Yes" needs the line of code that makes it so.

**It is registered and described**

- In `migrations/scripts/index.ts`, with an id no other migration has, and `dependsOn` naming every migration whose result it reads.
- A `PRETTY_LABELS` entry in `lib/startup/prettify.ts`, in the house voice; every loop over rows calls `reportProgress`.
- Debug logging on each path, and an error log that names the migration on failure.

**`shouldRun` is safe and honest**

- It checks that every table and column it names exists before it prepares a statement.
- Its `false` means "nothing to do", or the migration sets `skipMeansNotYet: true`.
- After a successful `run`, it answers `false`. After a failed one, it still answers `true`.
- If it adds a column or creates a table that a later migration drops, it asks `columnRetiredBy` / `tableRetiredBy` first. If it drops one, the migration that created it has that guard, added in the same change.

**`run` is correct**

- Schema and data changes that must hold together are in one transaction. A failure partway leaves the database as it was or in a state `shouldRun` recognizes and `run` can finish.
- It reads legacy rows raw, not through a repository that validates against today's schema or overlays a vault or store on the row.
- It writes through live repositories only after `openMountIndexForRepositories()`, and never reads back what it wrote through a buffered path.
- A large table is read a page at a time (`forEachPageByRowid`), not with one `.all()`.
- `resumable: true` is set only on a data pass over rows that are already valid, which nothing later in start-up depends on.
- It returns a failed `MigrationResult` on error; it does not throw past the runner or report success for work it skipped.
- It does not set `provisionsNewInstance` (part 2).

**It is tested with the rows it exists for**

- A unit test under `__tests__/unit/migrations/` runs it against rows in the old shape, the edge cases among them (no rows, a NULL or malformed JSON value where it parses one, a row already in the new shape), and asserts the rows afterwards. A migration that rewrites, moves or deletes rows with no such test is a finding.
- The test runs it twice and the second run changes nothing.

**It leaves nothing behind**

- No scratch object survives it: no `*_new`, `*_old`, `*_backup` or temporary table, no index or trigger on a dropped table, no orphaned full-text table. Check its drops against `sqlite_master` in the test, or against the snapshot diff.
- A file it writes to disk (a pre-drop snapshot, an archive of imported files) has an owner that removes it: name the later migration or maintenance step. Cleartext copies of encrypted data above all.
- Rows that pointed at what it removed are rehomed or deleted: foreign ids in other tables, in the other two databases, and inside JSON columns.
- A table or column it drops is gone from the Zod schema, the repository, backup and restore, the `.qtap` export and its schema, and the CLI. A column it adds is in all of them (the **backup-restore** step checks its half; say what you saw).
- The snapshot was regenerated after it (`git log -1 --format=%h -- migrations/bootstrap/current-schema.generated.json` is no older than the migration's last schema-changing commit), and `packages/quilltap/lib/migrations.generated.js` lists it.
- [DDL.md](../../docs/developer/DDL.md) shows the schema it leaves. `docs/CHANGELOG.md` has an entry for it. A help page covers anything a user will notice.

### 5. Released migrations that changed

A migration a release has shipped is already recorded on every instance that ran it; changing its code changes nothing there. For each file under `migrations/scripts/` marked `M` in Scope whose migration is **not** unreleased, read the diff and sort it:

- **Guard or refactor only** (a `shouldRun` that no longer throws, a retired-column guard, a moved helper, logging): fine. Say so.
- **`run` now does something different to rows or schema**: instances that already ran it keep the old result. That is a finding unless a new migration, or a start-up repair, brings them to the same place. Name it.
- **Retired** (`retiredMigration`): confirm the id is still registered, and that nothing still depends on the work it used to do.
- **`introducedInVersion`, `dependsOn` or an id changed**: a finding unless the label check demanded it. An id that changes is a new migration to every existing ledger.

## Fix

Fix what is clearly a defect, each with a test that fails without the fix:

- A stale snapshot or CLI list: `npm run build:schema-bootstrap`, `npm run build:cli-migrations`. Never edit either file by hand.
- A missing guard, label, progress call, log or test: add it.
- A defect in an **unreleased** migration: fix the migration itself. No instance of a release has run it. Dev builds have, so say in the report what an instance that ran the broken version is left with, and add a repair if that is not nothing.
- A defect in a **released** migration: do not rewrite what it does. Add a new migration (labelled with this release) or a start-up repair for the instances that already ran it, and the guard that stops the old one doing it again.
- A leftover the cycle's migrations created on existing instances (a resurrected table, a snapshot file on disk): a new migration that removes it, guarded so it never removes data.

After any fix, run part 1's four commands again, `npx tsc` and the tests you touched. Report, do not fix: a new provisioner, a change to how the runner or the bootstrap decides, anything that would delete user data, and anything design-heavy.

## Real-data upgrade (coordinator, with the human)

The suites prove the schema on empty tables. Whether a migration is right about real rows is proved only on real rows. Do this part when the cycle has a migration that rewrites, moves or deletes rows, when part 3 was skipped or left a migration waiting, or when the human asks for it. Otherwise record it as "not needed: no data migration this cycle".

**Ask the human once**, after the audit, saying which migrations it would prove: is there a copy of a real instance, last started on the last release, that may be upgraded? It must be a copy they are willing to lose. If they say no, record "not run (declined)" with the list of migrations left unproved, and put that list in the final report. Then:

- **Never the live instances, and never their only backup.** Work on a clone of the copy (`cp -c` on APFS), made before anything starts: a live instance prunes its backups while you work. The three databases must come from the same start; a main database beside an older mount index shows up as missing vaults, not as a migration bug.
- **No outbound network.** An old database carries live API keys, queued jobs and scheduled work, and a start will try to run them. Start the server inside a sandbox that denies outbound connections except to localhost (`sandbox-exec` with a profile denying `network-outbound`), and expect embedding and provider failures in the log as noise.
- Confirm the clone really is on the last release before the first start (`npx quilltap migrations pending --data-dir <clone>` lists the cycle's migrations, and `npx quilltap db backups` or `instance_settings.highest_app_version` names the release).
- Run it as the [startup](startup.md) step runs its instance: its own port, its own launch entry, `preview_start`, never Bash, never port 3000. One dev server per checkout (they share `.next/`): not while another preview of this checkout is running.
- **Start it three times.** A migration that waits on a start-up task runs on the start after the task. After each start read the migration lines of the server log: every failure, deferral and warning is a finding.
- After the third start:
  ```bash
  npx quilltap migrations pending --data-dir <clone>           # each id left is one whose shouldRun said no; account for every one from this cycle
  node scripts/compare-instance-schema.mjs --data-dir <clone>  # the upgraded schema against a new instance's
  ```
  Every **extra**, **missing** or **different** line from the comparison is a loose end until explained: a table that should have been dropped, a column an old release added and nothing removed, an index only old instances have. Column order alone is not one.
- For each data migration, check its work on the rows: counts before and after for the tables it touched (take the "before" from the untouched copy), and a handful of rows read through the app or the CLI. Check that nothing it was not meant to touch changed in number.
- Stop the preview, remove the launch entry, and leave the clone for the human to delete.

**Nothing read from a real instance goes into a tracked file**: not the ledger, the changelog, a test fixture, an issue or a commit message. Report mechanisms and counts only.

## Report

1. **New instance** — the five suites' results (pass and fail counts); the provisioner list now and at the last release; whether a new instance runs any other migration. One line: **no migration runs on a new instance beyond the N provisioners**, or what does.
2. **Upgrade from the last release** — the ref it started from, the printed list of new migrations with what each did, and the verdict. If the suite was skipped, **NOT COVERED**, why, and what the fallback run covered.
3. **Per migration** — one row for each unreleased migration: id, what it does, schema or data or both, **CLEAN** or the lines of part 4 it fails, the test that holds it, and what it leaves on disk or in other tables.
4. **Released migrations changed** — each file, sorted as in part 5, findings named.
5. **Findings** — severity (blocker / serious / minor), `file:line`, the instances affected (new, upgraded from which releases, dev builds only), and **FIXED** with its test or **FLAGGED**.
6. **Real-data upgrade** — run, declined or not needed; the release it started from; per start, the migrations that ran and any failure; what was left pending and why; the schema comparison's result; the row checks. No instance content.
