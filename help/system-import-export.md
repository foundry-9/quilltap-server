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
- **Chats**: histories, messages, annotations, Document Mode panes and each chat's records of what its background tasks used in tokens and cost. Memories can ride along.
- **Roleplay Templates** and **Prompt Templates**: your own. The built-in ones are not exported.
- **Connection Profiles**, **Image Profiles** and **Embedding Profiles**: API keys are never included.
- **Tags**, **Projects** and **Groups**.
- **Document Stores**: your Scriptorium stores, with their contents.
- **Files**: the files Quilltap keeps for you, with the files themselves and their details: uploads and chat attachments, generated pictures, project files and story backgrounds. Each file keeps its caption, its tags, how it was made (for a generated picture, the prompt and model) and which chats and characters it belongs to.
- **Provider Models**: the catalogue of models. This is useful only for an instance that cannot reach the provider to fetch it, since Quilltap rebuilds it whenever you refresh models.
- **Plugin Settings**: any setting a plugin marks as a password is left out.
- **Instance Settings**: your instance-wide settings, for moving your setup to another instance. See "Which settings an Instance Settings export carries" below.

## How to export

1. Go to **Settings**, open the **Data & Maintenance** group, and find the **Import / Export** card.
2. Click **Export Data**. The **Export Data** dialog opens.
3. Choose the type of data and continue.
4. Choose **Export All**, or **Select Specific** and tick the items you want. A search box helps you find items, and a counter shows how many are selected.
5. For characters and chats, an options step appears. The box **Include associated memories** is unticked by default, so tick it if you want the memories. It shows how many memories will be included. For characters it also shows how many vaults, documents and photographs will be packed and an estimated size.
6. Click **Export**. The dialog shows **Exporting...** and may take several minutes for large exports.
7. Your browser downloads a file named like `quilltap-characters-2026-11-29.qtap` and the dialog closes.

If Quilltap cannot read your files or their details while it exports (for example, the document-store database is unavailable), the export stops with an error instead of giving you a file with pieces missing. Try again once the problem is fixed.

## What does not travel in an export

Some things are left out on purpose. The importing instance rebuilds or already has them.

- **Search data for memories.** A memory's embedding (the numbers that let search find it by meaning) only makes sense with the model that produced it, so embeddings are not exported. They make up most of the weight, so exports stay small. On import, Quilltap queues each memory for re-indexing with your own embedding profile. Semantic search over the new memories works once the Tasks Queue finishes. If no embedding profile is set up, the import tells you, and the memories are indexed as soon as you set one up. The memories are readable the whole time.
- **Search data for chats.** The search data of a chat stays behind for the same reason. On import, Quilltap queues each chat it adds or replaces, and characters and the assistants can find the conversation by meaning once the Tasks Queue finishes. This uses your embedding profile, so a paid embedding provider charges for it.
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
8. Click **Import**. Large imports can take several minutes. Keep the tab open. A long chat can appear in your chat list before all of its messages are in, so wait for the import to finish before you write in it.
9. The **Import Complete** screen lists how many items of each kind were added and skipped, and any **Warnings**. Lists and settings you already have open update to match what was imported, and an imported theme or color mode is applied at once, in other browser windows that have Quilltap open too. You do not need to reload the page.

## Conflict strategy

The conflict strategy decides what happens when an item in the file matches one you already have.

