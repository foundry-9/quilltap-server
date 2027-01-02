---
url: /settings?section=encryption-passphrase
---

# Database Protection

> **[Open this page in Quilltap](/settings?section=encryption-passphrase)**

Quilltap stores everything you create (characters, chats, memories, settings) in database files on your computer. This page explains how those files are encrypted, how to add a passphrase and an idle lock, what Quilltap does automatically to keep the files healthy, and what to do when something goes wrong. Most of it runs on its own; you only need to act if you want a passphrase, or if a problem appears.

To change the passphrase or the idle lock, go to **Settings**, open the **Security** group, and use the **Encryption Passphrase** and **Auto-Lock** cards.

## Encryption at rest

Every database file Quilltap creates is encrypted on disk with the ChaCha20 cipher, using SQLite3 Multiple Ciphers. A page that has been tampered with, or opened with the wrong key, is refused instead of being read as garbage.

What this means for you:

- Anyone who copies only the database files sees unreadable bytes. The standard `sqlite3` tool cannot open these files. Neither can the `sqlcipher` tool, because the files are not SQLCipher files.
- The key file sits in the same data directory (see the next section). If you have not set a passphrase, the key file is protected only by a passphrase built into Quilltap, so someone who copies the whole data directory can open it. Set a passphrase if that matters to you.
- When Quilltap encrypts a database that was not encrypted before (an upgrade from an older install), it keeps an unencrypted copy named `<database>.pre-sqlcipher.bak` beside it in case the conversion has to be undone. The next time Quilltap starts and the encrypted database opens with the key, that copy is deleted.
- Quilltap 4.5 to 4.19 left one or two unencrypted files in a `backup` folder in the data directory when they retired two old wardrobe tables: `pre-drop-outfit-presets.json` and `pre-drop-wardrobe-items.json`. Quilltap now deletes them when it starts. The one exception is a wardrobe file that may hold the only copy of a character's clothing (a character that had no document store of its own at the time, so none of that clothing is in its store now). Quilltap leaves that file in place and shows a notice once with its location, so you can move it somewhere safe or delete it yourself.
- The physical backups Quilltap makes (described below) are byte-for-byte copies of the encrypted files, so they are equally unreadable without the key.
- Encryption protects the files at rest. It does not hide anything from someone who can use Quilltap while it is running on your account. For that, set a passphrase and the idle lock.

## The key file and the key

The encryption key, which the setup screen calls your recovery key, is a 44-character string. Quilltap generates it the first time you run it and shows it to you exactly once, on the **Save your recovery key** screen (**Step 1 of 3** of first-run setup). The screen has a **Copy** button and a **Download as file** button, which saves the key in a text file named `quilltap-recovery-key.txt`, built in your browser. **Continue to Quilltap** stays greyed out until you tick **I've saved it**. Write the key down or keep the file somewhere that is not this computer, such as a password manager.

Treat the key and the downloaded file like a password. Anyone who has the key and a copy of your data can open the databases.

The key is also stored on disk in a file named `quilltap.dbkey`, in the `data/` folder of your data directory. For example, on macOS it is `~/Library/Application Support/Quilltap/data/quilltap.dbkey`. Things to know:

- There is one key file per instance, and all three databases open with it.
- If you move or copy your data to another computer, copy `quilltap.dbkey` with it. Without the key file (or the key itself), the databases cannot be opened.
- The file sits in `data/`, next to the databases, not in the folder above. A copy command aimed one level too high can appear to succeed while copying nothing useful.
- If you find a `quilltap-llm-logs.dbkey` next to it, that is a leftover from an older version. Nothing reads it, and it is safe to delete.
- Quilltap replaces the key file whole whenever it writes it, so a crash or a full disk during the write leaves the old file as it was. A hidden file named like `.quilltap.dbkey.<long id>.qtwrite` next to it is left over from a write that was cut off. Nothing reads it, and it is safe to delete.
- After a write, the key file can be read and written only by its owner (permissions 0600 on macOS and Linux), and it keeps the owner it had. A key file you have made read-only is not changed: the write fails, as it always has.
- Where the key file cannot be replaced (for example a key file mounted into a Docker container on its own, or a `data/` folder Quilltap cannot write to), Quilltap writes it in place as before, keeps its permissions, and logs a warning that the write was not protected against a crash. The command-line tool prints the same warning.
- If `quilltap.dbkey` is a symbolic link, Quilltap writes to the file it points to and leaves the link in place. Hard links, extended attributes and access-control lists on the key file are not kept when it is replaced.
- Backups made with Backup & Restore do not include the key file. See the Backup & Restore page.
- If you start Quilltap with the `ENCRYPTION_MASTER_PEPPER` environment variable set to the key (common with Docker), Quilltap checks it against the key file and uses it. A value that does not match the key file stops startup.

