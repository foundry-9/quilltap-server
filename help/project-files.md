---
url: /prospero/:id
---

# Project Files

> **[Open this page in Quilltap](/prospero)**

Project files are the documents, notes and pictures that belong to one project. The characters in the project's chats can list, read, search and (if you allow it) write them. Put your world bible, outlines, research and style guides here, and the characters can use them without you pasting anything into the chat.

Project files are stored in the project's own document store in the Scriptorium (Quilltap's file and document system). The **Files** card on the project page and the Scriptorium show the same store, so a file you see in one place is the same file in the other.

## What Goes Into a Project's Store

Files get into the store in several ways:

- You upload them from the **Files** card.
- You move or copy them from another store.
- Chat attachments sent in a project chat are saved there.
- Story backgrounds and images generated in a project chat are saved there.
- Scenario files go in a `Scenarios/` folder, and wardrobe, inventory and Atlas items have folders of their own. See the pages for those features.
- Characters write files there when they use tools such as `doc_write_file`.

## The Four Files Every Project Has

Each project's store always has four files at its top level. Quilltap creates and maintains them.

| File | What it holds |
|---|---|
| `description.md` | The project's description |
| `instructions.md` | The project instructions that every project chat receives |
| `state.json` | The project state (counters, flags, inventory lists and similar data) |
| `properties.json` | The project's settings, such as the roster and defaults |

You can open and edit `description.md` and `instructions.md` in the Scriptorium like any other document. Whatever you save becomes the project's description and instructions. Changing them in the project's settings rewrites the same files. Leave `state.json` and `properties.json` to the project page and its dialogs unless you know what you are doing. A broken `properties.json` can stop the project from loading.

### Quilltap says an uploaded file already occupies one of these names

This happens when you upload a file with one of these names that Quilltap cannot read as text, such as a text file saved in an encoding other than UTF-8. The upload is kept as it is, but it cannot serve as the project's file, so the matching field looks empty. Saving that field is refused, with a message that names the file. Rename or move the upload in the Scriptorium, then save again.

An upload named `properties.json` is more serious, because the project cannot open without its settings file. The next time Quilltap starts, it renames the upload (to `properties-1.json`, for example) and writes all four files again with default settings and a blank description, instructions and state. Before you restart, copy anything you want to keep out of `description.md`, `instructions.md` and `state.json` in the Scriptorium.

## Adding Files

1. Open the project and open the **Files** card.
2. Go into the folder you want, if any.
3. Click **Upload here** and choose one or more files. The button reads "Uploading…" while it works.

Any file type is accepted. A file you upload goes into the folder you are in. If a file with the same name is already in the folder, the new file replaces it, and everything that used the old file shows the new one. The store holds one file per name in each folder, so rename a file first if you want to keep both.

### Getting Files From Elsewhere

To bring in a file that is already in Quilltap, such as one in Quilltap Uploads (the store behind the Files page):

1. Find the file in its store (open **Library** and choose **Files** or **The Scriptorium**).
2. Open the file's **⋮** menu and choose **Move to…** to move it, or **Copy to…** to keep a copy where it is.
3. Pick the project's store (named `Project Files: ` followed by the project name) and a folder in it.
4. Confirm.

To move a file between two projects, do the same from one project's store to the other's.

## The Files Card

The **Files** card's heading shows how many files the project's store holds. Open the card to see them. The card holds a compact copy of the file browser described below, so its rows look like the rows on the Files page and each has the same **⋮** menu. Click a file name to open it in a viewer.

If the project has no store of its own yet, the heading says "No document store of its own". See the troubleshooting section below.

## The File Browser

The card and the **Project Files** window (click **Browse All Files** at the bottom of the card) show the same browser over the project's store. The window gives it more room.

- Click a folder to go into it. Use the path across the top to go back.
- **Search this store…** finds files by path.
- **List** and **Pictures** switch between rows and large image tiles.
- **New folder** makes a folder where you are. **Upload here** adds files to the current folder.
- **Select** lets you tick several files to move, copy or delete at once.
- Click a file name to open it in a viewer.

Every file and folder has a **⋮** menu. On a file it offers **Open**, **Download**, **Rename**, **Move to…**, **Copy to…**, **Hard link to…**, **Edit description…** (for an image, PDF or Word document) and **Delete**. Where your system can share files, it also offers **Share…** ([Sharing a File or Picture](sharing.md)). See Scriptorium for the full tour.