- **Skip existing entities** (the default). Your current item is kept as is, and the imported one is ignored. This is the safe choice for adding new items without risking existing work. A kept chat also keeps its own annotations and Document Mode panes, and importing the same file twice does not add them twice. A group you already have keeps its own members and linked document stores. A member or store you took out of the group is not put back, and one that is only in the file is not added. A document store you already have keeps what it holds, and gets only the documents, folders and uploads that it does not have (see **Document stores and settings on import**, below).
- **Overwrite existing entities.** The imported version replaces yours, except for memories (see below). Use it to update something with a newer copy. The item keeps its identity, so chats, memories, projects and groups that refer to it still find it. A profile keeps the API key it already had. Built-in roleplay templates are never overwritten, and a file's copy of one is passed over. A prompt template is matched by its name. If a chat, character or prompt template cannot be replaced, yours stays as it was, and the warnings name it. A chat is replaced together with everything attached to it, such as its annotations, informs, open documents, scene closes, outfit history, avatars and disguises. If any of that cannot be saved, the whole chat stays as it was. A chat whose messages in the file are all damaged is not overwritten. If only some of them are damaged, or have an ID that another message here already uses, the chat is overwritten without those messages. Each one gets its own warning, except that records with nothing in them share one warning that says how many were left out. If you have the chat open in a tab, the tab changes to the imported version.
- **Import as duplicates.** Quilltap creates a copy even if the item exists. Names get " (imported)" added, for example a character "Alice" becomes "Alice (imported)", and a chat gets the same suffix after its title. The copy is complete, and references inside the import are updated to point at the copies. Tags are not copied (see below).

Memories have a rule of their own, if you import them:

- With **Skip existing entities** or **Overwrite existing entities**, Quilltap adds only the memories that the character does not already have. Importing the same file twice does not add them twice. This also holds for a character that is kept as is: new memories from the file are still added to it.
- A memory that is already here is never changed by an import. If you edited it, your version stays, even with **Overwrite existing entities**. It is counted as skipped.
- A memory that you deleted here comes back if it is still in the file.
- With **Import as duplicates**, every memory in the file is added. A copied character gets all of its memories. A file of chats does not include the characters, so the memories go to the characters you already have, a second time if they had them.
- Quilltap recognizes a memory by its ID. Memories imported by a version before 5.1 got new IDs, so Quilltap recognizes those by their text, summary, source message and event date. If you edited one of them, or if it came with a chat, it can arrive once more beside the one you have.
- If Quilltap cannot read which memories are already here, it imports none of them, and a warning says so.
- Memories for an archived character are not imported, and a warning names the character. Click **Rehydrate** on the character's page, then import the file again. With **Import as duplicates**, a character that is in the file is copied with all of its memories.

Tags have a rule of their own too:

- A tag in the file is the same as one of yours if it has the same ID or, if not, the same name. Capital letters, spaces around the name and different ways of storing an accented letter make no difference.
- If you have the tag, your tag is used, whatever conflict strategy you choose. It keeps its name, no second tag is made, and it is counted as skipped. Only **Overwrite existing entities** changes it: in a file of tags, your tag takes the style and the quick-hide setting that the file has for it.
- If you do not have the tag, it is added. This is also how a file of tags brings back a tag that you deleted.
- A file of characters, chats or roleplay templates has the names of their tags. When the import adds or overwrites one of these items, the item gets its tags by the same rule, and a tag you do not have is added with no style. An item that **Skip existing entities** keeps does not change, and no tag is added for it.
- A file made before 5.1 can lack the names of some tags. If it does not have a name for every tag of an item, that item's tags are not matched by name, and none are added for it.
- If two tags of an item turn out to be the same tag here, the item gets it once.
- If Quilltap cannot read which tags you have, it adds no tags, and a warning says so. New items then arrive without their tags. A character, chat, profile or template that is overwritten keeps the tags it had; a file or picture that is overwritten can lose some of its tags. Import the file again with **Overwrite existing entities** once the problem is fixed.

## Imported profiles and your defaults

An import never changes which connection, image or embedding profile is your default. A profile that was the default where it was exported arrives here as an ordinary profile. If you overwrite one of your profiles with an imported copy, it keeps whether it was your default. To make an imported profile the default, edit it in **Settings** and tick the default box (**Set as default connection profile**, **Set as default image profile** or **Set as default embedding profile**).

