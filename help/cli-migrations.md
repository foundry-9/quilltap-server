---
url: /settings?group=data-maintenance
---

# Checking Migration Status from the Command Line

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

When Quilltap is updated, the structure of its data sometimes has to change: a new table, a new column, a cleanup of old records. These changes are called migrations. They run automatically each time the server starts, and the loading screen shows "Bringing the records up to date" while they work. You never have to start them yourself.

`quilltap migrations` is a read-only command-line tool for looking at the migration record. Use it to see which migrations an instance has already applied, and which are still waiting for the next start.

## What the tool can and cannot do

It can show you the list of migrations the instance has completed and the list of those it has not yet recorded. It cannot run migrations. The actual work happens only when the server starts. To apply pending migrations, start (or restart) Quilltap.

It opens the main database in read-only mode, so you can run it safely while the server is running.

## Commands

```text
quilltap migrations status          # counts, the latest migration, and the not-yet-recorded list
quilltap migrations pending         # only the not-yet-recorded list: what the next start would run
```

Before version 4.17, `quilltap migrations run --dry-run` showed what the next start would run. That spelling still works until version 4.19.0: it runs `quilltap migrations pending` and prints a one-line note on standard error. `quilltap migrations run` without `--dry-run` refuses, points you at `migrations pending`, and exits with status 2. There is no way to apply migrations from the command line.

Both commands accept these options. `--json` and the instance flags can go anywhere on the line. A flag a command does not take, or one placed before the command's words, stops it with exit status 2 and a message that says what went wrong.

| Flag | Meaning |
| --- | --- |
| `-i, --instance <name>` | Use an instance from your registry. |
| `-d, --data-dir <path>` | Use a specific instance folder. Do not combine with `--instance`. |
| `--passphrase-file <path>` | A file that holds the instance passphrase, if it has one. If you leave it out and one is needed, the tool uses the passphrase stored for a registered instance, then `QUILLTAP_DB_PASSPHRASE`, and otherwise asks for it. |
| `--json` | Print JSON, for scripts. |
| `-h, --help` | Show the help text. `quilltap help migrations status` prints the same. |

Without `--instance` or `--data-dir`, the tool uses the `QUILLTAP_DATA_DIR` environment variable if it is set. Otherwise it uses your default registered instance, then your operating system's standard location. If your default instance's folder no longer exists, the tool prints a warning and uses the standard location. [Managing Instances with quilltap instances](cli-instances.md) has the full rules.

## Reading the output

`status` prints three counts and the most recent migration:

```text
Migrations in source:     278
Recorded as applied:      277
Not yet recorded:         1  (may include migrations whose shouldRun() returns false on this instance)
Most recent applied:      <migration id> at 2026-01-14T09:22:10.100Z

Not yet recorded as applied:
  <migration id>   <short description>
```

- **Migrations in source** is the number of migrations that this version of Quilltap contains.
- **Recorded as applied** is the number the instance's database has recorded as done. If the instance has recorded migrations that the current version no longer contains, the tool adds "retired from active list" and the count. Retired migrations are normal and need no action.
- **Not yet recorded** is the number of migrations in the source that the database has no record of. The server decides at startup whether each of them actually has work to do. A migration may be on this list and still be skipped, because its own check finds nothing to change on this instance. The command-line tool does not run those checks, so it cannot tell "will run" from "will be skipped". That is why `run --dry-run` says "would run on next startup" for everything on the list.

`pending` prints only the not-yet-recorded list, or "No pending migrations." `run --dry-run` prints the same list under the heading "Dry run: N migrations would run on next startup", or "All migrations have been applied."

With `--json`, `status` reports, in `data`, `sourceTotal`, `recordedApplied`, `pending`, `retired`, `pendingList`, `retiredList` and `mostRecent`.

A brand-new instance that has never been started has no migration record yet. Every migration shows as not yet recorded until the first start.

## When to use it

- **Before an upgrade,** to see what an instance has already applied.
- **After a failed start,** to see how far the migrations got. Then read the log with `quilltap logs --stream error` for the reason.
- **To confirm a catch-up,** after a migration that could not finish on one start and was expected to finish on the next.

## What happens when a migration fails

Most migrations are required. If one fails, the server stops starting and writes the reason to the log, rather than let you work with a half-updated database. Fix the cause shown in the log, or restore a recent backup, and start again.

Some migrations are long cleanup jobs on data that is already usable. If one of those cannot finish, the server records the problem in the log, does not mark the migration as done, and carries on starting. The next start picks the work up again.

## Damaged tables are checked at every start

A migration that has been recorded as done is never run again. So a table damaged afterward, for example by a hand-edited column or a bad restore, used to go unnoticed, and the Scriptorium would show up empty with no explanation.

To catch this, at every start Quilltap checks the tables behind the document stores, the LLM logs and the help index, and confirms that each is a proper table with all the columns it needs. If one is damaged, the server still starts, so that you can restore a backup. The log names the damaged table as an error, and the health check at `/api/health` reports a `structure` entry as degraded, with each problem listed. Until the table is repaired, reading from it returns nothing. Restoring from a recent backup is the usual fix.

## If something goes wrong

**"Error opening database".** The tool could not open the main database. Check the instance name or path. If the instance has a passphrase, supply it as above. If the instance lives in a cloud-synced folder, see the file-verify page.

**Pending migrations remain after a start.** Open the log with `quilltap logs --stream error` and look for "Migration failed". A migration may also be listed only because its own check decided there was nothing to do.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Reading Logs from the Command Line](cli-logs.md) — see why a migration failed
- [Downloading Cloud-Evicted Files with file-verify](cli-file-verify.md) — when a database in a synced folder will not open
- [Backup and Restore](system-backup-restore.md) — restore an instance after a failed update
- [Instance Registry](cli-instances.md) — name the instances you check
