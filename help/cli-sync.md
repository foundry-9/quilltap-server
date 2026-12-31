---
url: /scriptorium
---

# Syncing a Document Store with a Folder

> **[Open this page in Quilltap](/scriptorium)**

`quilltap stores sync` keeps a document store (a library of files that characters can read, in the Scriptorium) and an ordinary folder on your computer in step with each other. Use it when you want to write in your own text editor, but have your characters read the same files. Edit a file in your editor and the next run copies it into the store. Edit it in the Scriptorium and the next run copies it out to the folder.

```text
quilltap stores sync Lore ~/Documents/lore --dry-run   # show what would happen
quilltap stores sync Lore ~/Documents/lore             # do it
```

If you changed the same file in both places since the last run, the tool does not guess. It reports a conflict and leaves both sides as they were. It reports the same conflict on every run until you settle it. See **Resolving a conflict** below.

Before version 4.17 the command was `quilltap sync`. Since version 4.20.0 that spelling no longer works; use `quilltap stores sync`. `quilltap docs sync` also works, because `docs` is another name for `stores`.

## Before you start

- **The Quilltap server must be running.** The store's files are written through the server, so that they are re-indexed and made searchable. If it is not running, the tool says so, changes nothing and exits with status 6. It finds the server through the port the instance's server recorded in its lock when it started, unless you pass `--port` or `--server-url`, and it checks that the server is the one holding the instance. It never guesses a port.
- **The store must be database-backed.** Stores that live in Quilltap's own database work. A store that already points at a folder on disk (a filesystem or Obsidian store) is refused, because it already is a folder. Use `quilltap stores list` to see each store's type, and see the Document Stores page for the store types.
- **A frozen store is only read.** If the store is frozen, you can copy it out with `--direction to-disk`, and a dry run works in every direction. A sync that would change the store (`--direction to-store`, or both ways, which is the default) is refused, and nothing changes on either side. To unfreeze the store, click the pencil on its card in the Scriptorium, untick **Frozen** and save.
- **The store must exist.** The tool never creates a store. If the name is wrong it prints "No document store found". The folder, on the other hand, is created for you if it is missing, except in a dry run.
- **The folder is found by the server, not by your terminal.** In the usual setup both are the same computer and you will not notice. If you run Quilltap in Docker, the folder must be inside a path that is shared into the container. `quilltap stores docker-mounts` lists the shares your stores need. A folder outside a shared path is refused, even in a dry run, because files written there would disappear when the container is recreated.

Always start with `--dry-run` the first time. It prints the plan and changes nothing.

## Naming the store

Give the store name or its id, as in `quilltap stores sync Lore ...`. Names are not case-sensitive, accented letters included, and spaces before or after the name are ignored. If two stores have the same name, the tool lists them with their ids and asks you to use the id. A store that has been renamed still answers to its old name, until another store is given that name; the tool prints a note naming the store it found. The id never changes, so use it in a scheduled sync. You can also write the store as `qtap://Lore/`, with nothing after the store name. A path inside the store, or `qtap://self/...` (which needs a character), is not accepted.

## How it decides what to copy

For every file, the tool compares the two sides in this order:

1. **Are the contents the same?** It compares a fingerprint (SHA-256) of each file. Identical fingerprints mean identical files.
2. **Which side is newer?** If the contents differ, the side with the newer modification time wins and is copied to the other side. The exception is when the record of the last run (see below) shows that both sides changed since then. That is a conflict, and nothing is copied.

If only the modification times differ and the contents are the same, the tool just updates the timestamp, and no data is copied. After a run, both sides have the same modification time, and the older of the two creation dates.

Folders are synced too, including empty ones.

## Options

```text
quilltap stores sync <store|qtap://store/> <path> [options]
```

