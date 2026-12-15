---
url: /profile
---

# Data Directory

> **[Open this page in Quilltap](/profile)**

Quilltap keeps everything you create in one folder on your computer: your database, uploaded files, logs and installed plugins. The **Data Directory** card on the Profile page shows where that folder is. Knowing its location helps you back it up, move it, or find logs for a bug report.

## Find your data directory

1. Open the **Profile** menu on the rail and choose **Profile**.
2. Scroll to the **Data Directory** card.

The card shows:

- **Location**: the full path, with a copy button next to it.
- **Configuration**: whether the path is the default for your platform or was set by the `QUILLTAP_DATA_DIR` environment variable.
- **Platform**: macOS, Windows, Linux or Docker.
- **Open in File Browser**: a button that opens the folder in Finder, File Explorer or your Linux file manager. It does not appear in Docker.

The path also appears in the footer at the bottom of the page. Click it to copy it (in the desktop app, clicking opens the folder).

## Default locations

| Platform | Default location |
|---|---|
| macOS | `~/Library/Application Support/Quilltap` |
| Windows | `%APPDATA%\Quilltap` |
| Linux | `~/.quilltap` |
| Docker | `/app/quilltap` inside the container (you mount a folder from your host there) |

## What is inside

| Folder or file | Contents |
|---|---|
| `data/` | The encrypted SQLite databases: the main database, the LLM logs database and the mount index (character content, wardrobe, photographs, mail and document stores). |
| `data/quilltap.dbkey` | The database encryption key file, itself protected. One key opens all three databases. |
| `data/backups/` | Physical database backups. |
| `files/` | Uploaded files, images and attachments. |
| `logs/` | Application logs for troubleshooting. |
| `terminals/` | Where a chat terminal starts. Quilltap leaves what you create here alone. See [Ariel](ariel.md). |
| `plugins/npm/` | Plugins installed from npm. |
| `plugins/dev/` | Plugins you place by hand, such as one you are writing. Quilltap follows symbolic links here. See [Plugins](plugins.md). |
| `themes/` | Installed theme bundles. |

Keep `quilltap.dbkey` safe and back it up with the databases. Without it the databases cannot be opened. If you set a passphrase, you need that too; see [Database Protection](database-protection.md).

## Use a different location

Set the `QUILLTAP_DATA_DIR` environment variable before you start Quilltap, or start the command-line tool with `--data-dir` and a path:

```
quilltap --data-dir /Volumes/Big/quilltap
```

Reasons to do this: store data on another drive, keep it in a folder that is backed up, or keep several separate instances. The command-line tool can also remember named instances; see [Instances](cli-instances.md).

`QUILLTAP_DATA_DIR` is ignored in Docker. The container always uses `/app/quilltap`, so choose the location with the volume mount instead.

The three databases always live in the `data/` folder of the data directory. Older versions of Quilltap also accepted `SQLITE_PATH`, `SQLITE_MOUNT_INDEX_PATH` and `SQLITE_LLM_LOGS_PATH` to place one database file somewhere else, but parts of Quilltap ignored them, so they are no longer supported. If one of them points anywhere other than the database's own file in `data/`, Quilltap refuses to start and its startup screen says which variable to remove. To keep your data, move the file into `data/` (or move the whole data directory and point `QUILLTAP_DATA_DIR` at it), then unset the variable.

Do not run one data directory from two copies of Quilltap at once. The folder is locked while an instance uses it. Putting a data directory inside a cloud-sync folder such as iCloud or Dropbox is risky: files that are only partly downloaded can make the databases unreadable. Keep the live folder on a local disk and sync copies of your backups instead.

## Docker

The **Open in File Browser** button does not work inside a container. Open the folder you mounted instead. If you started the container with `-v /path/to/data:/app/quilltap`, the data is in `/path/to/data` on your computer.

You can run Quilltap's command-line tool inside the container:

```
docker exec quilltap quilltap lock status
docker exec quilltap quilltap db tables
```

## Back up the folder

The data directory contains everything Quilltap needs.

1. Stop Quilltap. This is optional but gives the most consistent copy.
2. Copy the whole folder to your backup location.
3. Start Quilltap again.

For a backup you can restore from inside the app, see [Backup & Restore](system-backup-restore.md).

## Common questions

**Open in File Browser does nothing, or is missing.**
It is missing in Docker, by design. If it is present but fails, an error appears on the card; copy the path with the copy button and open it yourself.

**I moved the folder and Quilltap starts empty.**
Quilltap looks in the default location unless told otherwise. Point it at the new location with `QUILLTAP_DATA_DIR` or `--data-dir`.

**Can I delete the logs folder?**
Yes, but you lose the history used for troubleshooting. Stop Quilltap first.

**I lost `quilltap.dbkey`.**
Restore it from your backup. Without the key file the data cannot be opened.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/profile")`

## Related Pages

- [Your Profile](profile.md) — the page that holds the Data Directory card
- [Settings](settings.md) — overview of all configuration options
- [Backup & Restore](system-backup-restore.md) — backups you can restore in the app
- [Database Protection](database-protection.md) — the encryption key and passphrase
- [Reaching Quilltap from Another Machine](network-access.md) — using Quilltap from another device