## Adding, changing or removing a passphrase

A passphrase is a password that protects the key file. With one set, Quilltap cannot open its databases at startup until you type the passphrase on the unlock screen. Without one, Quilltap opens its databases by itself.

You can choose a passphrase during first-run setup (optional; 8 characters or more), or add, change or remove it later:

1. Go to **Settings** and open the **Security** group.
2. On the **Encryption Passphrase** card, fill in the fields:
   - **Current Passphrase**: your existing passphrase. Leave it empty if you have none yet.
   - **New Passphrase**: the new one. Leave it empty to remove the passphrase.
   - **Confirm New Passphrase**: type the new one again. The button stays disabled until the two match.
3. Click **Change Passphrase**.

Changing the passphrase rewraps the key inside a new `.dbkey` file. It does not re-encrypt the databases, so it is quick. Anything else the file records, such as the newest Quilltap version that has opened the instance, is kept. The new passphrase is required the next time Quilltap starts.

If you have archived characters (characters packed into encrypted bundles), their bundles are sealed with your passphrase. The card tells you how many there are and rewrites each one to open with the new passphrase. If one cannot be rewritten, the card names it and says it still expects the old passphrase.

## If you lose the key file or forget the passphrase

If you kept the recovery key from setup, you lose nothing. The `.dbkey` file only holds the key inside a passphrase-protected wrapper, so a new one can be built from the key itself.

1. Stop Quilltap. The command refuses to run while the server is running.
2. In a terminal, run the command below (replace `Friday` with your instance name):

   ```bash
   npx quilltap instances restore-key Friday
   ```

3. Paste the recovery key at the hidden prompt. You can also set the `ENCRYPTION_MASTER_PEPPER` environment variable first.
4. Enter a new passphrase to protect the rebuilt file, or leave it blank for none.

Before it writes anything, the command tries your key on every encrypted database it finds and lists which ones open. If a database does not open, the command stops. This is deliberate: a key file holding the wrong key is worse than none, because Quilltap would report your healthy database as corrupt. An existing key file is set aside as `quilltap.dbkey.bak-<timestamp>`, even one that is damaged and cannot be read.

One limit: archived-character bundles are tied to the passphrase, not to the key. If you rebuild with a different passphrase than the one in force when a character was archived, that bundle still needs the old one. If you still remember your passphrase, change it from the **Encryption Passphrase** card instead, which rewrites every bundle.

If you have neither the key nor the key file, there is no way to recover the data. Nobody, including the Quilltap developers, can open the databases.

## The unlock screen

When a passphrase is set, Quilltap shows an unlock screen at startup and after an auto-lock. Enter the passphrase to continue.

A tab that was already open when Quilltap restarted, or was locked from another tab, goes to the unlock screen by itself. This can take up to five minutes, because an open tab checks with the server every five minutes; reload the page to get there at once. After you enter the passphrase, the tab returns to where it was. Text you had not saved is lost.

- Five wrong attempts in a row are free. From the fifth wrong attempt on, you must wait before trying again. The wait starts at 2 seconds, doubles with each further wrong attempt, and tops out at 15 minutes. A correct passphrase resets it. The count is shared by everyone using this instance. Entering the wrong old passphrase when you change your passphrase counts too.
- If you have several tabs open at the unlock screen, unlock Quilltap in one of them. The others return to the app by themselves within a few seconds. A tab in the background may wait until you switch to it.
- After three wrong passphrases, the unlock screen in that tab stops accepting more. Reload the page to try again, or unlock Quilltap in another tab.
- If the server is still starting when the screen first loads, the screen keeps retrying every couple of seconds until the server answers, then shows the passphrase field.
- Until the passphrase is entered, the rest of the app refuses requests immediately.

