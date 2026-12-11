---
url: /settings?group=data-maintenance
---

# Managing Instances with quilltap instances

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

An instance is one self-contained Quilltap workspace: a folder that holds its own database, files and logs. Most people have one. You can keep several, for example one for personal writing, one for a shared project and one for testing an import. `quilltap instances` keeps a list of your instances by name, so you can type `--instance Sandbox` instead of a long folder path and a passphrase.

This page covers the command-line tool. The list is stored in a file on your computer, outside any instance.

## Where instances live

Each instance is a folder, called its root, with `data/`, `files/` and `logs/` folders inside it. The standard location depends on your system:

- macOS: `~/Library/Application Support/Quilltap/`
- Linux: `~/.quilltap/`
- Windows: `%APPDATA%\Quilltap\`

You can put an instance anywhere else and tell Quilltap where it is with `--data-dir <path>` or the `QUILLTAP_DATA_DIR` environment variable. Always give the instance root, such as `~/Documents/Quilltap/Sandbox`, never the `data/` folder inside it.

## The registry

The registry is a file named `instances.json`, in the same standard folder listed above. It holds, for each instance, a name, the folder path and, if you choose, the database passphrase. Run `quilltap instances path` to print its exact location.

Two things to know about this file:

- **It can contain passphrases in plain text.** Quilltap creates it so that only your own user account can read it (mode 0600). If group or other users can read it, or if another user owns it, the tool refuses to load it and prints the command that fixes it, for example `chmod 600 "<file>"`.
- **Names are not case-sensitive.** `--instance sandbox` finds an instance registered as `Sandbox`.

Registering an instance does not create, move or change the instance folder. It only adds an entry to the list.

## Commands

### List instances

```text
quilltap instances list
```

Shows each instance with its name, whether a passphrase is stored, and its path. The default instance has an asterisk (`*`). Running `quilltap instances` alone does the same. `list --json` prints the list as JSON (see [Using the Command Line in Scripts](cli-scripting.md)), and `list --names-only` prints one name per line.

### Add an instance

```text
quilltap instances add <name> [<path>]
```

Registers an instance. If you leave out the name or the path, the tool asks for them. It then asks:

1. If the folder does not exist, whether to save it anyway.
2. "Record a passphrase for this instance?" Answer `y` if the instance's database is protected by a passphrase and you want the tool to remember it. You type it twice, and the characters are hidden.

To skip the passphrase question, add `--passphrase-file <path>` to record the passphrase in that file, or `--no-passphrase` to record none. (The file holds only the passphrase; one line break at the end is dropped.)

If the instance already has a key file, the tool checks your passphrase against it and refuses to save a passphrase that does not match, or one that is not needed because the instance has no passphrase. If there is no key file yet, the passphrase is saved without a check. Adding a name that already exists replaces its path.

In a script (when standard input is not a terminal, or with `--no-input`), the tool cannot ask. Give the name, a path that exists, and either `--passphrase-file <path>` or `--no-passphrase`. Without one of those two, or with a missing name or path, or a path that does not exist, the command stops with exit status 2 (`INPUT_REQUIRED`) and nothing is saved. The tool never decides on its own to record no passphrase.

### Show one instance

```text
quilltap instances show <name>
```

Prints the name, path, whether a passphrase is stored (never the passphrase itself), the data folder, and whether the key file (`quilltap.dbkey`) and main database (`quilltap.db`) are present.

### Remove an instance

```text
quilltap instances remove <name>
```

Takes the name off the list. The aliases are `rm` and `delete`. Despite the word "delete", it does not touch the instance folder or any of your data. If the instance was the default, the default is cleared and the command says so.

### Rename an instance

```text
quilltap instances rename <old> <new>
```

Changes the name only. The path and the stored passphrase are kept, and if it was the default, it stays the default under the new name. The new name must not already be in use.

### Change or clear a stored passphrase

```text
quilltap instances set-passphrase <name>
```

The tool first asks "Clear stored passphrase?" Answer `y` to delete the stored passphrase. Otherwise it asks for a new one twice, and checks it against the instance's key file before saving, as `add` does.

It works only in a terminal; in a script it stops with exit status 2 (`INPUT_REQUIRED`). This changes only what the registry remembers. It does not change the passphrase that protects the instance's database. To change the real passphrase, open **Settings**, go to the **Security** group, and use the **Encryption Passphrase** card.

### Set or clear the default instance

```text
quilltap instances default <name>
quilltap instances default
quilltap instances default --clear
```

With a name, it makes that instance the default. With no argument, it prints the current default or `(none)`. With `--clear`, it removes the default.

## Which instance a command uses

For the `quilltap` commands that read or change an instance (`db`, `docs`, `memories`, `logs`, `sync`, `themes` and the others), the choice is made in this order. The first match wins:

1. `--data-dir <path>` (or `-d`)
2. `--instance <name>` (or `-i`)
3. The `QUILLTAP_DATA_DIR` environment variable, if it is set
4. The registered default instance
5. The standard location for your operating system

Note that if `QUILLTAP_DATA_DIR` is set in your shell, the registered default is not used.

A `~` at the start of a path means your home folder, in `--data-dir` and in `QUILLTAP_DATA_DIR` alike. This matters when the variable is set somewhere the shell does not expand `~`, such as a quoted assignment, an env file or a service definition: `QUILLTAP_DATA_DIR='~/Quilltap/Sandbox'` means the `Quilltap/Sandbox` folder in your home folder, as it does for the server.

Inside the Quilltap Docker image, `QUILLTAP_DATA_DIR` is ignored, as the server ignores it there. Without a flag or a registered default, the instance is the container's `/app/quilltap` folder.

If the registered default cannot be used, because its folder no longer exists or the registry names a default it does not hold, the command prints one warning line and goes on with the standard location:

```text
Warning: the registered default instance "Sandbox" could not be used (its folder /Users/you/Quilltap/Sandbox does not exist); using /Users/you/Library/Application Support/Quilltap instead.
```

Fix it with `quilltap instances default <name>` to choose another default, or `quilltap instances default --clear`.

You cannot give both `--data-dir` and `--instance` in one command. The tool stops with "Specify either --instance or --data-dir, not both."

`--instance`, `--data-dir` and `--passphrase-file` are global flags: they can go anywhere on the line, so `quilltap --instance Sandbox logs` and `quilltap logs --instance Sandbox` mean the same. `-i` is the short form of `--instance` in every command, `quilltap memories` included. `--json` is global too. A command's own flags are different: they go after the command's words, as in `quilltap instances list --names-only`. Written before them (`quilltap instances --names-only list`), the command stops with an error that says where the flag belongs.

If a command falls back to the standard location while you have other instances registered, it prints a one-line hint on screen. Set the environment variable `QUILLTAP_QUIET_HINTS=1` to silence it.

Starting the server takes `--instance` and `--data-dir` the same way: `quilltap start --instance Sandbox` (or `quilltap --instance Sandbox`, since `quilltap` alone means `quilltap start`) starts Quilltap on that instance's folder. Starting the server does not use the registered default, and never prints the warning about it. Without either flag the server uses `QUILLTAP_DATA_DIR`, or the standard location.

`quilltap instances restore-key` uses none of these fallbacks. It rebuilds a key file, so it needs an instance name (as the argument, or with `--instance`) or `--data-dir` on the command line.

## Rebuilding a lost or locked key file

```text
quilltap instances restore-key <name>
quilltap instances restore-key --data-dir <instance-root>
quilltap instances restore-key <name> --dry-run
quilltap instances restore-key <name> --no-passphrase --write
```

Every instance has a key file, `quilltap.dbkey`, in its `data/` folder. The file does not hold the secret itself. It wraps the instance's encryption key, which the setup screen calls your recovery key and the command-line tool calls the pepper, behind a passphrase if you set one. The recovery key is shown once, on the **Save your recovery key** screen the first time you run Quilltap. If you kept it, you can always get back in: this command builds a new key file from the pepper. It is the only way back in from outside the app when the key file is lost or the passphrase is forgotten.

How it works:

- The tool reads the recovery key from the `ENCRYPTION_MASTER_PEPPER` environment variable, or asks you for it at a hidden prompt. It never accepts the key as a flag, because command lines are saved in shell history and visible to other programs.
- Before it writes anything, the tool tries the recovery key on the instance's encrypted databases and prints which of them open. If they do not open, it stops. A key file that holds the wrong key is worse than none: Quilltap would use it and report a healthy database as corrupt.
- It prints what it would write. Rewriting the key file cannot be undone from the command line, so it needs your confirmation. In a terminal it asks `Apply? [y/N]`; type `y` to go ahead. In a script (when standard input is not a terminal, or with `--json` or `--no-input`) it does not ask: without `--write` it changes nothing and exits with status 2 (`WRITE_REQUIRED`). `--dry-run` prints the same preview and exits with status 0.
- The new file's passphrase comes from the file named by `--passphrase-file <path>`, or `--no-passphrase` for none. With neither, in a terminal it asks for one, twice (leave it blank for none). In a script, `--write` without either of them stops with exit status 2 (`INPUT_REQUIRED`) before anything is touched, so a script never writes a key file with no passphrase by accident.
- An existing key file is first copied to `quilltap.dbkey.bak-<timestamp>`. If the existing file holds a different key from the one you gave, a warning says so on the screen before anything is written.
- If the existing key file is damaged and cannot be read (for example, it was cut short by a crash), the tool says so, keeps it as `quilltap.dbkey.bak-<timestamp>` exactly as it was, and writes the new file. `--dry-run` writes nothing, not even the backup. If the damaged file cannot be backed up, the tool stops without writing anything. A key file the tool has no permission to read is not treated as damaged: the tool stops with an error and changes nothing.
- The backup and the new file are each written to a temporary file first and then moved into place, so a write that is cut off leaves no half-written file.
- If the new file cannot be written (for example, the existing key file is read-only), the tool stops with `Could not write the .dbkey at <path>` and the system's error, and names the backup that holds the previous key file. A read-only key file is left exactly as it was.
- Where the key file cannot be replaced by a new file (for example a key file mounted into a Docker container on its own), the tool writes it in place and prints a warning that the write was not protected against a crash.
- If the new file cannot be read back, the tool puts the previous file back from its backup. If that fails too, the error names the backup file that holds the previous key. If there was no previous file, the error says so and leaves the new file where it is.
- Reading the key file never changes it. Only a run that writes (`--write`, or `y` at `Apply?`) does.
- If the instance is registered, its stored passphrase is updated to match the new one.

Run it with Quilltap stopped. The command refuses while the instance's lock is held. The lock counts as held until its last sign of life is five minutes old, even if the program has exited, so after stopping the server you may need to wait a few minutes.

| Flag | Meaning |
| --- | --- |
| `--passphrase-file <path>` | Use the passphrase in this file for the new file, without prompting. |
| `--no-passphrase` | Make the new file need no passphrase. |
| `-d, --data-dir <path>` | Rebuild the key for an instance that is not registered. |
| `-y, --write`, `--yes` | Write the key file without asking `Apply?`. In a script, also give `--passphrase-file` or `--no-passphrase`. |
| `--dry-run` | Print what would be written and change nothing. |

When there is no encrypted database to check the recovery key against (for example a new instance), the preview says so, and your answer to `Apply?` (or `--write`) decides. The old `--force` flag is still accepted and changes nothing.

`rebuild-key` works as a second name for `restore-key`.

Saved character archives are not covered. Archive bundles are encrypted with the passphrase, not the recovery key, and only the **Encryption Passphrase** card (**Settings**, **Security** group) re-encrypts them. A bundle made under a passphrase you have since replaced still needs the old one.

## Where the command-line tool keeps the server

The first time you run `npx quilltap` (or after an upgrade), it downloads the Quilltap server for that version and keeps it on your computer:

| Platform | Folder |
|---|---|
| macOS | `~/Library/Caches/Quilltap/cli-standalone/` |
| Linux | `~/.cache/quilltap/cli-standalone/` (or `$XDG_CACHE_HOME/quilltap/cli-standalone/`) |
| Windows | `%LOCALAPPDATA%\Quilltap\cli-standalone\` |

Each version gets its own folder inside. The tool keeps the version it just started and the two most recently started others, and deletes older ones, but never one that a running Quilltap server is using. The folder named `standalone/` next to it belongs to the Quilltap desktop app; the command-line tool never touches it. If you do not use the desktop app, you can delete `standalone/`.

## Getting help for a command

`quilltap help instances` lists the `instances` commands. `quilltap help instances add`, `quilltap instances add --help` and `quilltap instances add -h` all print the same help for one command: what it takes, its flags and examples. Asking for help never changes anything.

## If something goes wrong

**"... belongs to "quilltap instances list"; put it after the command".** A command's own flag was typed before the command, as in `quilltap instances --names-only list`. Move it after: `quilltap instances list --names-only`. Mistakes in how a command is typed (an unknown command or flag, a misplaced flag, a missing value) stop the command with exit status 2, before it changes anything.

**"Unknown instance".** The name is not in the registry. The message lists the names that are. Run `quilltap instances list`.

**"Refusing to read ... permissions".** Someone made `instances.json` readable by other users. Run the `chmod 600` command shown in the message.

**A command used the wrong instance.** Check `quilltap instances list` for a default marked `*`, and for a `QUILLTAP_DATA_DIR` setting in your shell (which overrides the default). Add `--instance <name>` to be explicit.

**"The registered default instance ... could not be used".** The default's folder was moved or deleted, so the command used the standard location instead. Point the default at an instance that exists with `quilltap instances default <name>`, or clear it with `quilltap instances default --clear`. If you moved the folder, register the new path with `quilltap instances add <name> <path>`.

**"Passphrase does not unlock this instance's .dbkey".** You typed the wrong passphrase, or the instance was changed since you last saved it. Try again, or use `restore-key` if you have the recovery key.

**"Does not require a passphrase".** The instance has no passphrase, so there is nothing to store. Skip the passphrase.

**restore-key says the lock is held.** Stop Quilltap and wait about five minutes. See the Database Protection page for how the passphrase and key file work.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Using the Command Line in Scripts](cli-scripting.md) — JSON output, exit statuses and long lists
- [Database Protection](database-protection.md) — the passphrase, the key file and the recovery key
- [Data Directory](data-directory.md) — what an instance folder holds
- [Reading Logs from the Command Line](cli-logs.md) — read an instance's logs by name
- [Shell Completion](cli-completion.md) — tab-complete instance names
