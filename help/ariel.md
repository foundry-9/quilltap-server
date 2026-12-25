---
url: /salon
---

# Ariel: Terminals in a Chat

> **[Open this page in Quilltap](/salon)**

Ariel gives a chat a real terminal (a command line) running on the machine where Quilltap is installed. You type commands and see their output inside Quilltap. Characters in the chat can read what the terminal shows, so you can show them a build, a log or an error and discuss it. Characters cannot type into the terminal. Only you control the keyboard.

Use it to run commands without leaving the conversation: tailing logs, running a build, using the `quilltap` command-line tool, or working through a technical problem with a character who can see the output.

## What you should know first

A terminal opened here is a real shell, not a simulation.

- Commands run as the same operating-system user that runs the Quilltap server, with the same permissions, environment variables and PATH, except that Quilltap's own database key and `QUILLTAP_DB_PASSPHRASE` are left out. A command can read, change or delete anything that user can. If your database has a passphrase, the `quilltap` command asks for it when it needs it, unless you pass `--passphrase-file <path>` naming a file that holds it.
- A new terminal starts in your instance's `terminals` folder (the `terminals` folder inside Quilltap's [data directory](data-directory.md)), not in the server's own working directory. Quilltap creates the folder the first time it is needed and never deletes or moves what you put there. It is not part of a Quilltap backup, so copy anything you want to keep.
- The shell is the one named by your `SHELL` setting (bash or zsh on macOS and Linux), with `/bin/bash` as the fallback. On Windows it is the shell named by `COMSPEC` (normally Command Prompt), with PowerShell as the fallback.
- Each chat has its own terminal sessions. A session belongs to the chat it was started in.

Treat it as you would any terminal on your own machine. Be careful with commands that delete files.

## Opening a terminal

1. In a chat, click **Open terminal** in the toolbar above the message box (the code icon). This button is hidden while Terminal Mode is already open.
2. If the chat has no running terminal, Quilltap starts one and opens Terminal Mode. A message from Ariel appears in the chat.
3. If the chat already has running terminals, a dialog titled **Open Terminal Mode** lists them with their folder and start time. Click one to bring it into the pane, or click **New terminal** to start another.

A terminal also appears inside the chat as an embedded panel in Ariel's message. That panel has a **Collapse** button, a **Pop out** button (opens the terminal as its own tab or full page) and a **Kill session** button. While the terminal is showing in the Terminal Mode pane, the embedded panel shows a **Go to pane** button instead of the live terminal.

## Terminal Mode

Terminal Mode puts the terminal in a pane on the right of the Salon, with the chat on the left. Drag the divider between them to resize. It works like Document Mode.

If Document Mode is also open, the right side splits into two parts, with the document on top and the terminal below, and a second draggable divider between them. Both stay usable.

The terminal pane header has three buttons:

- **Maximize terminal** (and then **Restore split layout**) makes the terminal fill the window or returns to the split.
- **Close pane (terminal stays alive)** hides the pane but keeps the shell running. Click **Open terminal** again to return to the same session.
- **Kill terminal and close pane** (the red X) ends the shell and closes the pane. Click it once to arm it, and click again within four seconds to confirm. This prevents accidents.

Whether the pane is open, which session it shows and where the dividers are is saved with the chat. Reloading the page returns you to the same arrangement.

When the chat is open as a workspace tab, a terminal can also open as its own tab beside the chat. See [The Tabbed Workspace](tabbed-workspace.md).

## Keyboard shortcuts

- `` Control+` `` (the backtick key, left of 1 on a US keyboard) opens or closes Terminal Mode. It uses the **Control** key on every computer, a Mac included, and it works while you are typing in the message box. With several chats open as tabs, the shortcut only affects the chat you are looking at (or its own terminal and document tabs). The key goes by its position, so on other keyboard layouts press the key in that place.
- **Cmd+Shift+T** (Mac) or **Ctrl+Shift+T** (Windows and Linux), the shortcut earlier versions used, still works in the Quilltap desktop app. In a web browser those keys reopen the browser's last closed tab, so use `` Control+` `` there.
- **Escape** takes a maximized terminal back to the split layout when the keyboard focus is outside the terminal and outside any text field. Inside the terminal, Escape goes to the program running there, as it does in any terminal. If a dialog is open, Escape closes only the dialog.
- **F6** moves keyboard focus out of the terminal to the next control on the page, and **Shift+F6** moves back to the previous one. The terminal keeps the Tab key for itself (for shell completion), so use these to leave it.

Every Quilltap shortcut is listed in [Keyboard Shortcuts](keyboard-shortcuts.md).

## What characters can see

A character can read a terminal if two tools are enabled for it in the chat: **List Terminals** (`terminal_list`) and **Read Terminal** (`terminal_read`). With them, the character can list the chat's terminal sessions and read recent output: your commands, their results, directory listings and file contents. Characters cannot run commands, change files or press keys.

What the character reads is the text as it appears on your screen, not raw control characters. Quilltap keeps a faithful copy of the terminal screen for this. By default, Read Terminal returns the last 200 lines. A character can ask for up to 2,000 lines or for a specific line range. It can also ask for the raw byte stream, with the last 64 KB.