## Auto-Lock (idle timer)

Auto-lock locks Quilltap after you have been idle for a set time. It closes the database connections, clears the key from memory, and shows the unlock screen. Enter your passphrase and you return to the page you were on. All three databases are closed and reopened together, so you do not need to restart Quilltap.

To set it up:

1. Set a passphrase first. The **Auto-Lock** card tells you a passphrase is required if none is set.
2. Go to **Settings**, open the **Security** group, and find the **Auto-Lock** card.
3. Tick **Automatically lock after idle period**.
4. In the **Lock after** field, enter the number of minutes of inactivity. The default is 15, and the minimum is 1. The value saves when you click away from the field or press Enter.

Things to know:

- A warning appears about one minute before the lock. Move the mouse or press a key to stay unlocked.
- The idle timer covers every Quilltap tab in the same browser. Working in one tab keeps the others from locking, so a tab left open in the background does not lock Quilltap while you use another.
- If a model is writing a reply when the lock falls, the reply stops there. What had already appeared is kept in the chat, and a chat with a turn order is left paused, as if you had pressed Stop. If a new chat was still being set up, it carries on the next time you open it. A character wizard, a picture being painted, a backup download or another task that is running also stops; start it again after you unlock.
- Locking deletes a finished backup you have not downloaded yet, and a backup file you uploaded but have not restored, because anyone using the computer could read them. Make the backup or upload the file again after you unlock.
- Some work is never cut short: making a backup, restoring one, importing or exporting a `.qtap` file, deleting all data, and the startup work after you enter your passphrase. The idle timer waits for it and locks as soon as it finishes. If a script asks the server to lock during that time, the server refuses and says what is running. An export whose download has made no progress for a minute no longer holds the lock off.
- Locking ends every open terminal (see [Ariel: Terminals in a Chat](ariel.md)), along with the command running in it. Unlocking does not bring them back, so open a new one. The idle timer does not count a running command as activity: before you leave a long command running in a terminal, raise the minutes or untick the option.
- A program that a command detached from its terminal (started with `nohup` or `setsid`, for example) is not ended by the lock. It keeps running on the computer until it finishes or you stop it yourself.
- A locked Quilltap is still running, so it keeps its hold on the data directory (see "One instance at a time" below). A second copy of Quilltap pointed at the same folder is refused while the first one is locked.
- Unlocking does not restart Quilltap. It reopens the databases and carries on; plugins, startup checks and scheduled work are not run a second time.
- Background tasks stop while Quilltap is locked. A task that is running when the lock falls gets a few seconds to finish. If it does not, it goes back in the queue and is tried again after you unlock. Because of this, locking can take a few seconds.
- Scheduled upkeep also pauses while Quilltap is locked: the data-retention sweep, the danger scan, the daily memory maintenance and the autonomous-room timer. If one of them is partway through when the lock falls, Quilltap waits for it to finish (up to about 15 seconds). They start again when you unlock.
- Activity is checked once a minute, so the lock may land up to a minute later than the number you chose.

## Three databases

Quilltap keeps your data in three database files in the `data/` folder:

- `quilltap.db` holds your characters, chats, messages, memories, projects, settings and other core data.
- `quilltap-llm-logs.db` holds the debug records of every model call, plus the Log (entries characters write with their log tool). See the LLM Logs page.
- `quilltap-mount-index.db` holds the Scriptorium's search index (the Scriptorium is Quilltap's document store feature). It also holds the full contents of any database-backed document store.

Because they are separate files, damage to one does not spread to the others. If the logs database or the mount-index database is found corrupt at startup, it goes into degraded mode: the feature that depends on it goes quiet, and the rest of Quilltap keeps working.

## What Quilltap does automatically

You do not need to configure any of this.

### Integrity check at startup

Every start, Quilltap runs a quick integrity check on all three databases. If the main database fails, a warning goes to the application log, and Quilltap still starts so you can reach your data and restore a backup.

### One instance at a time

Two copies of Quilltap writing to the same data directory would corrupt it. Quilltap keeps a lock file, `data/quilltap.lock`, that names the process currently using the instance. A second copy that finds the lock held refuses to start, and the log names the process, its host, and whether it runs in Docker. A common cause is a Docker container and a desktop app pointed at the same folder.

