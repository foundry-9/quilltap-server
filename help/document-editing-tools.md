---
url: /salon/:id
---

# Document Editing Tools

> **[Open this page in Quilltap](/salon)**

Document editing tools let a character read, search, edit and organize files during a chat without you copying anything into the message. A tool is something a model can call to do a job. These tools all have names that start with `doc_`. This page lists them, explains how a character addresses a file, and covers what to check when they do not work.

You do not run these tools yourself in a normal chat. You ask in plain language ("add a section on the harbor to the setting notes") and the character picks the tool. Each tool call and its result appears in the chat. To run one yourself, see [Run Tool](run-tool.md).

## When the Tools Are Available

The tools are offered to a character only when both of these are true:

1. The chat belongs to a project.
2. The project has at least one linked document store. Every project has its own store, and you can link more. See [The Scriptorium](mount-points.md).

In a chat with no project, characters do not get these tools. They can still use files you attach to a message. See [Using Files with AI](files-with-ai.md).

### Turning Them Off or On

In the Salon (Quilltap's chat screen), open the right-hand sidebar, open the **Chat** section and click **Tools…**. The **LLM Tool Settings** dialog opens. The document tools are in a group called **Document Editing**. You can switch off the whole group, or individual tools. For example, leave the reading tools on and switch off the writing tools to keep characters from changing files. Project-wide defaults are in the project's own tool settings. See [Configuring Chat Tools](tools-settings.md). In the list, a tool that is unavailable says why, such as "Chat must be associated with a project".

## The Tools

### Reading and Searching

| Tool | What it does |
|---|---|
| `doc_read_file` | Reads a file. Takes `offset` (first line, counting from 1) and `limit` (number of lines) for long files. A `limit` of 0 reads the whole file |
| `doc_list_files` | Lists files. Can filter by folder, by a glob pattern and by scope |
| `doc_grep` | Searches inside files for text or a regular expression. Shows matching lines with their file paths and line numbers |
| `doc_read_frontmatter` | Reads the YAML block at the top of a Markdown file (its front matter). Can ask for specific keys |
| `doc_read_heading` | Reads everything under one heading of a Markdown file |

Details that matter:

- `doc_list_files` patterns are globs, and capital letters do not matter. `*.md` or a bare `CHANGELOG.md` matches that name in any folder. `drafts/*.md` stays in one folder. `**/` crosses any number of folders, so `**/CHANGELOG.md` also finds a file at the top. `*.{md,txt}` matches either extension.
- Without a `mount_point`, `doc_list_files` and `doc_grep` look in every store the character can reach. `doc_list_files` also takes `folder` (list one folder) and `recursive` (on by default; set it to false to list only what is directly in the folder, with its subfolders named but not opened). `doc_grep` also takes `path`, which limits the search to one file or to everything in one folder.
- The `folder` and `path` must be the whole name: `Notes` means the folder `Notes`, and not `Notes-archive`. In a store kept in the database, capital letters from A to Z do not matter, so `notes` finds `Notes`. In a store kept in a folder on your computer, your computer's disk decides. A path that starts with `/` or contains `..` is refused. Hidden folders (whose names start with a dot) in a store kept in a folder on your computer are left out unless you name one.
- When part of a store cannot be read, `doc_list_files` and `doc_grep` go on with the rest. The answer ends with a line that starts with "Could not be read" and names the folders, files or stores that are missing from it. If the character asks for a file or folder inside a folder that your computer does not let Quilltap open, the answer names that outer folder. When Quilltap cannot check whether a character may read a file, it leaves the file out and the answer does not mention it. If the character asked for one store by name, and that store's folder cannot be reached (for example because its drive is not connected), the tool fails and says so.
- `doc_list_files` leaves out clutter by default: hidden system files such as `.DS_Store`, and the automatic images Quilltap generates in `character-avatars` and `story-backgrounds` folders. Pass `includeAutomaticImages: true` to include them. Images a character saved on purpose to an album are always listed.
- `doc_grep` ignores case by default (`case_sensitive`), matches literal text unless `is_regex` is true, can show `context_lines` lines around each match, and returns at most 100 matching lines unless `max_results` says otherwise (0 counts as not given). Searching for plain words also ignores the difference between curly and straight quotes.
- `doc_read_heading` takes the heading text without the `#` marks. If the same heading text appears at more than one level, `level` (1 to 6) chooses which. `doc_update_heading` finds its heading the same way. A line that starts with `#` inside the front matter or a code block is not a heading.
- A file you attached to a chat is readable and searchable too, by `doc_read_file` and `doc_grep` alike. A Markdown, text or JSON upload is returned as it arrived. For a PDF or Word document, the tool returns the text extracted when it was uploaded, with a short note saying so. A Markdown or text upload can also be edited like any other document, and the first edit files it as an ordinary document. In a store kept in a folder on your computer, that edit saves it into the folder. Such a store can also hold uploads that are kept in the database and not in the folder. The tools list, search and read those as they do the files in the folder. If the folder has a file at the same path as such an upload, the tools use the file in the folder.

### Editing

| Tool | What it does |
|---|---|
| `doc_write_file` | Creates a file, or replaces a file's entire contents. The write fails if someone changed the file after the tool started, or if a new file's path was taken in the meantime. `expected_mtime` (the modification time from an earlier read) also makes it fail if someone changed the file since that read. A write that would delete most of an existing file is refused unless it sets `allow_shrink: true` (see Troubleshooting) |
| `doc_str_replace` | Replaces exact text. The text to find must occur exactly once. The character is expected to read the file first and include enough surrounding text to be unique |
| `doc_insert_text` | Inserts text before or after a unique anchor string, or at the start or end of the file. At the start or end, the text is put on lines of its own. In a Markdown file, the start is below any front matter that holds properties. Beside an anchor, the text goes exactly there with no line breaks added, so a character that wants to continue the last line of a file should use an `after` anchor |
| `doc_update_frontmatter` | Sets, changes or removes front matter keys. By default it merges with what is there. A value of `null` deletes a key. Set `replace_all` to replace the whole block instead. It creates a front matter block if none exists. It changes nothing if there is a block that cannot be read (see Troubleshooting) |
| `doc_update_heading` | Replaces the text under one heading. By default it keeps any subheadings and replaces only the text before the first one. Set `preserve_subheadings` to false to replace the whole section. The new text is put on lines of its own, so the heading after it stays a heading. Empty text clears the section |

`doc_str_replace` and `doc_grep` match accented letters loosely by default, so "Nimue" finds "Nimuë". Set `normalize_diacritics` to false for an exact match. `doc_str_replace` also has a `case_sensitive` option, on by default.

### Managing Files and Folders

| Tool | What it does |
|---|---|
| `doc_move_file` | Moves or renames a file of any kind, including an uploaded picture or PDF. In a database-backed store, a picture or PDF cannot be given a text file's extension, such as `.md`, and a text document must keep one. The first rule also holds for an upload that a store on your computer keeps in the database. A new name in the same folder is a rename, and the new name may differ only in capital letters (`notes.md` to `Notes.md`). It will not overwrite an existing file, even if another file appears at the destination while the move is under way. In a store kept in a folder on your computer, moving a symbolic link (a file that only points to another file) moves the link. The file it points to stays where it is, and the link still opens it |
| `doc_copy_file` | Copies a file to a different document store. It will not overwrite, even if another file appears at the destination while the copy is under way. It creates folders as needed. It works for text files only, so it cannot copy pictures or PDFs. If the destination is an existing folder, the file keeps its name |
| `doc_delete_file` | Permanently deletes a file. It cannot be undone. In a store kept in a folder on your computer, a symbolic link (an entry that only points to another file) is removed as the link, and the file it points to stays. This also works when that file no longer exists. A link that points outside the store cannot be deleted from Quilltap |
| `doc_create_folder` | Creates a folder and any missing parent folders. It succeeds quietly if the folder exists |
| `doc_delete_folder` | Deletes an empty folder only. A folder with anything in it is refused, including one that holds only uploads kept in the database. In a store kept in a folder on your computer, a folder that is a symbolic link (it only points to another folder) is removed as the link, and the folder it points to stays |

### Document Mode Tools

Document Mode is a document editor that opens beside the chat. You can also open it yourself from **Library** with **Open Document…**.

| Tool | What it does |
|---|---|
| `doc_open_document` | Opens a file in Document Mode, where everyone in the chat, you included, can see and edit it. With no path, it starts a new blank document (`title` names it). A blank document goes in the project's store when the character is on the project's roster, and otherwise in the Quilltap General store. With a path and `create` set to true, it starts a new, empty document at that path if no file is there, and opens the file that is there if one is; the character needs permission to write at that path. Without `create`, a path that names no file is an error. Like the other tools, its `scope` defaults to `document_store`, so `mount_point` and `path` together open a file from that store; a `qtap://` address avoids any doubt about where the file is. `mode` is `split` (chat and document side by side, the default) or `focus` (the document fills the screen). If the file is already open and the character writes its path in other upper- or lowercase letters, the open tab is used and no second one opens, wherever the store treats both paths as the same file |
| `doc_focus` | Scrolls an open document to a heading (`anchor`), a line (`line`) or a passage (`highlight`), highlights the passage briefly, and leaves a marker in the margin. `clear_focus` removes the marker. The path may be written in other upper- or lowercase letters wherever the store treats both as the same file |

### Tools Held in Reserve

Quilltap also has `doc_move_folder` and four tools for binary files (`doc_read_blob`, `doc_write_blob`, `doc_list_blobs` and `doc_delete_blob`). Characters are not offered these in chats today, so they do not appear in Tool Settings.

### When a Tool Suggests Another Tool

When one of these tools cannot do what a character asked, its message may say which tool to try next. It suggests a tool only if the character can use that tool in that turn. For example, if you switch off `doc_list_files` for a chat, a failed `doc_open_document` does not suggest it.

Other text that the model reads can still name a tool you have switched off. This includes the descriptions of the tools, some messages from Quilltap's Staff, and the notice that a tool call was cut off before it could run. If the character then tries that tool, the call is refused.

## Where a Tool Looks: Scope

Most tools accept a `scope`:

- **`document_store`** (the default) works on a document store. `mount_point` names the store, by name or by its ID.
- **`project`** works on the project's own document store.
- **`general`** works on the Quilltap General store, the shared document store that belongs to no project or character. Files written there appear in the Scriptorium and can be searched like any other store's. Before version 4.16, `general` wrote to a plain folder on disk (`files/_general/`) instead. On upgrade, Quilltap copies those files into Quilltap General at the same paths and moves the originals into `files/_general/_general_store_archive/`. A name already taken in the store gets a numbered copy, such as `notes (2).md`, and pictures are stored as WebP.
- **`group`** works on the document stores of the Groups the acting character belongs to. It is available on `doc_list_files`, and in search to limit a search to those stores. A character sees only its own Groups' stores, never another character's.

## Your Own Vault: `self`

A character with a vault (a private document store of its own) can use the reserved name `self` as the `mount_point` anywhere a store is expected. It also works as `source_mount_point` and `dest_mount_point` on `doc_copy_file`. In `doc_list_files` and `doc_grep`, `self` limits the tool to the character's own vault.

```
doc_read_file(scope: "document_store", mount_point: "self", path: "Mail/letter-001.md")
doc_list_files(mount_point: "self")
```

`self` always means the character who is acting. It keeps working if the vault is renamed. The vault's real name and ID still work too. `self` resolves only for a character acting as itself. If you actually have a store named "self", reach it by its ID.

Any store that has been renamed still answers to its old name, in a `mount_point` and in a `qtap://` address, until that name is given to another store. The tool's reply gives the store's current name. See [The Scriptorium](mount-points.md).

A character that does not have System Transparency has a smaller reach into its own vault. Its top-level files and its `Prompts`, `Wardrobe`, `Outfits`, `Inventory`, `Atlas`, `Mail` and `images` folders are closed to these tools. `Scenarios`, `Knowledge`, `Tools`, `lore`, `files` and folders it makes itself are open. See [System Transparency](character-system-transparency.md).

## One Address for Any File: the `qtap://` URI

Instead of giving a scope, a store (`mount_point`) and a path separately, every `doc_*` tool accepts a single `uri`. If you give one, it replaces those three.

```
qtap://<store>/<path within the store>
```

```
doc_read_file({ uri: "qtap://self/Mail/1781578632981-from-friday.md" })
doc_write_file({ uri: "qtap://Project Files/Knowledge/rank_markings.md", content: "…" })
```

The first part after `qtap://` is read in this order:

- `self`: your own vault (`qtap://self/Backstory.md`).
- `project`: the project's document store (`qtap://project/Outline.md`).
- `general`: the Quilltap General store (`qtap://general/Scenarios/intro.md`).
- Anything else: a document store's name, or its ID if two stores share a name (`qtap://550e8400-e29b-41d4-a716-446655440000/notes/today.md`).

`self`, `project` and `general` always win. A store really named one of those must be reached by ID. Spaces and colons in names are written as `%20` and `%3A`, though a plain colon is also accepted.

Quilltap uses these addresses in tool results, search results and system notes. An address Quilltap shows to everyone always names the vault (for example `qtap://Abigail%20Character%20Vault/metadata.json`) and never uses `self`, because `self` means "whoever is reading", and the next character to follow the link would open their own file by mistake. A path given with no store at all is refused rather than guessed.

In the Salon, a `qtap://` address for a file that exists is shown as a link. Clicking it opens the file in the document pane. A link that appears outside a chat, such as in a file preview or a help page, opens the file in standalone Document Mode. If the file does not exist, the address stays plain text.

## JSON and JSONL Files

Quilltap treats JSON files as structured data.

- **`.json`**: `doc_read_file` returns the parsed object in `content`, with `parsed: true`, and the original text in `rawContent`. `doc_write_file` accepts either a JSON string, which is checked, or a native object or array, which is saved with indentation. Invalid JSON is rejected with an error and nothing is written.
- **`.jsonl` and `.ndjson`** (one JSON value per line): reads return a list of lines. Each entry has `line` and either `value` or `error`, so one bad line does not spoil the others. Writes need an array, one line per element.
- **`doc_str_replace`** works on the raw text of a JSON file. For changes to keys and values, writing the whole object with `doc_write_file` is safer.

## Diagram Files

A diagram can be a file of its own: a `.mmd` or `.mermaid` file (Mermaid), a `.dot` or `.gv` file (Graphviz) or an `.svg` file (a freeform drawing). The file holds only the diagram's code. The tools treat it as text:

- `doc_write_file` creates or replaces it, `doc_read_file` reads it, and `doc_str_replace` and `doc_insert_text` change part of it. This works in both kinds of store.
- `doc_grep` searches inside it. Semantic search does not, because a diagram file is not embedded.
- `doc_copy_file`, `doc_move_file` and `doc_delete_file` work as for any file.
- `doc_open_document` opens it beside the chat, where it is drawn above its code. With `create: true` it makes a new, empty diagram file.
- `doc_read_frontmatter`, `doc_update_frontmatter`, `doc_read_heading` and `doc_update_heading` refuse it, because a diagram has no front matter or headings.

To show a diagram file in a reply, a character can write an image link to it, such as `![Flow](qtap://Notes/flow.mmd)`. See [Diagrams](diagrams.md).

## Curly Quotes and Dashes in Edits

Characters often write curly quotes and long dashes, and Quilltap saves their text as written. Later, a character may quote a sentence back using plain straight quotes. To avoid failed edits over this, `doc_str_replace` and `doc_insert_text` work in two steps:

1. First they look for your text exactly as given.
2. Only if that finds nothing do they search again treating curly quotes as straight, dashes as hyphens, `…` as three periods and non-breaking spaces as ordinary spaces.

If the second search finds a match, the tool's reply says so. Nothing else in the file is changed. If a document uses both styles, the exact match always wins. This only affects matching. Quilltap does not rewrite the quotes in a file. The curly quotes you see in chat messages are added when the message is drawn and are not saved.

## Change Notes in the Chat

Whenever a character creates, edits, moves, renames, copies or deletes a file or folder, the Librarian (the part of Quilltap that reports document activity) posts a note in the chat. Each note names the character and links the file by its `qtap://` address.

- **New file:** the note shows the full contents.
- **Edit:** the note shows a diff of what changed. An edit that changes nothing posts no note.
- **Move, rename or copy:** the note gives the old and new addresses.
- **Folder created, moved or deleted:** the note says so.

A very long new file or diff is cut to about 150 lines or 6,000 characters in the note, with a marker and a link to the full file. The file itself is never shortened. When a character moves a file that you have open in Document Mode, your open copy follows it to the new address. This is also true if you opened the file through a symbolic link to it or to its folder, in a store kept in a folder on your computer. The same goes for a record that has a file of its own: when a character renames an Atlas entry, a garment, an inventory item or a disguise that you have open, your open copy follows it to the new file. In an autonomous room this happens at the end of the character's turn. If a file is deleted in Document Mode, in the Library, or by a character in a chat, it is closed in every chat that has it open, and the Librarian posts a note there (unless the file is closed to characters). A file that is deleted from its own page, such as a scenario or a system prompt, or by clearing its editor, such as the dressing instructions or an image style, is closed without a note. With or without a note, the file's tab closes in a chat you have on screen, and you do not need to reload the page. When a character in an autonomous room deletes a file in a database-backed store, this happens at the end of the character's turn. If one of those chats still has unsaved text for the file, saving it creates the file again, and the document is open in that chat again. In an autonomous room, a file that the character opens and moves in the same turn is open at its new address, even if you had moved it somewhere else before the turn ended.

## When You and a Character Edit the Same Document

In an autonomous room, the changes a character makes to a document in a database-backed store are saved when its turn ends. If you save the same document while the turn is still running, Quilltap does not write the character's version over yours. This applies to `doc_str_replace`, `doc_insert_text`, `doc_update_frontmatter` and `doc_update_heading`:

- **You changed different parts of the text:** both changes are kept.
- **You both changed the same place in the text:** your text is kept and the character's change is not saved. The Librarian posts a note in the chat saying so, because an earlier note may already have shown the change as made. Ask the character to read the document again and repeat the change if you still want it.
- **The two cannot be combined safely:** the same happens when combining them would break a JSON file or the front matter, when the document is very large or was mostly rewritten, or when you have just closed it to characters with `character_write: false`.
- **You deleted, renamed or moved the document:** the character's change is not saved. A deleted document is not brought back, a renamed or moved one keeps its text, and nothing is written at the old address. The Librarian posts a note in the chat saying so.

`doc_write_file` replaces a whole file, so its text is never combined with yours. If you changed, deleted, renamed or moved the document after the character wrote it, the character's version is not saved, and the Librarian posts the same kind of note. If you changed it earlier, between the character's last read and its write, the write is stopped only if the character gave `expected_mtime`.

The same goes for a new file. If `doc_write_file` finds nothing at a path, but another character, a background task or you put a file there before the new one is saved, the file already there is kept and the character's version is not saved. Usually the character is told at once. In an autonomous room, the Librarian posts a note in the chat instead. `doc_copy_file` works the same way: a file that appears at the destination before the copy is saved is kept, and the copy is not made. `doc_open_document` never replaces a file with the new, empty document it creates, and in an autonomous room the Librarian posts the same note when the new document could not be saved. If the character itself moved a file to that path earlier in the same turn, `doc_open_document` creates nothing and tells the character so at once. If the character tries to open the moved file in that same turn, the tool says it can be opened there once the turn is over. If the new file is not saved, neither is any text the character adds to it later in the same turn, and none of that text goes into the file already there.

In an autonomous room, a character may move or rename a file in a database-backed store. If something else is put at the new path before the turn ends, the file already there is kept. The character's file stays at its old path, or, if the character created it in the same turn, at the path where it was created. The rest of the turn's changes are still saved. The Librarian posts a note in the chat saying that the move was not made. If the character had already moved the file once in that turn, it stays where that earlier move put it. If the file was open in Document Mode, it stays open at the path where the file is.

If you, another character or a background task delete the file before the turn ends, the file stays deleted and the move is not made, so the file is not at the new path. The Librarian posts a note in the chat saying so, unless the file was hidden from characters with `character_read: false`. If a different file is at the new path by then, for example one the character saved there in the same turn, that file is kept and the note mentions it. Any change the character made to the file in the same turn is lost with it, and the same note says so. If someone has made a new file at the old path in the meantime, that file is not moved.

The character may also write a new file at the old path in the same turn. If you, another character or a background task deleted the original, or moved it somewhere else, before the turn ends, the old path is free and the new file is saved there. If the move was not made because something else is at the new path, and the original is still at the old path, the new file is not saved. Neither is anything the character then did to the new file, such as adding text to it, moving it or deleting it. The original keeps its own text and stays where it is. The Librarian posts a second note saying that the new file was not saved.

In a store kept in a folder on your computer, writing, moving, renaming or deleting a file takes effect at once, even in an autonomous room. So does moving, renaming or deleting a folder. The search index follows right away. The change stays if the rest of the turn fails.

A character cannot move two files to the same path in one turn. The second move is refused, and the character is told at once.

In rare cases an error stops all of a turn's changes to database-backed stores from being saved. The Librarian then posts a note in the chat saying that none of them were saved.

If a character deletes an empty folder with `doc_delete_folder`, and something is put in that folder before the turn ends, the folder is kept with what is in it. No note is posted about this.

## What Characters Cannot Change

- A Markdown file whose front matter says `character_read: false` is invisible to characters: the document tools do not list, search, read or count it, and the `self_inventory` and `project_info` tools do not name or count it. If you have it open in Document Mode, `doc_focus` treats it as not open. One with `character_write: false` can be read, but characters cannot change, move, rename or delete it. A folder that holds either kind of file cannot be moved or deleted by characters. A symbolic link to such a folder can, because the folder itself stays where it is. Only front matter in Markdown files works this way. These flags never limit you. See [The Scriptorium](mount-points.md).
- A character cannot edit another character's defining files, or the `instructions.md`, `description.md`, `properties.json` and `state.json` at the top of a project's or group's store. See [Using Files with AI](files-with-ai.md).
- Other characters' vaults are read-only, and only when **Shared Vaults** is on. See [Shared Character Vaults](shared-character-vaults.md).

## Troubleshooting

### The character does not seem to have document tools

Check that the chat is in a project, that the project has a linked store, and that the **Document Editing** group is on in the chat's **Tool Settings**. Some models also do not support tools at all. See [Tools Usage](tools-usage.md).

### doc_str_replace says the text was not found or was found more than once

The text must match exactly once. Ask the character to read the file again and include more surrounding text. If the file changed since it was read, a fresh read helps.

### A tool says "Invalid arguments"

The model left out something the tool needs, or sent it in the wrong form. The tool did not run, so nothing was read or changed. The message names what to correct, and the character usually tries again by itself. If it does not, ask it to repeat the change. If this happens often, try a different model.

### A write was rejected for an out-of-date modification time

The file changed after the character read it, or while the character was writing it, perhaps because you edited it. Ask it to read the file again and repeat the change.

### A write was refused because something is now at the path

The character was creating, copying, moving or renaming a file, and another file appeared at the same path first. Nothing was overwritten, and a file that was being moved is still at its old path. Ask the character to read the file that is there, then change it or use a different name.

### A move was refused because the file changed while it was being moved

In a store kept in a folder on your computer, another program or character saved the file at the moment it was being moved or renamed. The newly saved file is kept at its old path. If the other program saved a file at the new path instead, both files are kept, and the file being moved stays at its old path. The message says which of the two happened. Ask the character to try the move again, with a different name if there is now a file at the new path.

### A write was refused because it would delete most of the file

`doc_write_file` replaces a whole file with the text the character sends. Sometimes a model tries to "save" a long file by copying it into the tool call and stops partway, which would leave only the beginning of the file. To prevent this, Quilltap refuses a write to an existing file when the new text is less than half the size of the old file and more than 20 lines shorter. Nothing is written, and the character is told to use `doc_str_replace` or `doc_insert_text` to change part of the file.

If the character really does mean to replace the file with much shorter text, it can call `doc_write_file` again with `allow_shrink: true`. New files, small edits and modest cuts are not affected.

### A tool says the front matter cannot be read

The file starts with a `---` line, but what follows is not a list of properties. Common causes are:

- A value with a colon in it that is not in quotation marks. Write `title: "The Inn: a tale"`, not `title: The Inn: a tale`.
- The same property written twice.
- No closing `---` line.
- Ordinary text between two `---` lines, meant as a divider at the top of the page.

`doc_read_frontmatter` says that the block cannot be read. `doc_update_frontmatter` refuses to change it, with `replace_all` too, so that nothing in the block is lost. The message says what is wrong and, when it is known, on which line. Correct the block yourself in Document Mode, or ask the character to correct it as ordinary text, then try again. If the `---` line is only a divider, put another line above it.

Everything between a `---` line at the top of the page and the next `---` line counts as this block, even when it cannot be read. So `doc_read_heading` and `doc_update_heading` do not work on a heading between the two, and search results do not name it as a section. The two tools say that the heading is inside this block. If the block cannot be read, they say so even when a later section has the same name, so that they do not read or change the wrong one. Put another line above the first `---` line and such headings are found again. When the block has no closing `---` line, headings are still found.

### A tool says the file is not saved as UTF-8 text

UTF-8 is the usual way of saving text with accents and symbols. A file saved in an older encoding, such as Windows-1252 or Latin-1, can be read (some characters appear as `�`), but no tool will change it or copy it, because saving it would damage the characters that could not be read. Document Mode opens such a file in a read-only viewer. Open the file in the program it came from, save it as UTF-8, and try again.

### A tool says the store is being converted

While a store is being converted between a folder and the database, Quilltap refuses every write to it, so the copy it is making cannot miss a change. The tool reports the refusal and writes nothing. Wait for the conversion to finish, then ask the character to try again. See [The Scriptorium: Document Stores](mount-points.md).

### The character says a file does not exist, but I can see it

The file may be protected with `character_read: false`, or it may be in a store the character cannot reach. For a character without System Transparency, the top-level files and several folders of its own vault are closed too (see "Your Own Vault" above). A protected file is reported as missing so that characters cannot find it by name.

### A tool says "That path cannot be written"

The character tried to create a file or folder, or to move or copy one, to a path where characters may not write. The tool gives the same answer for every reason, so that it does not reveal a hidden file. The usual reasons are:

- A Markdown file at that path has `character_read: false` or `character_write: false` in its front matter.
- The path is in a `Disguises` folder, which is closed to characters.

Nothing was changed. Ask the character to use a different path. To let characters write there, open the file yourself in Document Mode or the Scriptorium and change its front matter. A character that gets this answer can guess that something is at the path, so choose file names that give nothing away if that matters to you.

### A document tool changed something I did not want

Edits and deletions are permanent. Use a backup if the change matters. Switch off the writing tools in **Tool Settings** if you want characters limited to reading.

## In-Chat Navigation

To navigate to the chat settings where tools can be configured:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Using Files with AI](files-with-ai.md) — which files characters can reach, and what they cannot change
- [The Scriptorium](mount-points.md) — document stores, links and protection flags
- [Configuring Chat Tools](tools-settings.md) — turning tools on and off per chat
- [Run Tool](run-tool.md) — running a tool yourself
- [Shared Character Vaults](shared-character-vaults.md) — letting characters read each other's vaults
- [System Transparency](character-system-transparency.md) — how much of its own vault a character can reach
