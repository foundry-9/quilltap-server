---
url: /scriptorium
---

# Document Stores from the Command Line

> **[Open this page in Quilltap](/scriptorium)**

`quilltap stores` lets you list, read, search, write, copy and export your document stores from a terminal. A document store is a library of files that Quilltap indexes so that characters can read and search them. In the app you manage them in the Scriptorium. The command-line tool is useful for scripts, backups, bulk changes, and for checking that a file is where you think it is.

The command is `quilltap stores <verb>`. `quilltap docs` is another name for the same command, so `quilltap docs list` and `quilltap stores list` do the same thing; scripts written with `docs` keep working. Run `quilltap stores --help` (or `quilltap help stores`) for a short list of verbs, and `quilltap stores <verb> --help` for one verb's arguments, options and examples. Everything below applies to the same stores you see in the Scriptorium.

## When the server is needed

The verbs work in one of two ways.

- **Directly on the database.** Listing, showing, reading, searching, exporting and checking status open the instance's mount index database themselves. They work whether or not the Quilltap server is running.
- **Through the running server.** Anything that changes a store or uses the search index (`write`, `delete`, `mkdir`, `move`, `copy`, `link`, `rmdir`, `mvdir`, `sync`, `scan`, `reindex`, `embed`, semantic search and `read --base64`) sends a request to the running server. The tool finds the server through the port the instance's server recorded in its lock when it started, unless you pass `--port <number>` (or `-p`) or `--server-url <url>`. It never guesses a port, and it checks that the server that answers is the one holding this instance. This holds for every kind of store, including stores that are folders on your disk. If no server is found, it cannot be reached, or another instance's server answers, these verbs change nothing, print a message saying why, and exit with status 6. [Checking an Instance from the Command Line](cli-status.md) explains how the server is found.

## Naming a store and a file

Wherever a verb takes `<mount>`, give the store's name or its UUID. Names are not case-sensitive, accented letters included, and spaces before or after the name are ignored, so `"émile notes"` finds a store named "Émile Notes", as it does in the app. If two stores have the same name, the tool lists them with their UUIDs and exits with status 4, so you can try again with the UUID. A name that matches no store exits with status 3.

A store that has been renamed still answers to its old name, so a script written before the rename keeps working. The command prints a note such as `Note: "Lore" is a former name of "World Lore".` and carries on. An old name stops working once another store is given that name. The UUID never changes, so use it in a script that must not depend on names.

You can also write a store and path together as a `qtap://` address: `qtap://notes/today.md`. Any verb that takes a store and a path accepts this form. For `move`, `copy`, `link` and `mvdir`, give two addresses, one source and one destination. The `--mount` option of `find` and `grep` takes `qtap://notes/`. Only document stores can be addressed this way. `qtap://self/...`, `qtap://project/...` and `qtap://general/...` do not work in the command line, because there is no character or project in a terminal. Pass a store name or UUID instead.

## Looking at stores and files

```text
quilltap stores list                              # every store
quilltap stores show <mount>                      # one store, with counts
quilltap stores files <mount> [--folder <path>]   # a flat list of files
quilltap stores ls <mount> [path]                 # a listing like ls -l (alias: dir)
quilltap stores tree <mount> [path]               # an ASCII tree
quilltap stores status                            # extraction and indexing summary
```

Add `--json` to any verb for machine-readable output (see [Using the Command Line in Scripts](cli-scripting.md)). For `read`, the JSON holds the file's text in `data.content`; for a binary file, `content` reports only the size unless you also add `--blobs base64`. For `export`, the JSON lists the files written and skipped. In JSON output of `find`, `grep`, `ls`, `files` and `tree`, every row has a `uri` field with its `qtap://` address. Add `--uri` to `find`, `grep` and `files` to print that address instead of separate store and path columns. An address normally uses the store's name. It uses the store's UUID instead when two stores share the name, or when the store is named `Self`, `Project` or `General` (in any capitalization), because in a chat those words mean a character's own vault (the document store Quilltap keeps for that character), the project's files and Quilltap General. The UUID address still points at the store.

### ls

`quilltap stores ls <mount> [path]` lists one folder, or a single file if you give a file path. Each row has the type, the number of links, the size, the modification time, two one-character status columns and the name. Folders end with a slash.

The **text** column shows how the file's text is obtained:

