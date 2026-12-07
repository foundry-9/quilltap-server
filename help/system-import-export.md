---
url: /settings?section=import-export
---

# Import & Export Data

> **[Open this page in Quilltap](/settings?section=import-export)**

Import and Export move one kind of data at a time (characters, chats, templates, profiles and so on) out of Quilltap into a `.qtap` file, and back in. Use them to share a character with someone, to copy a few things to another Quilltap, or to keep an archive of a finished project. If you want a complete copy of everything, use Backup & Restore instead.

To find them, go to **Settings**, open the **Data & Maintenance** group, and use the **Import / Export** card. It has two buttons: **Export Data** and **Import Data**.

## What you can export

Each export contains exactly one kind of thing. The list in the dialog is:

- **Characters**, with their vaults (a character's own set of documents and images: portrait, photo album, mail, wardrobe, summaries). Memories can ride along (see below).
- **Chats**: histories, messages, annotations and Document Mode panes. Memories can ride along.
- **Roleplay Templates** and **Prompt Templates**: your own. The built-in ones are not exported.
- **Connection Profiles**, **Image Profiles** and **Embedding Profiles**: API keys are never included.
- **Tags**, **Projects** and **Groups**.
- **Document Stores**: your Scriptorium stores, with their contents.
- **Files & Folders**: the general file library, with the files themselves.
- **Provider Models**: the catalogue of models. This is useful only for an instance that cannot reach the provider to fetch it, since Quilltap rebuilds it whenever you refresh models.
- **Plugin Settings**: any setting a plugin marks as a password is left out.
- **Instance Settings**: some of your instance-wide settings, for moving to another instance. See "Which settings an Instance Settings export carries" below for the list.

## How to export

1. Go to **Settings**, open the **Data & Maintenance** group, and find the **Import / Export** card.
2. Click **Export Data**. The **Export Data** dialog opens.
3. Choose the type of data and continue.
4. Choose **Export All**, or **Select Specific** and tick the items you want. A search box helps you find items, and a counter shows how many are selected.
5. For characters and chats, an options step appears. The box **Include associated memories** is unticked by default, so tick it if you want the memories. It shows how many memories will be included. For characters it also shows how many vaults, documents and photographs will be packed and an estimated size.
6. Click **Export**. The dialog shows **Exporting...** and may take several minutes for large exports.
7. Your browser downloads a file named like `quilltap-characters-2026-11-29.qtap` and the dialog closes.

## What does not travel in an export

Some things are left out on purpose. The importing instance rebuilds or already has them.

- **Search data for memories.** A memory's embedding (the numbers that let search find it by meaning) only makes sense with the model that produced it, so embeddings are not exported. They make up most of the weight, so exports stay small. On import, Quilltap queues each memory for re-indexing with your own embedding profile. Semantic search over the new memories works once the Tasks Queue finishes. If no embedding profile is set up, the import tells you, and the memories are indexed as soon as you set one up. The memories are readable the whole time.
- **Plugin secrets.** Password-type settings are removed. The import preview lists which ones to type back in. Imported plugin settings are merged into what the plugin already has here, so a secret you have already entered is left alone. If the plugin was not installed on the exporting instance, Quilltap cannot tell which settings are sensitive, so it withholds all of them.
- **Theme drafts.** The `Themes/` folder of the Quilltap General document store, where the theme editor keeps works in progress, is never exported. Share finished themes as `.qtap-theme` bundles instead. Backups do include drafts.
- **API keys** in any profile.

## What you can import

Import reads `.qtap` files made by Quilltap's Export. Anything the file contains can be brought in: characters, chats, memories, templates, profiles, tags, projects, groups, document stores, files, plugin settings and instance settings.

Older single-object JSON exports from before version 4.3 still import. Very large ones may be too big to read, and if so, re-export them from a current Quilltap first. Characters exported from other tools such as SillyTavern are imported from the character screens. See the Character Import & Export page.

## How to import

1. Go to **Settings**, open the **Data & Maintenance** group, and find the **Import / Export** card.
2. Click **Import Data**. The **Import Data** dialog opens.
3. Choose your `.qtap` file, or drag it onto the box. Quilltap reads it and shows a preview.
4. In the preview, check the export type, the date it was made and the Quilltap version that made it. Under each kind of item you see a list with a checkbox for each entry, and the number selected. Entries that already exist here are marked **Exists**. Everything starts ticked.
5. Untick anything you do not want. An unticked item is left entirely alone: it is not imported, not counted as skipped, and never overwritten. An unticked character also leaves out its memories and vault. An unticked project or group also leaves out its document store.
6. Choose a **Conflict Strategy** (explained below).
7. If the file has memories, **Import associated memories** appears and is ticked for you. Untick it to leave the memories out.
8. Click **Import**. Large imports can take several minutes. Keep the tab open.
9. The **Import Complete** screen lists how many items of each kind were added and skipped, and any **Warnings**.

## Conflict strategy

The conflict strategy decides what happens when an item in the file matches one you already have.

- **Skip existing entities** (the default). Your current item is kept as is, and the imported one is ignored. This is the safe choice for adding new items without risking existing work. A kept chat also keeps its own annotations and Document Mode panes, and importing the same file twice does not add them twice.
- **Overwrite existing entities.** The imported version replaces yours. Use it to update something with a newer copy. The item keeps its identity, so chats, memories, projects and groups that refer to it still find it. A profile keeps the API key it already had. Built-in roleplay templates are never overwritten, and a file's copy of one is passed over.
- **Import as duplicates.** Quilltap creates a copy even if the item exists. Names get " (imported)" added, for example a character "Alice" becomes "Alice (imported)", and a chat gets the same suffix after its title. The copy is complete, and references inside the import are updated to point at the copies.

## Imported profiles and your defaults

An import never changes which connection, image or embedding profile is your default. A profile that was the default where it was exported arrives here as an ordinary profile. If you overwrite one of your profiles with an imported copy, it keeps whether it was your default. To make an imported profile the default, edit it in **Settings** and tick the default box (for a connection profile, **Set as default profile**).

If an earlier version of Quilltap left you with two default profiles of the same kind after an import, the upgrade fixes it. It keeps the profile Quilltap was already using as the default and turns the default off on the others.

## Document stores and settings on import

- **Document stores from folders arrive disabled.** A store that points at a folder on the exporting computer (a filesystem or Obsidian store) is imported switched off. The preview shows the folder path. Check that the folder is one you recognize, then enable the store in the Scriptorium. Overwriting never changes an existing store's folder or type.
- **Instance settings overwrite on purpose.** That is the point of "move my setup". The settings in the file replace the same settings here. See the next section for which settings are in the file.
- **Files are re-filed.** File contents come across in full but receive new storage locations here. Attachments that refer to characters or chats not present on this instance are unhooked, and the warnings say how many.

## Which settings an Instance Settings export carries

An Instance Settings export does not yet carry every setting on the Settings page. It carries these:

- In **Context & Memory**: **Data Retention**, **The Log**, **Extraction Grain**, **Recall Relevance** and **Maintenance**, including the memory extraction limits and the consolidation settings.
- In **Characters & Prompts**: **Taboo** and **Character Generation**.
- In **Connections**: **Parallel Calls in Chats**.
- In **Games & Tools**: **Brahma Console** and **Web Search Provider**.
- In **Appearance**: **Calliope**.
- How many background tasks run at once, set on the **Tasks Queue** card.

It does not carry the other settings, such as your theme, time zone, the Concierge, cheap LLM, composer, story backgrounds, LLM logging and the other chat settings. Set those again by hand on the new instance, or use Backup & Restore, which carries everything. It also never carries the links to this instance's own document stores, its version records, or API keys.

The engine chosen on the **Brahma Console** and **Calliope** cards is saved as a reference to one connection profile. If the new instance does not have that same profile, check those two cards after importing.

## Relationships

Quilltap keeps connections between imported items intact. A character keeps its default connection profile, image profile, roleplay template, default partner and tags. A chat keeps its participants, each participant's profiles and template, its project and its tags. A memory keeps its character, chat, project and tags. Profiles and templates keep their tags.

An export of chats alone carries memories but not the cast. On import, each memory attaches to the character with the same identity already in your Quilltap. A memory whose character cannot be found, or is archived, is set aside, and the import summary says so. A groups export carries the groups but not their members or stores. Members and stores already here are reattached, and missing ones are named in the warnings.

## Exporting a single chat

The chat's **Organize** section in the Salon sidebar has two buttons:

- **Export** downloads the chat as a SillyTavern JSONL file (`.jsonl`), for use in other tools. It is not a `.qtap` file and cannot be brought back with **Import Data**. It also needs a character in the chat.
- **Export Markdown** downloads a readable transcript as a `.md` file.

To make a `.qtap` of one chat, use **Export Data** and choose **Chats** with **Select Specific**.

## The `.qtap` file format

A `.qtap` file is newline-delimited JSON. Each line is one independent record, so the file can be read or searched with ordinary text tools.

- The first line is a header with the format name, version and a manifest.
- Each following line is one record: a character, a memory, a message and so on. Large attachments are split across several lines and joined on import.
- The last line is a footer with record counts. A file missing its footer is reported as truncated and is not imported halfway.
- Records refer to each other by ID, and Quilltap remaps those IDs on import.
- Versions 4.3 and later write this format. A newer file may be refused by an older Quilltap.

## If something goes wrong

**Export failed.**
Check that you selected at least one item and that the disk has room. Exports are written record by record, so even characters with tens of thousands of memories export. The server log shows the specific error.

**Import failed or was refused.**
- Check that it is a valid `.qtap` file and has not been cut short. Messages such as "NDJSON export truncated" or "it ends before its __footer__ record" mean the file is incomplete. Get a fresh copy.
- An error that mentions "doc_mount_blob_chunk received without preceding doc_mount_blob" means an older build wrote or read a large attachment badly. The file is fine. Import it again on a current build.
- A file edited by hand or written by other tools may hold a record in the wrong shape. That record is named in the warnings and skipped, and the rest imports. The same goes for a document, stored file or folder whose path is missing or points outside its document store. If a whole import fails because of one such item, update Quilltap.
- If an import declines to start with a message about identifiers already in use, nothing was written. Nothing needs to be undone.

**The import warns that it could not read something.**
The import asked your database whether an item already existed and got an error. Rather than guess, it skipped the item and named it. This usually points at the database, not the file: an interrupted upgrade, a damaged copy, or another process holding it. Restart Quilltap and try again. If the warnings keep appearing, restore from a backup and import into the restored copy.

**The import is very slow.**
Thousands of messages take time. Keep the tab open, and watch the Tasks Queue for the follow-up jobs.

**Memories did not appear.**
Check that **Import associated memories** was ticked. Memories are queued as separate jobs, so look at the Tasks Queue.

**Imported memories are not found by search.**
This is expected for a short while. Each memory is re-indexed against your embedding profile. Wait for the Tasks Queue to drain. If the import said no embedding profile is configured, set one up in **Settings** under the **Connections** group, then the memories are indexed.

**I ended up with duplicates.**
**Import as duplicates** always makes copies. Use **Skip existing entities** or **Overwrite existing entities** to avoid them, and delete the extras by hand.

**An imported document store does nothing.**
Stores that point at folders arrive disabled. Enable them in the Scriptorium after checking the path.

## Which tool should I use?

- **Moving everything, or protecting against disaster:** use Backup & Restore.
- **Sharing one character or a few chats:** use Export Data.
- **Setting up a second Quilltap with the same configuration:** export Connection Profiles, Image Profiles, Embedding Profiles, Plugin Settings and Instance Settings, import them there, and enter API keys again. Then set the settings that Instance Settings does not carry (see "Which settings an Instance Settings export carries" above).
- **Collaborating:** share exports and import with **Skip existing entities** so you do not overwrite each other's work.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=import-export")`

## Related Pages

- [Backup & Restore](system-backup-restore.md) — complete copies of an instance
- [Deleting Your Data](system-delete-data.md) — export what you want to keep first
- [Importing and Exporting Characters](character-import-export.md) — character-specific formats, including SillyTavern
- [Managing Tasks](system-tasks-queue.md) — watch re-indexing after an import
- [The Scriptorium](scriptorium.md) — enable imported document stores
- [System Tools](system-tools.md) — overview of the maintenance tools