Profile names are unique within each kind (connection, image and embedding), ignoring capital letters and extra spaces. If an imported profile has a name already used by a profile of the same kind here, Quilltap adds a number, for example "Flux (2)". With **Duplicate**, the copy is named with "(imported)" at the end, and gets a number too if that name is taken.

If an earlier version of Quilltap left you with two default profiles of the same kind after an import, the upgrade fixes it. It keeps the profile Quilltap was already using as the default and turns the default off on the others.

## Document stores and settings on import

- **Document stores from folders arrive frozen, and are not read yet.** A store that points at a folder on the exporting computer (a filesystem or Obsidian store) is imported frozen. The preview shows the folder path. Check that the folder is one you recognize, then unfreeze the store in the Scriptorium. A scan starts then, and when it has finished, the files can be read. Until then, neither you nor a character can read the folder's files through Quilltap. Overwriting never changes an existing store's folder or type.
- **Other new document stores keep their Frozen setting.** A store that was frozen where it was exported arrives frozen. The **Warnings** on the **Import Complete** screen name it. It can be read and searched, but until you unfreeze it in the Scriptorium, nothing can be saved in it, and a character whose vault it is cannot be edited.
- **A frozen store is not overwritten.** If a store here is frozen, **Overwrite existing entities** leaves it as it is, and a warning names it. Unfreeze it in the Scriptorium and import the file again.
- **An import does not freeze a store that is already here.** If the file's copy was frozen, the store's contents are replaced, the store stays unfrozen, and a warning says so.
- **Quilltap's own stores do not become frozen.** Quilltap General, Quilltap Uploads and Lantern Backgrounds cannot be frozen. If you import your own export back, and it says that one of them is frozen, the store stays unfrozen, and a warning says so. In a file from another installation, that installation's Quilltap General is an ordinary store. It arrives beside yours under a free name, such as "Quilltap General (2)", and it arrives frozen if it was frozen there.
- **Skipping a document store adds only what it does not have.** With **Skip existing entities**, the documents, folders and uploads in a store you already have stay as they are, with their captions and dates, and so do the store's settings. A document, folder or upload is added when the file has it and your store has nothing at its path. That includes one you deleted, renamed or moved since the export. Capital and small letters from A to Z count as the same in a path. A document that was a hard link of one you still have is added as a separate file, and a warning says so. Where one has a file and the other has a folder at the same path, the one from the import takes another name, as described under **A file and a folder never share a path**. If the store is frozen, is being converted or belongs to an archived character, nothing is added, and a warning names it if the file holds anything for it. If Quilltap cannot read what the store holds, nothing is added either. If your store keeps its documents in a folder on your disk, the file's documents and folders are not added, and a warning says how many documents were left out. An upload is still added to such a store if its place is free. The vault in a characters export is different: if the character is kept as is, nothing from the file is added to its vault. A character that the import creates, because you deleted it since the export, gets its own document store back from the file. The store that the deleted character left behind stays as it is, under its own name.
- **Overwriting a document store replaces its documents only when both copies are kept in the database.** An export of a store that points at a folder has the store's settings but not its documents, and an import never writes to a folder on your disk. So if either copy is a folder store, **Overwrite existing entities** updates the store's settings, such as its name and file patterns, leaves its documents as they are, and adds a warning. Uploads that Quilltap keeps in its database are in the file, and they replace the upload of the same name, with its caption. Only the upload in this store is replaced: if it was a hard link and the contents differ, the other copies keep what they have, and it is no longer linked to them. An upload is left out, and named in the warnings, if a document or a file on disk is already in its place. If the store's folder cannot be reached, for example because it is on another computer or an unplugged drive, Quilltap goes by its own list of the files in the store. To get the documents from a database store's export beside your folder store, import the file again with **Import as duplicates**. A store that is being converted at that moment is not changed at all, and the warning asks you to import again later.
- **Plugin settings never switch a plugin on.** Imported plugin settings are merged into what the plugin already has here. If the file has a plugin switched off, the import switches it off here too, but it never switches a plugin on.
- **A tool plugin whose settings change is switched off.** A tool plugin gives models a tool they can call, such as the curl tool or the MCP connector. When an import changes the settings of a tool plugin, or of a plugin that is not installed here, Quilltap switches that plugin off. The **Warnings** on the **Import Complete** screen name it: its settings were imported and it is switched off. Open **Settings**, then the **Plugins** card, check the plugin's **Settings**, and switch it on when you are happy with them. If the import leaves a tool plugin's settings exactly as they were, the plugin is not switched off. See [Plugins](plugins.md).
- **Instance settings overwrite on purpose.** That is the point of "move my setup". The settings in the file replace the same settings here, whatever conflict strategy you choose. See the next two sections for which settings are in the file and how their profile choices are matched.
- **An autonomous room arrives stopped.** This is so with every conflict strategy, also when the file's copy replaces a room you have. It keeps its schedule and its limits, but it does not run until you start it. The **Warnings** on the **Import Complete** screen name it. See [Autonomous Rooms](autonomous-rooms.md).
- **Files are re-filed.** File contents come across in full but receive new storage locations here. A file from a project goes into that project's document store, in the same folder, when the project is imported too or is already here. If the project is not here, the file goes into the Quilltap Uploads store, in its `imported` folder, and the warnings say so. Every other file goes into the Quilltap Uploads store, in its `imported` folder; a file that was in a folder keeps that folder inside `imported` (for example, `imported/Letters/`). A file keeps the name it had, including a name you changed. Each file keeps its caption and how it was made, and its tags if they have the same ID here. Links from a file to characters or chats not present on this instance are removed, and the warnings say how many. When a file in an export made by Quilltap 4.18 or later is already here (you are importing your own export back), **Overwrite existing entities** keeps the file's contents and takes its details and caption from the import.
- **A file whose contents are already stored where it would go is not stored again.** This covers a file that came from another instance, or arrived earlier through a different export, such as a Document Stores export imported before a Files export. Only the store the file would land in is checked: the project's own document store for a project's file, the Quilltap Uploads store for any other file. A copy somewhere else, such as another project's store or a character's vault, does not count, and the file is stored in its own place. When a copy is found, the import uses it, adds the file's links to characters and chats, and gives it the file's caption, tags and how it was made if it had none (or replaces them, with **Overwrite existing entities**). The warnings say how many files this happened to. **Duplicate** always stores a new copy.
- **A file and a folder never share a path.** If the export has a file and a folder with the same path in a database-backed store, or the store already has a file where a folder from the export would go, the second one is stored under the next free name, such as `Lore (2)`. A warning gives both names.
- **Item pictures follow their files.** A wardrobe, inventory, Atlas or disguise item in an imported character or document store shows the same picture it had in the export, even when the picture's file was given a new identity here.
- **Exports made before Quilltap 4.18 still import.** Older **Files** exports, and older character exports with wardrobe pictures, are read the same way, and their files come in with all their details.
- **Older exports are corrected as they come in.** An export made before Quilltap 4.16 usually has **Announce the speaker in multi-character scenes ([Name] prefill)** ticked on its connection profiles, because it was on by default then. The import clears it, and you can tick it again. In exports made before 4.20, memories with a wrong date get the right one, if the file or your instance contains the message the memory came from, or if the memory was only a few hours off because of the time zone.
- **Pictures in older exports are re-pointed.** An export made before Quilltap 4.17 refers to pictures and attachments by an older kind of file id. When a file the export carries is imported, every portrait, chat attachment, story background and wardrobe picture in the same import that used it is updated to the imported copy. A character portrait that names a file the export does not carry, and that does not exist on this instance, is cleared, and the warnings name it.