| Mark | Meaning |
| --- | --- |
| `=` | The file is text already (Markdown, plain text, JSON, JSON Lines). |
| `T` | Text was extracted separately, for example from a PDF or DOCX, or from an image description. |
| `~` | Extraction is waiting or in progress. |
| `!` | Extraction was tried and failed. |
| `-` | No text is available or needed. |

The **emb** column shows whether the file has been indexed for semantic search:

| Mark | Meaning |
| --- | --- |
| `Y` | Every piece (chunk) of the file has an embedding (a numeric fingerprint of its meaning). |
| `~` | Some chunks do, or the embeddings are still being made. |
| `-` | The file has no chunks. |

The **links** column counts the paths that are hard-linked to the same document (see the section on links below). A value of 1 means the file stands alone. Add `--links` to list the other paths under each linked file.

Options for `ls`:

- `-R` or `--recursive` lists every file below the path, grouped by folder.
- `--sort name|time|size|links` chooses the order. The default is `name`, A to Z. Time, size and links sort largest or newest first.
- `-r` or `--reverse` reverses the order.

### tree

`quilltap stores tree <mount> [path]` draws folders and files as a tree, folders first. `--depth N` limits the depth (default 20). `--max-nodes N` limits how many entries are drawn (default 1000), and a message tells you when the limit was hit. `--json` prints the tree as nested JSON. `--long` is accepted but does nothing yet.

### status

`quilltap stores status` prints one row per store: how many files are text, extracted, waiting (`pending`) or failed, and how many chunks there are, how many have embeddings and how many are still waiting for one. To see which files are waiting or failed, ask for the detail: `--mount <store>` shows one store in full, including its five oldest waiting and failed files, and `--top N` shows that detail for every store with N files each. With `--json`, the summary has the same counts, and its lists of oldest files are empty unless you asked for the detail.

## Reading and exporting

```text
quilltap stores read <mount> <path>             # the stored contents
quilltap stores read --rendered <mount> <path>  # the file as plain text
quilltap stores export <mount> <outputDir>      # a whole store into a folder
```

`read` prints the file exactly as stored. It accepts a path in any letter case and tidies it (`./today.md` means `today.md`), so `notes.md` finds `Notes.md`. For a PDF that means binary data. If you try to print a binary file to the terminal, the tool refuses and tells you to redirect the output to a file (`> out.pdf`), or to add `--force`. `read --rendered` prints plain text instead. For a text document, that is the document's own current text, the same as `read` prints. For a PDF, a Word file (DOCX) or another uploaded file, it is the text Quilltap took out of the file, which is what characters actually see.

Add `--base64` to `read` to fetch the file through the server, which is useful for binary files. This needs the server.

`export` writes every file in the store into the folder you name, creating the folder if it does not exist. It is a one-way copy of the files only. It does not keep timestamps, empty folders or descriptions. To keep a store and a folder matching in both directions, use `quilltap stores sync`.

A text file in a folder that was not saved as UTF-8 (for example, one in an older Windows or Latin-1 encoding) is printed byte for byte by `read`. With `--json` it is reported as a binary file, so add `--blobs base64` to get its contents. With `--rendered` you get text in which each character that could not be read appears as `�`, along with a warning.

## Searching

```text
quilltap stores find [--mount <store|all>] [--type file|folder] [--ext <ext>] [--limit N] <pattern>
quilltap stores grep [--mount <store|all>] [--ignore-case] [-l] [--max N] [--context N] <pattern>
quilltap stores which <file|sha256> [--uri]
```

**find** matches your text against file names and paths, ignoring case. By default it looks for files. `--type folder` looks for folders. `--ext md` keeps only files with that extension. The default limit is 100 results.

**which** tells you whether a file is already stored, and where. Give it a file on your computer (it computes the file's SHA-256 checksum) or a SHA-256 checksum of 64 hex digits. It lists every place in every store that holds exactly those bytes, oldest first, and whether Quilltap filed it (the **filed** column shows the file's category, or `no` for a plain document). `(not stored here)` means no store holds those bytes. A picture converted to WebP when it was stored matches its stored WebP, not the original. It reads the database directly, so the server need not be running. The Quilltap API answers the same question at `GET /api/v1/files?action=find-by-sha256&sha256=<checksum>`.

**grep** looks for your text inside each file. In a text document, it searches the document's own current text. In a PDF, a Word file or another uploaded file, it searches the text Quilltap took out of the file. The match is a literal piece of text, not a pattern, and it is case-sensitive unless you add `--ignore-case` (or `-I`). `-l` prints only the file paths. `--max N` limits the matches shown per file (default 5). `--context N` shows N lines around each match.