The lock file is stamped with a "heartbeat" every minute. If the holder has gone away without cleaning up (a crash, a closed laptop), the next startup claims the lock automatically:

- **At once**, when the lock was written on this computer and Quilltap can see that the process that wrote it is gone.
- **Once the heartbeat is five minutes old**, when the process number in the lock now belongs to some other program on this computer. After a crash and a restart, the computer can hand the old number to an unrelated program.
- **Once the heartbeat is five minutes old**, when the lock was written under a different computer name and Quilltap cannot find its process here. That covers a Docker container and another computer sharing the folder.

A lock whose process is still running Quilltap (or Node.js) on this computer is never claimed automatically, however old its heartbeat. This covers a Mac whose network name has changed while Quilltap was running, where the "other" computer is really this one.

If Quilltap cannot write the heartbeat (a permissions problem, a full disk, or a synced folder that refuses the write), it records a warning in the log at once, and an error if the problem keeps happening. A heartbeat that stops lets another copy decide this one has gone away.

If two copies of Quilltap start at the same moment and both find the same leftover lock, only one of them gets it. The one that claims it briefly creates a second file, `data/quilltap.lock.claim`, and removes it when the claim is done. The other copy refuses to start, as it would for any lock that is held. If a claim file is ever left behind by a crash, the next startup removes it once it is five seconds old.

If a startup is refused when you are sure nothing else is running, the message says what holds the lock and how long remains. Waiting is the safest course. If you do not want to wait, see the troubleshooting section below.

A crash or power loss at the wrong moment can leave the lock file empty or damaged. Quilltap claims such a file at the next startup and writes a warning to the log, as long as the file has sat untouched for five seconds. If the lock file exists but Quilltap cannot read it at all (for example, its permissions were changed), Quilltap refuses to start and says why, because the file may belong to a running copy.

### Version floor

Quilltap records the highest version that has ever opened your database. If an older version later tries to open it, it refuses and shows a page titled "A Most Regrettable Anachronism", naming both versions. The fix is to install the newer version. Normal upgrades need nothing from you.

The version is recorded as soon as an upgrade makes its first change to the database, not only when the upgrade finishes. So if a new version fails partway through its startup changes, the previous version will refuse to open the database, because it may already be in a shape the older version cannot read. To go back to the previous version, restore your most recent backup from before the upgrade: the physical backups in `data/backups/` (see "Restoring from a physical backup" below, and restore all three database files from the same time), or a Backup & Restore download you made beforehand.

Quilltap does not make a backup at the moment you upgrade. Physical backups are made once a day at startup, and a database is skipped if its newest backup is under 24 hours old. So the newest backup from before the upgrade can be up to a day old, and anything you did after it was made is not in it. If that matters, make a Backup & Restore download before you install a new version.

The desktop app keeps its own note of the newest version that has finished starting on an instance, and will not launch an older one. A new version that fails partway through its startup changes does not update that note, so once you have restored the backup the desktop app will launch the previous version again.

### The first start after an upgrade