## Which settings an Instance Settings export carries

An Instance Settings export carries every instance-wide setting you can change on the Settings page, as long as it has been saved at least once on this instance. That includes:

- In **Connections**: **Cheap LLM Settings** and **Parallel Calls in Chats**.
- In **Composer & Display**: **Composition Mode**, **Composer**, **Slash Commands**, **Document References**, the **Text Replacement** on/off switch, **Smart Typography**, **Auto-Scroll**, **Token Display**, **Time Zone** and **Thinking / Reasoning**.
- In **Context & Memory**: **Context Compression**, **Memory Cascade**, **Data Retention**, **The Log**, **Extraction Grain**, **Recall Relevance** and **Maintenance**, including the memory extraction limits and the consolidation settings.
- In **Characters & Prompts**: the default template picked on the **Roleplay Templates** card, **Aurora's Core Whisper**, **Taboo** and **Character Generation**.
- In **Images**: **Story Backgrounds**, **Wardrobe Images** and **Image Description**.
- In **Games & Tools**: **Automation**, **Custom Tools**, **Agent Mode**, **Answer Confirmation**, **Brahma Console**, **Web Search Provider** and **Autonomous Rooms**.
- In **Moderation**: every Concierge setting (the Concierge is the feature that can retry a refused reply on a different model).
- In **Appearance**: your theme choice, **Dynamic Backgrounds**, **Avatar Settings**, **Calliope**, and the colors and emoji of your tags.
- In **Security**: **Auto-Lock**.
- In **Data & Maintenance**: **LLM Logging**, and how many background tasks run at once, set on the **Tasks Queue** card.