| Flag | What it does |
| --- | --- |
| `--dry-run` | Print the plan. Change nothing on either side. |
| `--direction <which>` | `both` (default), `to-disk` or `to-store`. With a one-way direction, changes in the other direction show as `skip` lines. |
| `--prefer <which>` | Which side wins when file contents differ: `newer` (default), `store` or `disk`. `store` or `disk` also settles conflicts. |
| `--no-delete` | Do not carry any deletion to the other side in this run. A later run without the flag still can. |
| `--no-manifest` | Ignore the record of the last run and treat this as a first run. |
| `--json` | Print the plan and results as JSON (in `data`, or in `error.details` when the run failed or left a conflict). |
| `-p, --port <n>` | Server port. The default is the port recorded in the instance's lock by its running server. A value that is not a port number (1 to 65535) stops the command with exit status 2. |
| `-i, --instance <name>`, `-d, --data-dir <path>`, `--passphrase-file <path>` | Choose the instance. These are used only to find the store by name. |

`-p`, `-i`, `-d` and `--passphrase-file` can go anywhere on the line. The other options go after `stores sync`. An option it does not take, or a third word after the store and the folder, stops the command with exit status 2 before anything is copied. `quilltap help stores sync` (or `quilltap stores sync --help`) prints the options. With `--read-only` (or the `QUILLTAP_READONLY` environment variable) the command is refused, even with `--dry-run`, because it is a command that writes.

`--prefer store` and `--prefer disk` are absolute. They settle every difference in file contents in favor of the side you name, without looking at modification times. That includes files that are not in conflict, so check the plan with `--dry-run` first.

## Deletions and the record of the last run

The folder holds a small file, `.quilltap-sync.json`, in which the tool records what both sides contained at the end of the last run. This record is how it tells "this file is new on one side" from "this file was deleted on the other side". If a file was there last time and is gone now, it was deleted.

So on a first run, or with `--no-manifest`, a file that exists on only one side is **created** on the other side and never deleted. Deletions are carried over only when the record proves them. If a file was edited on one side and deleted on the other, that is a conflict, and neither side changes. Until you settle it, the record keeps what the file was when both sides last agreed, so the next run does not mistake it for a new file. The record belongs to one store. If you point the tool at a folder whose record belongs to a different store, it refuses.

To be safe, use `--no-delete`. That run carries no deletion over, and shows a `skip` line for each file or folder it held back. (A `.description.md` file you deleted is written again from the description in the store.) The record still remembers the deletion, so the next run without `--no-delete` carries it over. The same is true when `--direction` held a deletion back, or when a deletion failed: a later run that is able to carry it over does so. If the copy that is left has been edited in the meantime, the later run reports a conflict instead of deleting it.

If you deleted a file by mistake and want it back, use `--no-delete` until you have restored it. Copy it back from the other side yourself, or run the sync once with `--no-manifest`, which copies every file that exists on only one side to the other side. On a `--no-manifest` run the newer copy wins wherever the two sides differ, so settle any conflicts first.

The record file never enters the store.

## Changes made while a sync is running

The sync first reads both sides, and then copies and deletes. If you save, rename or add a file in between, on the side the sync was about to change, the sync leaves your version alone. The same goes for descriptions. The file's line in the report is marked `FAILED` and says that it changed while the sync was running, and the command exits with status 1. The rest of the sync goes ahead.

Run the sync again. It compares both sides afresh. If the file was also edited or deleted on the other side, it now reports a conflict, so you can choose. One case is different: if a picture was deleted on one side and only its description was edited on the other, the next run deletes the picture and its description. If you want to keep them, copy them back first.

## Files the sync ignores

Any file or folder whose name begins with a dot is invisible to the sync, on both sides, and is never copied or deleted. That includes `.git`, editor scratch folders and the `.DS_Store` files that macOS creates. The only exception is `.quilltap-sync.json` itself. Anything inside a dot-folder is also ignored.

An ignored file can still keep a folder in place. If you delete a folder on one side and the copy on the other side holds an ignored file, the sync deletes the other files in the folder but does not remove the folder itself. The report shows a `skip` line that names the ignored file. This is not a failure.

The store's own exclusion patterns are honored for the folder as well.

## Descriptions of images and other binary files

An image (an `.svg` drawing included), a PDF or another non-text file in a store can have a description, either typed in the Scriptorium or written by the image captioner. On disk, the description is a Markdown file next to the file, with `.description.md` added to its name:

```text
lore/harbour.png
lore/harbour.png.description.md
```