Without `--mount`, both search all stores and show a store column. With `--mount`, the column is left out. Neither verb uses an index, so on a very large set of stores `grep` can take a while.

### Searching by meaning

When you remember the idea but not the words, add `--semantic` to `grep`:

```bash
quilltap stores grep --semantic --mount notes --top 5 "what did we decide about pricing"
```

The tool sends your query to the running server, which turns it into an embedding with the embedding profile you configured and returns the passages that are closest in meaning, with a score between 0 and 1. The options are `--top N` (default 20), `--threshold 0..1` (the lowest score to show, default 0.5) and `--mount`. Use a higher threshold for fewer, closer matches and a lower one when you are not sure what you are looking for.

A search of all stores leaves out the private stores of archived characters. If the server cannot read a store, or cannot tell which characters are archived, a warning says what was not searched. The passage you want may be there. Quilltap's log has the reason.

If you changed to an embedding model with a different size since the files were indexed, the search leaves out the text that still has an embedding of the old size. If all of the text you search is like that, it stops with a "dimension" error. Run `quilltap stores reindex` and `quilltap stores embed` for the store, or switch back to the earlier embedding profile. If no embedding provider is set up, it tells you to set one up in Settings. If the provider cannot be reached or refuses the request, the search stops and shows the provider's reason.

## Writing and changing files

```text
quilltap stores write <mount> <path> [localFile | --content <text>] [--base64] [--force --write]
quilltap stores delete <mount> <path> [--dissociate] --write
quilltap stores mkdir <mount> <path>
quilltap stores move <srcMount> <srcPath> <dstMount> <dstPath>
quilltap stores copy <srcMount> <srcPath> <dstMount> <dstPath> [--force --write]
quilltap stores link <srcMount> <srcPath> <dstMount> <dstPath>
quilltap stores rmdir <mount> <path> --write
quilltap stores mvdir <mount> <fromPath> <toPath>
```

### Deleting and overwriting need `--write`

`delete`, `rmdir`, and `write` or `copy` with `--force` remove or replace data that the command line cannot bring back, so they ask for confirmation first. Without `--write` (or its short forms `-y` and `--yes`), the command looks the path up in the store, prints what it would do, and changes nothing:

- In a terminal, it then asks `Apply? [y/N]`. Type `y` to go ahead; anything else leaves the store as it was.
- In a script (when standard input is not a terminal, or with `--json` or `--no-input`), it does not ask. It exits with status 2 and the error code `WRITE_REQUIRED`. With `--json`, the preview is in `error.details`.
- With `--dry-run`, it prints the preview and exits with status 0. Nothing is changed. With `--json`, the preview is `data`, with `dryRun: true`.

The preview needs no server. It reads the path the way the server does: `./today.md` and `notes//today.md` mean `today.md` and `notes/today.md`, and a backslash counts as a slash. Letter case does not matter, so `notes.md` finds `Notes.md`, and the preview shows the stored name. A path that leads outside the store, such as `../today.md`, stops with exit status 2. Add `--write` to run the command for real. The other verbs (`write` without `--force`, `mkdir`, `move`, `copy` without `--force`, `link`, `mvdir`) change nothing they cannot undo, and run without `--write`.

