---
url: /settings
---

# Shell Completion for the quilltap Command

> **[Open this page in Quilltap](/settings)**

Shell completion lets you press the Tab key in your terminal to finish a `quilltap` command for you: subcommands, flags, instance names and document store names. It saves typing and helps you find commands you have forgotten. This page explains how to turn it on for bash, zsh or fish. It applies to the `quilltap` command-line tool, not to the Quilltap web app.

## How it works

Run `quilltap completion <shell>`, where `<shell>` is `bash`, `zsh` or `fish`. The command prints a completion script to the terminal. You either load that script in your shell's startup file or save it in the folder where your shell looks for completions. Nothing is installed or changed until you do one of those two things.

Any other shell name prints an error ("Unknown shell") and exits with status 2. Running `quilltap completion` with no shell name prints an error asking for one and also exits with status 2. With `--json`, the script comes back inside a JSON object (`data.shell` and `data.script`) instead of as plain text. `quilltap completion --help` (or `quilltap help completion`) prints the help and exits with status 0.

## Set up bash

The simplest way is to append the script to your `~/.bashrc`:

```bash
quilltap completion bash >> ~/.bashrc
```

Run that command once only. Running it again adds a second copy of the script.

Instead of editing `~/.bashrc`, you can save the script in a system completion folder:

```bash
quilltap completion bash > /usr/local/etc/bash_completion.d/quilltap
```

On Linux the system folder is usually `/etc/bash_completion.d/quilltap`, and writing there needs administrator rights.

Then open a new terminal window, or run `source ~/.bashrc` in the current one.

## Set up zsh

There are two ways to set up zsh. Pick one.

### Option A: one line in .zshrc

Add this line to `~/.zshrc`:

```zsh
source <(quilltap completion zsh)
```

This is the simplest option. The cost is that `quilltap` runs every time you open a new terminal, which makes the shell start a little more slowly.

### Option B: a completions folder

This option starts faster and is the way zsh normally expects completions to be installed. First save the script in a folder of your choice:

```zsh
mkdir -p ~/.zsh/completions
quilltap completion zsh > ~/.zsh/completions/_quilltap
```

The file must be named `_quilltap`, with the leading underscore. zsh uses that underscore to recognize a completion file.

Then add these lines to `~/.zshrc`. The `fpath` line must come before `compinit` runs:

```zsh
fpath=(~/.zsh/completions $fpath)
autoload -Uz compinit
compinit
```

### oh-my-zsh and other zsh frameworks

A framework such as oh-my-zsh runs `compinit` for you. Either put the `fpath` line before the framework loads, or save the script as a plugin:

```zsh
mkdir -p ~/.oh-my-zsh/custom/plugins/quilltap
quilltap completion zsh > ~/.oh-my-zsh/custom/plugins/quilltap/_quilltap
```

Then add `quilltap` to the `plugins=(...)` line in `~/.zshrc`. If completion still does not appear, delete zsh's cache with `rm -f ~/.zcompdump*` and open a new terminal.

## Set up fish

```fish
quilltap completion fish > ~/.config/fish/completions/quilltap.fish
```

Fish finds new completion files by itself, so you do not need to restart the shell.

## What gets completed

- **Subcommands.** `quilltap d` and Tab suggests `db` and `docs`. `start`, `help` and `commands` are offered too.
- **Verbs inside a subcommand.** `quilltap db s` and Tab suggests `sql` and `schema`.
- **Flags for the command you are typing.** `quilltap stores docker-mounts --` and Tab lists only the flags that verb accepts.
- **Instance names.** `quilltap --instance ` and Tab suggests names from your instance registry (see the CLI instances page).
- **Document store names.** Names are offered after `--mount` and in the place where a verb expects a store, for example `quilltap stores ls Qu` and Tab. For `stores move`, `stores copy` and `stores link`, both the source and the destination store are completed.

Completion reads the command line the way `quilltap` itself does, so an instance flag typed early does not confuse it. `quilltap stores --instance Sandbox ` and Tab still offers the `stores` verbs (`quilltap docs` completes the same way, since `docs` is another name for `stores`). A verb's own flags belong after the verb (`quilltap stores ls Notes --links`); `quilltap` refuses them before it. Completion also offers the options every command takes: `--json`, `--quiet`, `--full`, `--blobs`, `--read-only`, `--no-input` and, for lists, `--offset`, and `--write` and `--dry-run` where a command takes them. The command names from before version 4.17 (`sync`, `memory-diff`, `db characters` and the rest) still work but are no longer offered. In bash and zsh, if you have already typed `-i`, `-d` or `--passphrase-file`, the store names come from that instance and not from the default one. Completion offers `--passphrase-file` (it completes a file name) and no longer offers the older `--passphrase`.

fish completes store names in the same places, but it always reads the default instance.

## If something goes wrong

**Tab does nothing at all.** The script has not been loaded. Open a new terminal window. In zsh, check that `compinit` runs after your `fpath` line, and delete `~/.zcompdump*` if you use a framework.

**Instance or store names are never suggested.** Names come from running `quilltap` itself in the background (`quilltap instances list` and `quilltap docs list`). If the instance's database needs a passphrase and the registry does not store one for it, the names cannot be read. Store the passphrase with `quilltap instances set-passphrase <name>` (the CLI instances page explains it), or set the `QUILLTAP_DB_PASSPHRASE` environment variable. Instance names are always offered, because they come from the registry file and not from a database.

**Store names come from the wrong instance.** Type `--instance <name>` or `-d <path>` earlier on the line, before the place where you press Tab. In fish, only the default instance is ever used.

**Completion is slow to start a new shell (zsh).** You are probably using Option A. Switch to Option B.

**The scripts need updating after an upgrade.** The script is a snapshot made by the `quilltap` version that printed it. After you upgrade `quilltap`, run the command for your shell again and replace the old script, so new subcommands and flags are included.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings")`

## Related Pages

- [Instance Registry](cli-instances.md) — register named instances so `--instance` completes
- [Document Stores from the Command Line](cli-docs.md) — the `docs` subcommand whose store names are completed