Edit the description file and the next run updates the description in the store. Delete it and the description is cleared. Delete the image and its description file goes with it, unless the sync could not read the description file, which then stays. The description of any other text document is not synced, because the text is its own description. The tool says so once with a `skip` line.

A real document in your store that happens to be named like `notes.md.description.md` is ambiguous, so the sync leaves it alone in both directions.

## Exact copies

Sync copies bytes exactly. A `.png` you add in the folder is stored as a `.png` with the same fingerprint. An upload through the Scriptorium window may convert an image to another format, but sync does not. A text file that is not valid UTF-8 (for example, one saved in an older Windows or Latin-1 encoding) cannot be copied exactly into the store, so it is not copied at all. See the next section.

The tool never reads or writes search chunks or embeddings. After a file changes in the store, the store does its normal re-indexing. For a PDF or Word file that includes extracting the text again, so the new version is searchable as soon as the sync finishes.

If two files in the store are hard-linked (one document with two paths, made with `quilltap stores link`), a change to one is carried to the other, and the report shows an extra line for it. If both paths are changed differently on disk in the same run, both are reported as conflicts and neither is copied.

A character's vault is a store too. Its core files (`properties.json`, the five required `.md` files, and `Wardrobe/instructions.md`) are never deleted by a sync. The tool reports a conflict instead. A vault belonging to an archived character cannot be synced at all until the character is brought back.

## Files the tool cannot read

Some files and folders are there but cannot be taken: you may not have permission to open them, or a text file (or a `.description.md` file) may not be valid UTF-8. The tool never treats them as deleted. It leaves the file as it is in the folder and in the store, and does the same for everything inside a folder it cannot open. It prints a `skip` line marked `FAILED` for each one, counts it as failed in the summary, and exits with status 1. The rest of the sync goes ahead.

To bring such a file back into the sync, fix its permissions or save it as UTF-8, and run the sync again.

If the folder you named cannot be read at all, or the store's own list of files cannot be read whole, the sync stops and changes nothing.

Files that the tool leaves out on purpose are not treated as deleted either. These are symbolic links and files that match the store's exclusion patterns. They are left as they are on both sides.

## Names that differ only by upper and lower case

The sync cannot keep two files apart if their names differ only by upper and lower case, such as `Notes.md` and `notes.md`. If your folder holds both, neither is synced, and they are reported as a conflict.

A store can also hold such a pair when the letter that differs is accented, such as `Café.md` and `CAFÉ.md`. The report then has a conflict line for one of them that names the other. The sync leaves both files in the store alone, and also the file of that name in your folder, because it cannot tell which of the two that file is. Two folders in the store can be such a pair too. In that case nothing inside either of them is synced. The rest of the sync goes ahead.

To settle it, rename one of the two in the store and run the sync again.

## Reading the report

Each line is one action:

```text
mkdir    disk   lore/maps/
create   disk   lore/maps/harbour.png    (sha 3f9a…, 412.0 KB)
describe disk   lore/maps/harbour.png.description.md
modify   store  chapters/03.md           (disk newer by 2h 14m)
touch    disk   chapters/01.md           (mtime 2026-09-19T14:02:11.000Z)
delete   store  drafts/old.md            (deleted on disk since last sync)
conflict —      notes/ideas.md           (both sides changed; --prefer to resolve)
```

The first column is the action: `create`, `modify`, `delete`, `mkdir`, `rmdir`, `describe`, `touch` (timestamp only), `skip` or `conflict`. The second column is the side that is **changed**. `modify store` means the store was rewritten from the file on disk. In parentheses the tool gives the reason.

The action lines go to standard output. Warnings and the one-line summary go to standard error, so you can pipe the lines without the extra text. The summary says how many were created, modified, deleted and so on, or "Already in step" when there was nothing to do (in a dry run, "Nothing to do").

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success, or nothing to do. |
| 1 | An error, at least one action failed (a file that changed while the sync was running counts), or a file or folder could not be read. |
| 2 | The command line has a mistake (an unknown option, a bad `--port`, an extra word), or the store is not database-backed. |
| 3 | No store has that name. |
| 4 | Two stores share that name; use the UUID. |
| 6 | The Quilltap server could not be reached. |
| 7 | At least one conflict is unresolved, or the store cannot be synced right now: it is frozen and the sync would change it, it is being converted or scanned, or already has a sync running. The same code is used when the folder holds the sync record of another store. |

