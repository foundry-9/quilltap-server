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

## Move an installation from before Quilltap 2.8

Before version 2.8, Quilltap kept its data in a folder named `.quilltap` in your home folder on every platform. On macOS and Windows the default location has since changed (see the table above). Quilltap does not copy the old folder for you. If the old folder is still there when you start a new default installation, Quilltap shows a notice after it starts, and your old characters and chats do not appear until you do one of the following.

To keep using the old folder where it is, start Quilltap with `QUILLTAP_DATA_DIR` set to it, or with `--data-dir`:

```
quilltap --data-dir ~/.quilltap
```

To move the old folder to the default location:

1. Quit Quilltap.
2. Find the default folder for your platform in the table above, for example `~/Library/Application Support/Quilltap` on macOS. If Quilltap has already created a new, empty installation there, rename that folder (for example to `Quilltap-empty`) so you can go back to it.
3. Move the whole `.quilltap` folder to that place and rename it `Quilltap`, so it takes the place of the default folder. Move everything in it together: `data`, `files`, `logs` and the rest.
4. Start Quilltap.

Back up the old folder before you move it. The first start after a move from a version that old takes longer than usual, because Quilltap updates the database in many steps. If your old installation kept its data in MongoDB, as every version before 2.8 did, convert the database first. See the **Upgrade from a MongoDB installation** section below.

If you do not want the old data, delete the `.quilltap` folder, or put an empty file named `.MIGRATED` in `.quilltap/data`. Either one stops the notice. The notice also stops once your new installation has grown to a tenth of the size of the old one.

Quilltap never copies data from the folder you start it in. Older versions looked for a `data` folder and a `public/data/files` folder there and copied what they found into the installation being started; that no longer happens.

The three databases always live in the `data/` folder of the data directory. Older versions of Quilltap also accepted `SQLITE_PATH`, `SQLITE_MOUNT_INDEX_PATH` and `SQLITE_LLM_LOGS_PATH` to place one database file somewhere else, but parts of Quilltap ignored them, so they are no longer supported. If one of them points anywhere other than the database's own file in `data/`, Quilltap refuses to start and its startup screen says which variable to remove. To keep your data, move the file into `data/` (or move the whole data directory and point `QUILLTAP_DATA_DIR` at it), then unset the variable.

Do not run one data directory from two copies of Quilltap at once. The folder is locked while an instance uses it. Putting a data directory inside a cloud-sync folder such as iCloud or Dropbox is risky: files that are only partly downloaded can make the databases unreadable. Keep the live folder on a local disk and sync copies of your backups instead.

## Upgrade from a MongoDB installation

Quilltap 2.7 and earlier kept characters, chats and settings in a MongoDB database. Since version 2.8, Quilltap keeps them in a database file named `quilltap.db` and cannot read MongoDB at all. A separate command-line tool, `@quilltap/mongodb-to-sqlite`, copies a Quilltap 2.7 MongoDB database into a `quilltap.db` file that the current version can open. You need Node.js installed to run it with `npx`.

1. If your installation is older than 2.7, start it once with Quilltap 2.7 and then quit. The tool reads only the 2.7 layout, and 2.7 updates older data to it.
2. Make sure MongoDB is running, and back up the MongoDB database.
3. Check what will be copied. This counts the records and writes nothing:

   ```
   npx @quilltap/mongodb-to-sqlite --mongo-uri "mongodb://localhost:27017" --dry-run
   ```

   The tool reads the database named `quilltap`. If yours has another name, add `--db-name <name>`. If MongoDB needs a user name and password, put them in the address: `mongodb://user:password@host:27017`.
4. Quit Quilltap, then write the file into the `data` folder of your data directory. If a `quilltap.db` is already there, rename it first so you can go back to it.

   ```
   npx @quilltap/mongodb-to-sqlite --mongo-uri "mongodb://localhost:27017" --output ~/.quilltap/data/quilltap.db
   ```

   Add `--verbose` to see each step.
5. Start Quilltap. The first start takes longer than usual, because Quilltap updates the database in many steps and then encrypts it (see [Database Protection](database-protection.md)).

The tool copies only the database. Keep the rest of the old data folder, such as `files`, with it, and follow the steps in the **Move an installation from before Quilltap 2.8** section above if the folder is moving.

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