It does not carry things that are stored as their own items rather than as settings: profiles, API keys, providers, plugins, roleplay and prompt templates, tags themselves, text replacement rules, and the aesthetics and general state kept in the Quilltap General document store. Export those with their own export types. It also never carries the links to this instance's own document stores, its version and timing records, or the one-time upgrade markers Quilltap uses to remember work it has already done.

## How profile and template choices are matched on import

Some settings point at another item: the Concierge's uncensored profiles, the cheap LLM profile, the story background and wardrobe image profiles, the image description profile, the Brahma Console and Calliope engines, the default roleplay template, the colors of your tags, and per-character memory limits. Each profile or template has a different internal ID on every Quilltap, so the export also records the name of each item a setting points at.

When you import the file, Quilltap looks for an item of the same kind with the same name on this instance. Names match regardless of capital letters and extra spaces at the ends.

- If it finds one, the setting points at that item.
- If it does not, that one choice is left at its default (usually "none" or automatic), and the **Warnings** on the **Import Complete** screen name the setting and the missing item. The rest of the setting still imports.
- The built-in roleplay templates are the same on every instance, so a default built-in template always carries over.
- Tag colors carry over for tags with the same name here. Colors for tags that are missing are left out.
- A per-character memory limit carries over only if that exact character is on this instance. A character imported from a file usually gets a new identity, so set its limit again after importing.
- The import preview marks each setting that will lose a choice this way, before anything is written.

A file made by a Quilltap older than 4.17 has no names in it. For those files, a choice is kept if the same item already exists here with the same internal ID (for example, on a copy restored from a backup) and is left at its default otherwise.

A setting whose value this version of Quilltap does not accept is skipped and named in the warnings. An older file may also hold the one-time upgrade markers and other internal records. Those are skipped, are not listed in the preview, and are counted as skipped.

### The order for setting up a second instance

1. Export **Connection Profiles**, **Image Profiles**, **Roleplay Templates** and **Tags**, and import them on the new instance first.
2. Enter your API keys again on the new instance.
3. Export **Instance Settings** and import it last, so every profile, template and tag it points at is already there.

If you imported the settings first, import the same Instance Settings file again after the profiles. It is safe to import it more than once.

### Opening an Instance Settings file in an older Quilltap