A dry run uses the same codes, so a script can check for a clean plan before running the real sync. A mistake in the command line prints `Error:` and changes nothing; a conflict prints the report.

## Resolving a conflict

A conflict changes nothing on either side, and it comes back on every run until you settle it. Look at both versions first. To settle one file by hand, change either copy as the table says and run the sync again.

| The report says | What to do |
| --- | --- |
| both sides changed | Make the two copies the same, or use `--prefer` with the side that is right. |
| edited on one side and deleted on the other | Delete the edited copy too, or use `--prefer` with the side that still has the file, which copies it back. |
| a character vault keystone cannot be deleted | Use `--prefer store` to put the file back in the folder. |
| the caption changed, or differs, on both sides | Make the description and its `.description.md` file the same, or use `--prefer`. |
| two members of one hard-link group changed differently on disk | Make the two files on disk the same, or use `--prefer store`. |
| a folder on one side, a file on the other | Rename or remove one of them. Until then, nothing inside the folder is synced. |
| another name on disk differs only by case | Rename one of the two files on disk. |
| the store also has the file (or the folder) ..., and a sync cannot keep the two apart | Rename one of the two in the store. Until then, neither is synced, and nor is anything inside if they are folders. |
| reserved name | Rename the document in the store, so that its name does not end in `.description.md`. |

To choose a winner for the whole store, run:

```text
quilltap stores sync Lore ~/Documents/lore --prefer disk --dry-run   # check the plan first
quilltap stores sync Lore ~/Documents/lore --prefer disk             # the files on disk are right
quilltap stores sync Lore ~/Documents/lore --prefer store            # the files in the store are right
```

`--prefer` applies to every file that differs, not only to the conflicts. It never deletes an edited file: if the side you name is the one where the file was deleted, the conflict stays.

`--no-manifest` ignores the record of the last run, so it cannot see that both sides changed. The newer file wins. Do not use it to get past a conflict.

## If something goes wrong

**"Cannot sync ... without the Quilltap server".** Start Quilltap, or pass the right `--port`.

**"is a filesystem store".** The store is not database-backed. There is nothing to sync.

**"Cannot sync the document store ...: the store is frozen. Unfreeze it and try again."** The sync would have changed a frozen store, and nothing was changed. Untick **Frozen** in the store's settings and run the sync again, or add `--direction to-disk` to copy the store out without changing it. A sync that has begun to change files finishes, even if you freeze the store while it runs.

**"A sync ... is already running", "being converted", "being written back to a folder" or "wait for that to finish".** Only one sync can run for a store at a time, and a store cannot be synced while it is being converted or scanned. Wait for the other task to finish.

**The folder is rejected under Docker.** It is not on a path shared into the container. Use `quilltap stores docker-mounts` to see the paths to share.

**Files exist on one side but never appear on the other.** Check three things: whether the name starts with a dot, whether `--direction` limits the run to one way, and whether the report has a `skip` line for the file.

**A file I deleted came back.** On a first run, or with `--no-manifest`, the tool cannot tell a deletion from a new file, so it re-creates the file. Delete the file again and run the sync without `--no-manifest`, or delete it on both sides.

**A file I deleted is still on the other side.** Look for its `skip` or `FAILED` line in the report. If `--no-delete` or `--direction` held the deletion back, run the sync again without that option. If the deletion failed, fix the cause that the line gives and run it again. If it is a folder, it may still hold something the sync leaves alone, such as a `.DS_Store` file on disk or a `.description.md` file whose image is gone. The folder's `skip` line names one such file. Delete that file yourself, and the next run removes the folder, or names the next file if there is another.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/scriptorium")`

## Related Pages

- [Document Stores from the Command Line](cli-docs.md) — read, write and export one file at a time
- [The Scriptorium: Document Stores](mount-points.md) — the same stores in the browser, and the store types