A change made in the window shows in the card at once.

## Deleting Files

Delete a file from its **⋮** menu, or tick several with **Select** and delete them together. Quilltap asks you to confirm first. If the file is in use somewhere else, for example as a character's portrait or as an attachment on a chat message, Quilltap asks a second time and lists those uses. If you confirm, the file is removed from each of them, and a message that carried it gets a note saying its attachment was deleted.

Deletion is permanent. Quilltap has no trash to recover from. Deleting a folder deletes everything in it. If any file in the folder is in use, Quilltap lists the uses and asks a second time before it deletes anything.

## How Characters Use Project Files

A character in a project chat uses the file tools of the Scriptorium:

- `doc_list_files` lists what is in a folder.
- `doc_read_file` reads a file. Other `doc_*` tools read a single heading or the frontmatter of a Markdown file.
- `doc_grep` searches the text of files for a word or phrase.
- `search` searches by meaning, so "healing magic" can find a page about "restorative spells".
- `doc_write_file`, `doc_str_replace` and related tools create and edit files.

Reading a file puts its text into the character's context (the text the model can see). A very large file uses a lot of that space and costs more tokens (the pieces of text a model is billed by). Split large documents into focused files so a character can read just the part it needs.

Pictures are described by a model when they arrive, and the description is searchable. This uses a model call, which may cost money depending on your provider. See Using Files with AI for the full tool list and examples.

### Who May Use Them

By default every character in a project chat may use the project files. If the project is set to roster only, only the characters on the roster may. See Project Characters.

A document can also carry its own rules in frontmatter (settings written at the top of a Markdown file), such as `character_read: false` to hide it from characters. See The Scriptorium for the list.

## Tips for Organizing

- Use clear names. `magic-system-rules.md` helps a character and you more than `notes.txt`.
- Use folders such as `World/`, `Characters/` and `Plot/`.
- Keep each file on one topic. Short files search better and cost less to read.
- Use Markdown for notes. Characters can read it by heading.
- Delete outdated files, so a character does not quote an old version of your world.
- Text-based PDFs work well. Scanned PDFs may give little or no text.

## Linking More Document Stores

The **The Scriptorium** card on the project page lists other document stores linked to the project, such as a research folder shared by several projects. Click **Link Document Store**, choose a store, and click **Link**. Click the **×** on a store to unlink it. A linked store's files are available to the project's characters in the same way.

## Troubleshooting

### I uploaded a file and cannot see it

- Wait for the upload to finish. The button reads "Uploading…" until it does.
- Check you are in the right project, and in the folder you uploaded into.

### A character says the file does not exist

- The character may be off the roster. See Project Characters.
- The file's frontmatter may say `character_read: false`.
- A new file may not be indexed yet. Searching by meaning only finds files after they have been indexed. `doc_list_files` works at once.
- Ask the character to list the files first so it knows the exact name.

### A character cannot read or write the project's files, or an upload fails

The project's files live in one store: the project's own. Quilltap does not use a different store, or a folder elsewhere, when that store cannot be used. The action fails with a message that names the store.

- **The store is disabled.** Open the Scriptorium, edit the store, and turn **Enabled** back on.
- **The store reads a folder on disk.** Characters can still read and write its files, but chat attachments cannot be saved into it. Put the file in the folder yourself, or use **Convert** on the store's card to make it database-backed. See [The Scriptorium: Document Stores](mount-points.md).
- **The store was deleted.** Restart Quilltap. It gives the project a new store when it starts.

### A new upload replaced an old file

Files in a folder are unique by name. The new file took the old one's place, so chats and messages that used the old file now show the new one. The old contents are not kept. To keep both next time, rename the existing file or upload into a different folder.

### I deleted a file by mistake

There is no recovery inside Quilltap. Restore from a backup if you have one. See System Backup and Restore.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/prospero/:id")`

## Related Pages

- [Projects Overview](projects.md) — The project page
- [Project Chats](project-chats.md) — Conversations in projects
- [Project Characters](project-characters.md) — Who may use the files
- [Project Settings](project-settings.md) — Instructions and defaults
- [The Scriptorium](mount-points.md) — Document stores in general
- [Files Management](files.md) — Quilltap Uploads, your files that belong to no project
- [File Uploads](file-uploads.md) — All the ways to add a file
- [Files with AI](files-with-ai.md) — The tools characters use on files
- [System Backup and Restore](system-backup-restore.md) — Recovering lost data
