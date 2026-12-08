---
url: /settings?group=data-maintenance
---

# Downloading Cloud-Evicted Files with file-verify

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

`quilltap file-verify` is a command-line tool that makes sure your instance's database files are fully stored on your computer before anything tries to open them. You need it only if your Quilltap instance lives in a cloud-synced folder, such as iCloud Drive on a Mac. The tool is supported on macOS only for now.

## The problem it solves

Cloud-sync services save disk space by "evicting" files that have not been used for a while. An evicted file still shows up in the folder with its normal name and size, but its contents are no longer on your disk. Only a placeholder remains, and the cloud service downloads the real contents the next time something reads the file.

A database cannot wait for that download. If Quilltap opens a database file while it is still a placeholder, or only partly downloaded, the open fails with the message "file is not a database". Problems that follow from this include avatars and backgrounds that never appear and background jobs that fail.

`file-verify` reads each placeholder file from start to finish and throws the data away. The reading itself makes the cloud service download the file. When it finishes, the files are on your disk and the databases can be opened safely.

The Quilltap server does the same thing automatically every time it starts, before it reads the encryption key. The command is for the times you want to do it by hand, for example before you use another command-line tool on the instance, or to find out whether a download is stuck.

## Running it

```text
quilltap file-verify [--instance <name>] [--all] [--stall-ms <ms>] [--json]
```

You can run it whether or not the server is running. It does not open or decrypt any database and does not need your passphrase. It never changes a file.

| Flag | What it does |
| --- | --- |
| `-i, --instance <name>` | Use an instance from your registry (see the CLI instances page). |
| `-d, --data-dir <path>` | Use a specific instance folder. Give the instance root, the folder that contains `data/`, `files/` and `logs/`, not the `data/` folder inside it. Do not combine this with `--instance`. |
| `--all` | Read every top-level file, not only the ones that look evicted. |
| `--stall-ms <ms>` | How long a download may deliver no data before it is given up on. The default is 30000 (30 seconds). |
| `--json` | Print a machine-readable summary instead of progress lines. |
| `-h, --help` | Show the help text. `quilltap help file-verify` prints the same. |

If you give neither `--instance` nor `--data-dir`, the tool uses the `QUILLTAP_DATA_DIR` environment variable if it is set. Otherwise it uses your default registered instance, then the standard location for your operating system. If your default instance's folder no longer exists, the tool prints a warning and uses the standard location. [Managing Instances with quilltap instances](cli-instances.md) has the full rules.

### Examples

Fetch whatever has been evicted from one instance:

```bash
quilltap file-verify --instance Sandbox
```

Read every top-level file, to make sure everything is local:

```bash
quilltap file-verify --instance Sandbox --all
```

Allow a very large database two minutes of silence before giving up, for example on a slow connection:

```bash
quilltap file-verify --instance Sandbox --stall-ms 120000
```

Get a summary a script can read:

```bash
quilltap file-verify --instance Sandbox --json
```

## Which files it looks at

Only the files directly inside the instance's `data/` folder are considered. These include the main database, the LLM logs database, the mount index database and the key file. Folders are skipped, so the `backups/` folder, which can hold many large snapshots, is never touched.

A file counts as evicted when it reports a size but less of it is stored on disk than that size. Files that are already complete are skipped, and empty files are ignored because there is nothing to download. With `--all`, every file in that folder is read, evicted or not.

Running the command again is harmless. When nothing is evicted it prints "Nothing to fetch" with the number of files it checked and ends.

## The stall timer

`--stall-ms` is a patience limit for each chunk of data, not a limit for the whole file. The timer starts again every time more data arrives. A large database that downloads steadily never times out, however long it takes. Only a download that delivers nothing for the whole period is stopped and reported as failed.

## What the output means

Without `--json`, the tool prints one line per file as it downloads it, then a summary such as `Done — 3 secured, 0 failed.` With `--json`, it prints one JSON object whose `data` has these fields:

- `dataDir`: the folder it examined.
- `detectionSupported`: `true` on macOS, `false` elsewhere (no file is reported as evicted there).
- `checked`: how many top-level files it found.
- `targeted`: how many it tried to read.
- `downloaded`: how many it read successfully.
- `failed` and `failedNames`: the count and the names of files that did not finish.

The exit status is 0 when every file was read, or when there was nothing to read. It is 1 if any file failed to download; with `--json` the same fields are then in `error.details`. An instance name that is not registered exits with status 3. It is 2 if the command line itself has a mistake, such as an unknown flag; nothing is read then.

## If something goes wrong

**A file failed with "stalled".** No data arrived for the whole `--stall-ms` period. Check your internet connection and that the cloud service (for example iCloud Drive) is signed in and not paused. Then run the command again, with a larger `--stall-ms` if the file is very large.

**Quilltap still reports "file is not a database" at startup.** Run `file-verify --all` for the instance, wait for it to finish, and start Quilltap again. You can look for the original error with `quilltap logs`.

**The files are evicted again a while later.** This is how cloud storage works. `file-verify` fixes the moment, not the cause. A database that is kept open and used every day can still be evicted if the cloud service decides space is short. The lasting fixes are to keep the instance's `data/` folder on local storage that is not synced, or, on a Mac, to turn off "Optimize Mac Storage" so iCloud Drive keeps files on the disk.

**Nothing happens on Linux or Windows.** Detecting evicted files is built for macOS only. The server skips the startup check on other systems. On those systems this command prints a note saying so and reports no file as evicted. `--all` still reads every top-level file.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Instance Registry](cli-instances.md) — register instances so you can use `--instance`
- [Reading Logs from the Command Line](cli-logs.md) — find the "file is not a database" error after a failed start
- [Data Directory](data-directory.md) — what is inside an instance folder