Full-screen programs such as the `vim` editor, the `less` pager or Claude Code do not scroll. They repaint the screen. While one is running, a character reading the terminal sees the picture currently on screen (and is told so). The normal scrollback returns when the program exits.

## Ariel's updates in the chat

Ariel posts a summary of terminal activity into the chat so characters (and you, later) can see what happened. A summary is posted when the terminal has been quiet for 30 seconds, or after 2 minutes of continuous activity, and when the session closes. For an ordinary shell the summary contains the commands and output since the last one. For a full-screen program it is a snapshot of the screen, posted only if the picture has changed.

## Closing a session

- **Kill** a session with the **Kill session** button on the embedded panel, or the red X in the Terminal Mode pane. Quilltap closes the terminal the way closing a terminal window does (it sends a hang-up signal). If the shell ignores it, Quilltap force-ends the shell about three seconds later. On Windows, which has no such signal, the shell is ended at once. Ariel posts a closing message in the chat.
- **Leaving the chat** does not close a terminal. It keeps running in the background until you come back or kill it.
- **Quitting or restarting Quilltap** disconnects every terminal, and a terminal from before the restart cannot be reopened. The **Open Terminal Mode** dialog lists only terminals that are running now, so it does not offer one.
- **Locking Quilltap** ends every terminal, including one with a command still running, and a terminal cannot be reopened after you unlock. This applies to the idle lock too. A program that a command detached from the terminal (with `nohup` or `setsid`, for example) is not ended and keeps running. See the **Auto-Lock (idle timer)** section of [Database Protection](database-protection.md).
- **Deleting the chat** ends every terminal that chat owned.

## What is saved

Each session's transcript is saved in the instance's `logs/terminals/` folder. If the file cannot be written, for example because the disk is full, the terminal keeps working without a transcript. A closed session and its transcript are deleted 30 days after the shell exits. If a chat is deleted or replaced by a restore, the daily maintenance run also removes the transcripts left behind, except for any shell still running.

Backups do not include terminal sessions or their transcripts. The chat and Ariel's messages in it are backed up, but the sessions are not. See [System Backup and Restore](system-backup-restore.md).

## Conveniences Ariel sets up

Your own shell configuration loads first. These additions come after it and never replace it.

- **Instance setting.** Every terminal has the environment variable `QUILLTAP_DATA_DIR` set to the instance the server is using. A plain `quilltap` command (to query the database, browse document stores or tail logs) therefore targets this instance, with no need for `--data-dir`. In Docker this is `/app/quilltap`.
- **A matching `quilltap` command.** If a `quilltap` already on your PATH is a different version from the server, Ariel makes the name `quilltap` run the version bundled with this installation. This works in bash and zsh. If the versions match, or no bundled command is found, your PATH is left alone.
- **Your usual history (zsh).** A zsh terminal uses your normal zsh history file, so the up arrow finds commands from earlier sessions, and commands you run here are saved for later ones. If your `.zshrc` names a different history file, that one is used.
- **Tab completion (bash only).** Pressing Tab completes `quilltap` subcommands and options.
- **Prompt with folder (bash only).** The prompt shows your current folder before the `$`.

## In Docker

The Docker image is deliberately small. In its terminal you will find `bash`, `zip`, `unzip`, the `quilltap` command and Node, and little else. `git`, `curl`, `wget` and `jq` are not included. The image is built on Wolfi, not Debian, so its package manager is `apk`, not `apt-get`. If you need other tools, build your own image `FROM` the published one and install them with `apk add`. This only affects what you type at the prompt. The `curl` tool that characters can use is a plugin and works without the command-line `curl`. Installations outside Docker are not affected.

## If something goes wrong

**The Open terminal button is missing.** It is hidden while Terminal Mode is already open. Close the pane (the dash button), or use the **Go to pane** button on the embedded panel.

**Terminal fails to start ("Failed to spawn terminal session").** The terminal component could not start on this machine. Look in the instance's `logs` folder (`combined.log`) for a `node-pty` error. On a desktop install, restart Quilltap. If it persists, reinstall or update.

**A character says it cannot see the terminal.** Turn on the **List Terminals** and **Read Terminal** tools for that character in the chat's tool settings. See [Tools](tools.md).

**A character reads something different from what I see.** If a full-screen program such as `vim` is running, the character sees the current screen, not the history. Exit the program to return to scrollback.

**The Tab key does nothing outside the terminal.** The terminal captures Tab. Press **F6** to move out.

**I closed the pane, but the terminal is still running.** That is the purpose of **Close pane**. Use the red X (kill) to end the shell.

**A command I need is missing in Docker.** See "In Docker" above.

**My session is gone after a restore or backup.** Terminal sessions are not part of backups. Start a new one.

## In-Chat Navigation

`help_navigate(url: "/salon")`

## Related Pages

- [The Tabbed Workspace](tabbed-workspace.md) — Terminals and documents as tabs beside the chat
- [Tools](tools.md) — Enabling the terminal tools for a character
- [Chats](chats.md) — The Salon and its toolbar
- [System Backup and Restore](system-backup-restore.md) — What backups include
- [CLI Documentation](cli-docs.md) — The `quilltap` command you can run in a terminal
- [Keyboard Shortcuts](keyboard-shortcuts.md) — Every shortcut in one list