A new version of Quilltap brings your databases up to date the first time it starts. Usually this takes a moment. If your instance was created with a much older version, Quilltap 4.20 and later may also rebuild some tables (among them memories, the LLM logs, chat search data and the document stores' records) so they match what a new instance has. Every row is copied unchanged. On a large instance this can add several seconds or more to that one start, and the loading screen says what it is doing.

- A rebuilt table leaves its old space inside the database file, so the files can be larger than before until the next daily tidying reclaims it (see "Daily tidying at startup" below).
- A table is rebuilt only when the free disk space beside the database is at least twice the size of the table and its indexes. If there is not, Quilltap leaves that table as it is, notes it in the log, starts normally, and tries again at the next start.

### When startup stops

When startup stops for good (the version floor above, another copy holding the lock, a missing document database, or an error during startup), Quilltap keeps running so it can show you why, but it answers no requests for your data. The startup screen stays up with the reason. Anything else that asks Quilltap for data, such as a script or the `quilltap` command, gets an immediate "Start-up stopped" answer that names the reason. Fix the cause and restart Quilltap.

### A missing document database

`quilltap-mount-index.db` holds your characters' profiles and wardrobes, your uploaded files, and the documents that are kept inside Quilltap. At startup, Quilltap checks that this file is there before it opens it. If the main database refers to characters or document stores and the file is missing, Quilltap stops and shows a page titled "The Archive Has Gone Missing". The page names the file and the folder it belongs in. Quilltap does not create a new file and does not change your settings.

The same page appears when the file is there but has nothing in it. It also appears when the file has document stores but none of your characters' profiles, and every store in it is one that Quilltap makes by itself: the three built-in stores, and the stores of your projects and groups. Versions before 5.1 created such a file when the real one was missing, and then showed an empty Quilltap.

There is one exception. If a restore was interrupted, for example because Quilltap was closed while it ran, the characters can be there without their profiles. Quilltap then starts anyway, so that you can run the restore again. This applies to restores run with version 5.1 or later. If the file is missing or has nothing in it, Quilltap stops in this case too.

What to do is under "I see 'The Archive Has Gone Missing'" below. A new instance has no such file yet, and starts normally.

If only the LLM logs database is missing, Quilltap starts, creates a new one, and writes a warning to its log. You lose the earlier logs and nothing else.

### New instances are filled only when empty

On a brand-new instance, Quilltap adds a starter character or two, a default embedding profile and the built-in roleplay templates. It does this only when it can positively see the database is empty. If it cannot read the database (a lock held elsewhere, or a file a cloud-sync service has not finished downloading), it adds nothing and logs why.

### Write-ahead log checkpoints

By default, Quilltap writes each change straight into the database file, so there is nothing to merge. If you turn on write-ahead logging with the environment variable `SQLITE_WAL_MODE=true`, SQLite records recent changes in a side file (the write-ahead log) and merges them into the main file periodically. Quilltap then merges every 5 minutes, again on a clean shutdown, and before creating a backup.

### Stopping cleanly

When Quilltap is told to stop (Ctrl-C, closing the terminal window it runs in, closing the desktop app, or `docker stop`), it gives requests and background jobs already under way up to five seconds to finish. Then it closes the databases and releases the lock. If Quilltap stops because of an unexpected error, it still closes all three databases and releases the lock on the way out. A forced kill or a power cut skips all of this, which is what the stale-lock rules above are for.

### Durable writes

By default, Quilltap waits for each write to reach the disk, so a power failure or crash does not lose acknowledged data. If you accept a small risk of losing the last few changes in a crash in return for faster writes, set the environment variable `SQLITE_SYNCHRONOUS=normal`.

## Physical backups

Once a day, at startup, Quilltap copies each of the three database files into `data/backups/`. A database is skipped if its newest backup is under 24 hours old. Retention is automatic:

- Every backup from the last 7 days is kept.
- One per week is kept for weeks 1 to 4.
- One per month is kept for months 1 to 12.
- One per year is kept indefinitely.

Backup files are named with a timestamp, for example:

- `quilltap-2026-02-19T143022.db` (main database)
- `quilltap-llm-logs-2026-02-19T143022.db` (LLM logs)
- `quilltap-mount-index-2026-02-19T143022.db` (mount index)

On the default data locations, the `backups` folder is at:

| Platform | Path |
|----------|------|
| macOS | `~/Library/Application Support/Quilltap/data/backups/` |
| Windows | `%APPDATA%\Quilltap\data\backups\` |
| Linux | `~/.quilltap/data/backups/` |
| Docker | `/app/quilltap/data/backups/` |

### Physical backups compared with Backup & Restore

| | Physical backups | Backup & Restore |
|---|---|---|
| What it saves | The raw database files | Your data as JSON, plus your uploaded files |
| When it runs | Automatically, daily | When you ask |
| Includes uploaded files | No | Yes |
| Format | `.db` files | One `.zip` file |
| Best for | Quick recovery from corruption | Moving to a new computer, or a full copy you keep elsewhere |
| Where it lives | `data/backups/` on this computer | Downloaded to wherever you save it |

Physical backups sit on the same disk as your data, so they do not protect you from losing the disk. Make a Backup & Restore download now and then and keep it elsewhere. See the Backup & Restore page.

## Daily tidying at startup

The first time Quilltap starts each calendar day, it tidies all three databases before anything else, including upgrades. It reclaims space left by deleted data (`VACUUM`) and refreshes the statistics that keep searches fast (`ANALYZE` and `PRAGMA optimize`). Each database is backed up first, so a fresh copy stands behind the tidying.

- Later starts the same day skip it. The calendar date decides, not the clock.
- The note of the last run is in `data/db-optimize-state.json`. Delete that file and the next start tidies again.
- If a database fails to tidy, it is retried at the next start, and startup continues either way.
- On a large instance the first start of the day takes a few extra seconds, and the loading screen says so.
- If your data folder is inside a cloud-synced folder, the rewritten files sync again each day.

## Command-line tools

These commands use the `quilltap` command-line tool. Add `--instance <name>` or `--data-dir <path>` when your data is not in the default place. The full reference is in the Quilltap CLI README, and the Instances help page lists instance commands.

### Look inside a database

The `sqlite3` tool cannot open these files, so use Quilltap's own command. A statement that only reads runs at once and is safe while Quilltap runs.

```bash
npx quilltap db tables                 # list tables
npx quilltap db sql "SELECT COUNT(*) FROM characters;"
npx quilltap db repl                   # interactive prompt
npx quilltap db tables --database logs      # the LLM logs database
```

Messages of 512 bytes or more are stored compressed. When a query returns such a column, the command expands it for you. To search inside the text in a `WHERE`, `substr` or `json_extract`, wrap the column in `qt_text()`:

```bash
npx quilltap db sql "SELECT id FROM chat_messages WHERE qt_text(content) LIKE '%pie%'"
```

In the LLM logs database, `REGEXP` matches a regular expression (a text-matching pattern, written in JavaScript syntax), as the `log_grep` tool does for [The Log](the-log.md). Use `regexp(pattern, column, 'i')` to ignore case:

```bash
npx quilltap db sql "SELECT count(*) FROM log_entries WHERE message REGEXP 'lock(pick|smith)'" --database logs
```

A statement that changes data needs `--write`, and it refuses while Quilltap is running. Without `--write`, the command tries the statement inside a transaction that is undone, tells you how many rows it would change, and changes nothing. It also tells you which rows of other tables the database itself would add or remove with them. When other rows might be edited, the preview names their table. In a terminal it then asks `Apply? [y/N]`; in a script it exits with status 2. Add `--dry-run` to see the preview and exit with status 0. With `--read-only` (or the `QUILLTAP_READONLY` environment variable) such a statement is refused. A statement that picks rows at random, with `random()`, can count different rows in the preview than it changes when you run it. One case is not counted: a row that `INSERT OR REPLACE` or `UPDATE OR REPLACE` pushes out of the same table.

Do not use SQL to delete a chat. Deleting its row from the `chats` table also removes the few things the database ties to that row, such as the text pieces used for searching conversations, and the preview lists them. It does not remove the chat's messages or anything else that Quilltap itself cleans up, and those stay behind with no chat. To delete a whole chat, use **Delete chat** in Quilltap (see [Chats](chats.md)).

### Take a snapshot of the databases

```bash
npx quilltap db backup                       # all three databases, into data/backups/<timestamp>/
npx quilltap db backup main --out ~/snap     # one database, to a folder you choose
```

You do not have to stop Quilltap. If it is running, the command asks it to make the copies. Quilltap does not respond while it copies a database: about one second for a 300 MB database on a fast disk, and longer for a larger database or a slower disk. What you do in that time waits, and is answered after the copy. A reply that is streaming pauses and then goes on. Now and then something you send at that moment can fail instead of waiting. If you see an error, send it again. If Quilltap is not running, the command makes the copies itself, and Quilltap cannot be started until it has finished.

If Quilltap is running but does not answer, the command stops with exit status 6 and copies nothing. Stop Quilltap and run the command again.

Quilltap copies the databases one after another. If you save something while it does so, one copy can have it and another not. To get copies of exactly the same moment, stop Quilltap first.

Each snapshot is reopened and checked afterward. A snapshot opens with the same key file and passphrase as the original. Add `--json` for machine-readable output.

When Quilltap is running, it always writes the copies under `data/backups/` first. With `--out`, the command then moves them to your folder. So the disk that holds your data needs room for a full copy, even with `--out`.

Quilltap never deletes snapshot folders. The retention rules for the daily backups do not apply to them, so delete the ones you no longer need. A file whose name ends in `.partial` or `.partial-journal` is left from a copy that was interrupted, and you can delete it.

### See which version made each backup

```bash
npx quilltap db backups                      # every backup in data/backups, oldest first
npx quilltap db backups --json               # the same, machine-readable
```

This lists the daily backups and the `db backup` snapshots, with each one's time, database and size, and the version of Quilltap that opened it. It only reads the files and is safe while Quilltap runs. A backup that is still in iCloud (or another cloud folder) and not downloaded is listed but not read. Backups use the instance's key, so a backup made under a different key shows as unreadable.

How the version is found:

- **A version stamp.** Since 3.3, Quilltap writes its version into the main database every time it starts. The stamp shown is the version that made the backup, or the version that started just before it.
- **No stamp.** For an older backup, the column shows the last version that ran a database update at startup, followed by "or later". The version that opened it may be newer.
- **The LLM logs and mount index** carry no version. When the main database was backed up at the same start, they show its version. Retention keeps the three files separately, so a mount-index backup can be the only one left from its start. It then shows "no main backup from the same start".

The **pending** column counts the database updates this version of Quilltap knows about that the backup has not recorded. Some of them only run when there is something to update, so the number is an upper limit, not what will run. If a backup was opened by a newer Quilltap than the one you have, the command says so. That version would refuse to open it (see "Version floor" above).

### Check database health

```bash
npx quilltap db integrity                    # all three
npx quilltap db integrity mount-points       # one
```

The check is read-only and safe while Quilltap runs. Because every page is decrypted to read it, it also catches encryption-level damage. Exit code 0 means clean, 8 means problems were found, and 1 means a database could not be opened.

### Tidy on demand

```bash
npx quilltap db optimize --dry-run           # what it would rewrite, and the file sizes
npx quilltap db optimize --write             # all three
npx quilltap db optimize main --write        # one: main, llm-logs or mount-points
```

This does the same work as the daily tidy. It rewrites the database files, so it needs `--write`; without it, the command lists the databases and their sizes and changes nothing. It refuses to run while Quilltap has the database open, because `VACUUM` rewrites the whole file. Stop Quilltap first. While it runs, it holds the instance lock, so Quilltap cannot start until it finishes.

If a newer version of Quilltap has opened the instance, an older command-line tool refuses to tidy it and names the version to use. See [Scripting the Command Line](cli-scripting.md).

## Restoring from a physical backup

Use this if the main database is corrupted and you do not want to restore a full backup.

1. Stop Quilltap.
2. Open the `backups` folder (see the table above).
3. Pick the newest `quilltap-*.db` file that predates the damage. `npx quilltap db backups` shows which version of Quilltap opened each one and which files come from the same start.
4. Copy it over `quilltap.db` in the `data/` folder.
5. Delete any `quilltap.db-journal`, `quilltap.db-wal` and `quilltap.db-shm` files beside it.
6. Start Quilltap.

For the other two databases:

- LLM logs: restore a `quilltap-llm-logs-*.db` file the same way. Or delete `quilltap-llm-logs.db` and let Quilltap create a new one. You lose old logs, but nothing else.
- Mount index: restore a `quilltap-mount-index-*.db` file the same way, deleting its `-journal`, `-wal` and `-shm` files. Do not delete it without putting another in its place: it holds your characters' profiles and your documents, and Quilltap will not start without it.

To restore from a snapshot made with `npx quilltap db backup`:

1. Stop Quilltap.
2. Open the snapshot's folder: `backups/<timestamp>/`, or the folder you gave with `--out`. The files in it have the same names as the live ones: `quilltap.db`, `quilltap-llm-logs.db` and `quilltap-mount-index.db`.
3. Copy all of the files over the ones in the `data/` folder. Take them all from the same snapshot folder, because the databases refer to each other.
4. In the `data/` folder, delete any files named after those databases that end in `-wal`, `-shm` or `-journal`.
5. Start Quilltap.

The restored file must be opened with the key your instance uses, because backups are encrypted with it.

## If something goes wrong

**Quilltap says another instance is running, but nothing is.**
First run `npx quilltap lock status`. It shows who holds the lock, how old the heartbeat is, and what Quilltap makes of it:

- **ACTIVE** with a fresh heartbeat, under a different computer name (a Docker container, or another computer sharing the folder): the lock counts as held until its heartbeat is five minutes old. Wait a few minutes and start again.
- **ACTIVE** naming a process on this computer that is still running: something is using the instance. Look for another Quilltap window, a desktop app, or a `npm run dev` left running, and stop it.
- **SUSPECT**: the process number in the lock now belongs to some other program, probably after a crash. Quilltap claims the lock by itself once the heartbeat is five minutes old, so waiting is enough.

`npx quilltap lock override --write` removes the lock whatever its state. It warns first when the lock still looks held. Without `--write` it shows the lock and what it would remove, and changes nothing. Use it only when you are certain no copy of Quilltap is using the folder, because two copies writing at once is the collision the lock prevents.

`lock clean` and `lock override` leave the lock alone, and say so, if another Quilltap process is claiming it at that moment or the lock changes while they work. Run `npx quilltap lock status` and try again.

**Quilltap says the lock file could not be read.**
Something is at `data/quilltap.lock` that Quilltap cannot open, most often because of file permissions. The startup screen shows the error Quilltap got when it tried, instead of naming a holder. Make the file readable by your user account and start again. If you are sure no copy of Quilltap is running, you can delete the file.

**Quilltap says the lock file is incomplete and was written moments ago.**
Another Quilltap process may be creating the lock right now. Start again in a few seconds. If the file is a leftover from a crash, Quilltap claims it on that next start. `npx quilltap lock clean` also removes a damaged lock file once it is more than five seconds old.

**I see "A Most Regrettable Anachronism".**
You are running an older Quilltap than the one that last opened this data. Install the newer version. If you went back to this version because the newer one failed during an upgrade, restore your most recent backup from before the upgrade (see "Version floor" above); the database may be partly upgraded.

**I see "The Archive Has Gone Missing".**
Quilltap cannot find `quilltap-mount-index.db`, or the file holds none of your characters. Stop Quilltap first. Then:

1. If there is a file with that name in the `data/` folder, move it to another folder. If there are files beside it named `quilltap-mount-index.db-journal`, `quilltap-mount-index.db-wal` or `quilltap-mount-index.db-shm`, move them with it. Keep them all, in case something you did since is stored in them. A `-journal`, `-wal` or `-shm` file left behind can damage the file you put in next.
2. Look for the original file. It may have been moved, or left behind when the data folder was copied. Put it back in the `data/` folder. If it has its own `-journal`, `-wal` or `-shm` files beside it, bring them back with it.
3. If you cannot find it, restore a backup of it (see "Restoring from a physical backup" above). Before you copy a backup in, delete any `-journal`, `-wal` and `-shm` files beside the database it replaces. If you can, restore the three database files from the same date, because they refer to each other. Anything you did after that date is lost.
4. Start Quilltap. The page goes away by itself once it has started.

If you created a character while Quilltap was showing an empty list (versions before 5.1 allowed that), its profile is in the files you moved in step 1. The character does not appear while the original file is in place.

**The unlock screen says to wait.**
You entered the wrong passphrase several times. Wait for the time shown and try again.

**I forgot my passphrase.**
If you have the key from first-run setup, follow "If you lose the key file or forget the passphrase" above. If you have neither, the data cannot be recovered.

**The databases will not open after I moved my data.**
Copy `data/quilltap.dbkey` along with the databases, and use the same passphrase.

**The app shows a corruption warning.**
Run `npx quilltap db integrity` to see which database is affected, then restore it from `data/backups/` as described above, or use Backup & Restore.

**Auto-Lock keeps asking for the passphrase while I am working.**
Auto-lock counts only inactivity in Quilltap. Raise the minutes in the **Auto-Lock** card or untick the option.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=encryption-passphrase")`

## Related Pages

- [Backup & Restore](system-backup-restore.md) — full backups you download and restore
- [Import & Export Data](system-import-export.md) — moving individual characters, chats and settings
- [Deleting Your Data](system-delete-data.md) — wiping an instance
- [Data Directory](data-directory.md) — what is in each folder Quilltap keeps
- [The Instance Registry](cli-instances.md) — managing instances, including key recovery
- [Settings (The Foundry)](settings.md) — the Settings page and its groups
