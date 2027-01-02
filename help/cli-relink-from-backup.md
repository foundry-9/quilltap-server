---
url: /settings?group=data-maintenance
---

# Restoring Lost Pictures from a Backup with relink-from-backup

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

`quilltap maintenance relink-from-backup` is a command-line repair for pictures and attachments that no longer load even though the image itself is still stored in your instance. It uses one of your instance's automatic database backups to find each lost picture's stored copy, and points the chat, character or message back at it.

## When you need it

Every picture Quilltap shows (a chat's story background, a character's avatar, an image attached to a message) is stored once in a document store, and the chat or character keeps a reference to it. Older versions of Quilltap could delete the record behind such a reference while the picture itself was moved into a project's document store. The reference was left pointing at nothing, so the picture shows as missing. The image is still there; only the pointer to it is broken.

You may see this as chats whose story background never appears, or as a broken image icon where an avatar or attachment used to be. Pictures that were truly deleted cannot be brought back this way.

## How it finds the pictures

Quilltap saves a copy of its main database in the instance's `data/backups/` folder every day and keeps older copies (weekly, monthly and yearly ones). A backup from before the record was lost still has it, including a fingerprint of the picture's content.

The command asks the running server to:

1. Read the backup and list every file record that the live instance no longer has.
2. Keep the ones that a chat, character or message still points at.
3. Look for a stored picture with the same fingerprint.
4. Point each reference at that stored picture.

When the same picture is stored more than once, it picks the oldest copy that is not in a character's `photos/` album, and uses an album copy only when there is no other. A lost record whose picture is not stored anywhere is listed and left alone.

## Running it

```text
quilltap maintenance relink-from-backup <backup> [--list] [--dry-run | --write] [--instance <name>]
```

The server must be running, because it does the repair. `<backup>` is the name of a file in the instance's `data/backups/` folder, such as `quilltap-2026-04-01T120000.db`. Only main-database backups work, not the ones whose names start with `quilltap-llm-logs-` or `quilltap-mount-index-`.

| Flag | What it does |
| --- | --- |
| `--dry-run` | Show what would be repaired and change nothing. |
| `--write` | Make the repair without asking. |
| `--list` | List every match and every lost record that has no stored copy. |
| `-i, --instance <name>` | Use an instance from your registry. |
| `--json` | Print a machine-readable report. |

Without `--write` or `--dry-run`, the command first shows what it would change. In a terminal it then asks whether to go ahead. In a script it stops with exit status 2 and changes nothing.

### Examples

See what a backup can repair:

```bash
quilltap maintenance relink-from-backup quilltap-2026-04-01T120000.db --dry-run --instance Sandbox
```

Make the repair:

```bash
quilltap maintenance relink-from-backup quilltap-2026-04-01T120000.db --write --instance Sandbox
```

## Choosing a backup

Pick a backup from before the pictures went missing. If you do not know when that was, try the oldest backups first: each run repairs what it can and leaves the rest. You can run the command once with each backup in turn. A reference that has been repaired is not matched again, so running it twice is harmless.

A backup made before the instance's encryption key last changed cannot be opened. The command says so and changes nothing. If you give a name that is not in the backups folder, the error lists the backups that are there.

## What the report means

The report counts:

- the file records in the backup that have a fingerprint;
- how many of those are missing from your instance now;
- how many of the missing ones something still points at;
- how many of those have a stored copy (these are repaired) and how many do not.

After a repair it also says how many references were rewritten, by kind, and how many project backgrounds and item pictures were updated. A Quilltap window that is open shows the repaired pictures by itself. If one still looks broken, reload the page.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Data Directory](data-directory.md) — where the `data/backups/` folder is
- [Backup & Restore](system-backup-restore.md) — the backups you make and restore in the app
- [Scripting with the CLI](cli-scripting.md) — `--write`, `--dry-run` and exit statuses