A Quilltap older than 4.17 imports the settings it knows, but it does not match profiles by name, and it does not use the settings that came from the old chat settings, such as your theme, time zone and Concierge choices, until that instance is upgraded. Upgrade the receiving instance before importing.

## Relationships

Quilltap keeps connections between imported items intact. A character keeps its default connection profile, image profile, roleplay template, default partner and tags. A chat keeps its participants, each participant's profiles and template, its project, its tags and its dates. An old chat therefore appears in your chat list by the date of its last message, not at the top. A memory keeps its character, chat, project and dates. Tags are matched by name, as described under Conflict strategy. The file does not have the names of the tags on profiles, prompt templates, memories and files. On another Quilltap, a memory, or a file in a character's vault, keeps a tag only if a character or chat that the import adds or overwrites has the same tag. Profiles, prompt templates and other files arrive there without their tags.

An export of chats alone carries memories but not the cast. On import, each memory attaches to the character with the same identity already in your Quilltap. A memory whose character cannot be found, or is archived, is set aside, and the import summary says so. A characters export carries memories but not the chats or projects they came from. On import, each memory is linked to its chat and project again if they are already in your Quilltap. If they are not, the memory arrives without that link. A groups export carries the groups but not their members or stores. When the import adds or overwrites a group, it attaches the members and stores that the file lists that are already here, and names the missing ones in the warnings. With **Skip existing entities**, a group you already have is not changed.

## Exporting a single chat

The chat's **Organize** section in the Salon sidebar has two buttons:

- **Export** downloads the chat as a SillyTavern JSONL file (`.jsonl`), for use in other tools. It is not a `.qtap` file and cannot be brought back with **Import Data**. It also needs a character in the chat.
- **Export Markdown** downloads a readable transcript as a `.md` file.

To make a `.qtap` of one chat, use **Export Data** and choose **Chats** with **Select Specific**.

## The `.qtap` file format

A `.qtap` file is newline-delimited JSON. Each line is one independent record, so the file can be read or searched with ordinary text tools.

- The first line is a header with the format name, version and a manifest.
- Each following line is one record: a character, a memory, a message and so on. Large attachments are split across several lines and joined on import.
- The last line is a footer with record counts, and with a count of anything that was too damaged to export. A file missing its footer is reported as truncated and is not imported halfway.
- Records refer to each other by ID, and Quilltap remaps those IDs on import.
- Versions 4.3 and later write this format. A newer file may be refused by an older Quilltap.

## If something goes wrong

**Export failed.**
Check that you selected at least one item and that the disk has room. Exports are written record by record, so even characters with tens of thousands of memories export. The server log shows the specific error.

An export also fails when Quilltap cannot read something that belongs in it, so that you never get a file with a part missing. No file is saved. Try again. If it keeps failing, restart Quilltap, and if that does not help, restore from a backup.

**An import warns that something was "too damaged to export".**
The missing records were already damaged in the Quilltap that made the file. For example, `"Harbour Lights": 1 message was too damaged to export, and is not in this file.` means that one message of that chat could not be used, and the rest of the chat was exported. The export itself does not show this, so look at the warnings when you import. If you have the original Quilltap, a backup of it from before the damage may still hold the records.

- With **Export All**, a whole item that is damaged, or a character, project or group whose document store cannot be read, is left out and counted in the same way.
- An item that you chose yourself with **Select Specific** is never left out like this. If it cannot be read, the export fails.