- **write** stores a file, taking the content from `localFile`, from `--content <text>` (the text itself, for a short file), or, if you give neither, from standard input (`cat draft.md | quilltap stores write notes today.md`). Giving both `localFile` and `--content` stops with exit status 2. It will not overwrite an existing file unless you add `--force`; it exits with status 7 if the destination exists. With `--force` (and `--write`) the new content replaces the old file in place: the file keeps its caption and its place in search, and if the write fails (for example, the disk is full) the old file is left as it was. This holds with or without `--base64`. Use `--base64` for binary files such as images. A store kept in the database saves pictures as WebP, so `photo.png` is stored as `photo.webp`. The command prints the stored name, and the existing-file check looks at that name. With `--dry-run`, the preview also uses the stored name: writing `photo.png` when the store already has `photo.webp` shows `photo.webp`, and says whether the file would be replaced or the write refused. A large lossless WebP (512 KB or more) is also re-compressed, but keeps its name. If the server cannot convert a picture, it keeps the name you typed; the preview cannot check this. With `--json`, the preview's `refused` field is `true` when the real command would stop because the file exists, and `requestedPath` holds the path you typed if the stored name is different.
- **delete** removes a file. It needs `--write`. Deleting a file that is already gone is not an error. If a character uses the file as a portrait or a chat avatar, or it is attached to a message, the command refuses, lists what uses it, and exits with status 7. Add `--dissociate` to clear those uses and delete the file: the portrait or avatar is removed from the character, and the message loses the attachment and gains a short note saying that it was deleted. The preview does not check whether the file is in use; the server checks when you run the command with `--write`.
- **mkdir** creates a folder. If it already exists, nothing happens.
- **move** relocates a file. It never overwrites, and it exits with status 7 if the destination exists.
- **copy** makes an independent file. `--force` replaces an existing destination in place, as `write --force` does: if the copy fails, the old file is left as it was. With `--force` it needs `--write`. A picture copied from a folder into a store kept in the database is saved as WebP, as with `write`, so `photo.png` is stored as `photo.webp`. The preview shows the stored name and says whether a file there would be replaced or the copy refused, and with `--json` it has the same `refused` and `requestedPath` fields as the `write` preview. A new copy between two stores kept in the database, or into a folder, keeps the name you typed.
- **rmdir** removes a folder only if it is empty. It needs `--write`.
- **mvdir** renames or moves a folder. It exits with status 7 if the destination already exists.

Every write checks a SHA-256 fingerprint of the file on both ends and reports an error unless the two match. When a picture is converted to WebP on the way in, the stored file cannot match the original, so `write`, `copy` and `move` do not count that as a mismatch; they print the stored name and say the store converted it. This includes a large lossless WebP that is re-compressed under the same name. For `write`, this holds with or without `--base64`. In `--json` output, `transcoded` (for `write`) or `converted` (for `copy` and `move`) is `true` when the store converted the picture. If the server is an older version that does not report the conversion, a large lossless WebP can still show a checksum mismatch even though it was stored.

### Hard links and copies

`link` makes two paths refer to one document. If you edit either path, both change, and the search index is rebuilt for both. A link needs both paths to be in the same kind of storage: database to database, or two folders on the same disk. Anything else is refused with `UNSUPPORTED`. A copy, by contrast, is a separate document. It may share stored bytes with the original until you edit one of them, but from then on they are independent. Deleting one path of a linked pair leaves the other as an ordinary file.

## Rescanning, reindexing and embedding

```text
quilltap stores scan <mount>
quilltap stores reindex <mount> [path] [--force]
quilltap stores embed <mount> [path] [--force] [--wait]
```

All three need the server. Use them when the index looks out of date or something stalled.

- **scan** looks at the store again for new, changed and removed files. Use it after you changed a folder-based store outside Quilltap.
- **reindex** extracts the text again and re-splits the files into chunks. With a path, it covers that file or everything under that folder. Without `--force`, it only handles files whose extraction is waiting, failed, skipped or not yet attempted, and files and picture descriptions whose text has no chunks yet. With `--force`, it redoes everything in scope. It finishes before it returns.
- **embed** queues embedding jobs for chunks that have no embedding. With `--force` it queues every chunk in scope. Files marked `embed: false` are left out either way and counted as skipped. With `--wait` it follows each job until it is done. A job whose attempt fails is retried by the server, and `--wait` keeps following it; a job that runs out of attempts counts as failed, and the command then exits with status 1. Without `--wait` it prints the job ids and returns.

## Docker folders: docker-mounts

When Quilltap runs in Docker, the container can see only the folders you share with it. Database-backed stores live in the instance's data folder, but filesystem and Obsidian stores point at other folders on your computer, and those must be shared as well. `quilltap stores docker-mounts` works out which folders to share:

```text
quilltap stores docker-mounts --instance Sandbox                  # a table
quilltap stores docker-mounts --instance Sandbox --format args    # only the -v flags
quilltap stores docker-mounts --instance Sandbox --json           # structured
```

The folders are shared at the same path inside and outside the container, so the paths recorded in the database stay valid. Stores that share a folder share one entry, and a folder inside another shared folder is left out. A folder that does not exist on this computer is skipped and reported, because Docker would otherwise create an empty folder in its place and the store would look healthy while being empty. The tool warns about macOS folders that Docker Desktop does not share by default, and about file-owner mismatches on Linux. It refuses on Windows, where this layout is not possible. With `--format args`, only the flags go to standard output and all the advice goes to standard error, so you can put the result straight into a `docker run` command.

## Running SQL on the mount index

For questions the verbs cannot answer, point the `db` tool at the mount index database:

```bash
quilltap db tables --database mounts
quilltap db sql "SELECT id, name FROM doc_mount_points" --database mounts
quilltap db repl --database mounts
```

`db repl` opens an interactive SQL prompt; it works only in a terminal.

A statement that reads runs at once. A statement that changes something needs `--write` and the server to be stopped; without `--write` it is tried inside a transaction that is undone, and the command tells you how many rows it would change.

## Options for every verb

These can go anywhere on the line, before or after the verb:

| Flag | Purpose |
| --- | --- |
| `-i, --instance <name>` | Use an instance from your registry. |
| `-d, --data-dir <path>` | Use a specific instance folder. |
| `--passphrase-file <path>` | A file that holds the instance passphrase, if it has one. You can set `QUILLTAP_DB_PASSPHRASE` instead. |
| `-p, --port <number>` | Server port for verbs that need the server. The default is the port recorded in the instance's lock by its running server. |
| `--server-url <url>` | The server's full address, for a server on another computer or behind a proxy. The `QUILLTAP_URL` environment variable does the same. |
| `-h, --help` | Show the help text. |

A verb's own options, such as `--json`, `--mount`, `--force` or `--ignore-case`, go after the verb: `quilltap stores find Manifesto --mount notes`, not `quilltap stores --mount notes find Manifesto`. Each verb takes only the options its help lists. An option it does not take, an option placed before the verb, or a word too many stops the command with exit status 2 and an error that says what went wrong, before anything is read or changed.

## If something goes wrong

**"No Quilltap server is running", "nothing answered" or "not the one holding instance", and exit status 6.** The verb needs the running server, and none was found for the instance, it did not answer, or the server that answered belongs to another instance. Nothing was changed. Start Quilltap (`quilltap start --instance <name>`, or the desktop app) and run the command again. Run `quilltap status --instance <name>` to see what the tool finds.

**"... belongs to "quilltap stores find"; put it after the command".** A verb's option was typed before the verb. Move it after the verb. The command did nothing.

**"Unknown flag ... for quilltap stores ...".** That verb does not take the option. The message suggests the one you probably meant; `quilltap stores <verb> --help` lists the rest. The command did nothing.

**A name matches more than one store.** The error lists each store's UUID. Use the UUID.

**`write` or `move` exits with status 7 and says the destination exists.** The destination already exists. Use `--force --write` with `write` or `copy`, or choose another path. `move` never overwrites.

**`delete` exits with status 7 and says the file is in use.** A character or a message still uses the file, and the message lists which. Nothing was deleted. Change those characters and chats first, or run the command again with `--dissociate --write` to clear the uses and delete the file.

**"Nothing was changed; add --write to apply" and exit status 2.** You ran `delete`, `rmdir`, or `write`/`copy` with `--force` without `--write`. The preview above the error shows what would happen. Run the command again with `--write` to do it, or with `--dry-run` to see the preview and exit 0.

**"Refused: this run is read-only".** `--read-only` was given, or the `QUILLTAP_READONLY` environment variable is set. Every verb that changes a store is refused. Nothing was changed.

**`ls` shows `!` in the text column.** Extraction failed for that file. Run `quilltap stores reindex <store> <path> --force`, and see the log with `quilltap logs`.

**`ls` shows `~` in the emb column for a long time.** Embedding is waiting on the job queue or has no provider. Run `quilltap stores embed <store> --wait`, and check that an embedding profile is set up.

**"The folder of this document store has not been scanned here yet, so it cannot be read."** The store reads a folder, and it is frozen. It came from an import or a restored backup, or it was frozen before its first scan had finished. Check the path of the folder, unfreeze the store in the Scriptorium, and wait for the scan to finish. See [The Scriptorium: Document Stores](mount-points.md).

**Semantic search finds nothing.** Lower `--threshold`, check `quilltap stores status` for embedding progress, and make sure the store has been indexed.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/scriptorium")`

## Related Pages

- [Using the Command Line in Scripts](cli-scripting.md) — JSON output, exit statuses and long lists
- [Checking an Instance from the Command Line](cli-status.md) — whether a server runs for an instance, and how the tool finds it
- [Syncing a Document Store with a Folder](cli-sync.md) — keep a store and a folder matching in both directions
- [The Scriptorium: Document Stores](mount-points.md) — the same stores in the app
- [Memories from the Command Line](cli-memories.md) — the same kind of tool for character memories
- [Instance Registry](cli-instances.md) — name instances for `--instance`