**Import failed or was refused.**
- Check that it is a valid `.qtap` file and has not been cut short. Messages such as "NDJSON export truncated" or "it ends before its __footer__ record" mean the file is incomplete. Get a fresh copy.
- "Invalid export file format. Expected quilltap-export v1.0 format." means the file is not a Quilltap export, or was made in a format this version cannot read. Nothing was imported. Check that you chose the right file, or update Quilltap.
- An error that mentions "doc_mount_blob_chunk received without preceding doc_mount_blob" means an older build wrote or read a large attachment badly. The file is fine. Import it again on a current build.
- A file edited by hand or written by other tools may hold a record in the wrong shape. That record is named in the warnings and skipped, and the rest imports. The same goes for a document, stored file or folder whose path is missing or points outside its document store. If a whole import fails because of one such item, update Quilltap.
- If an import declines to start with a message about identifiers already in use, nothing was written. Nothing needs to be undone.
- If saving the messages of a new chat fails partway, the chat keeps the ones that were saved. One warning names the chat and says how many are in. Delete that chat, then import the file again.
- A message that is damaged in the file is left out, and the rest of its chat is imported. It gets its own warning, which names the chat but does not say how many messages are in. Records with nothing in them share one warning, which says how many were left out. Importing the same file again does not bring these messages back. If you still have the original chat, export it again.
- A chat that you delete while the import is still putting its messages in is not imported. A warning names it. Import the file again if you want the chat after all.
- If an import stops partway, what it had already brought in stays. The warnings name the chats it had not replaced yet, which are unchanged, and any new chat that arrived without some of its attached records, such as open documents or outfit history. Fix the reported problem, delete any new chat the warnings name as incomplete (a second import makes another copy of it; a copy's title ends in "(imported)", so your original keeps its plain title), and import the file again.

**The import warns that it could not read something.**
The import asked your database whether an item already existed and got an error. Rather than guess, it skipped the item and named it. This usually points at the database, not the file: an interrupted upgrade, a damaged copy, or another process holding it. Restart Quilltap and try again. If the warnings keep appearing, restore from a backup and import into the restored copy.

**The import warns that a caption could not be saved.**
The file named in the warning is here, and everything in the import that uses it still points at it. Only its caption is missing or unchanged. Type the caption again on the file, or import the same export once more with **Overwrite existing entities**.

**The import is very slow.**
Thousands of messages take time. Keep the tab open, and watch the Tasks Queue for the follow-up jobs.

**Memories did not appear.**
Check that **Import associated memories** was ticked. Memories are queued as separate jobs, so look at the Tasks Queue.

**Imported memories are not found by search.**
This is expected for a short while. Each memory is re-indexed against your embedding profile. Wait for the Tasks Queue to drain. If the import said no embedding profile is configured, set one up in **Settings** under the **Connections** group, then the memories are indexed.

**I ended up with duplicates.**
**Import as duplicates** always makes copies. Use **Skip existing entities** or **Overwrite existing entities** to avoid them, and delete the extras by hand.

**A tool plugin is switched off after an import.**
The import changed the plugin's settings, so Quilltap switched it off until you check them. The warning on the **Import Complete** screen names the plugin. Open the **Plugins** card in **Settings**, review the plugin's **Settings**, and switch it on.

**An imported document store does nothing.**
Stores that point at folders arrive frozen and are not read. Unfreeze them in the Scriptorium after checking the path, and wait for the scan to finish.

## Which tool should I use?

- **Moving everything, or protecting against disaster:** use Backup & Restore.
- **Sharing one character or a few chats:** use Export Data.
- **Setting up a second Quilltap with the same configuration:** export Connection Profiles, Image Profiles, Embedding Profiles, Roleplay Templates, Tags and Plugin Settings, import them there, enter API keys again, and import Instance Settings last (see "The order for setting up a second instance" above).
- **Collaborating:** share exports and import with **Skip existing entities** so you do not overwrite each other's work.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=import-export")`

## Related Pages

- [Backup & Restore](system-backup-restore.md) — complete copies of an instance
- [Deleting Your Data](system-delete-data.md) — export what you want to keep first
- [Importing and Exporting Characters](character-import-export.md) — character-specific formats, including SillyTavern
- [Managing Tasks](system-tasks-queue.md) — watch re-indexing after an import
- [The Scriptorium](mount-points.md) — unfreeze imported document stores
- [System Tools](system-tools.md) — overview of the maintenance tools
