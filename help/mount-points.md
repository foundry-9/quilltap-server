---
url: /scriptorium
---

# The Scriptorium: Document Stores

> **[Open this page in Quilltap](/scriptorium)**

A document store is a collection of files that Quilltap indexes so your characters can find and read them. You can point Quilltap at a folder on your computer (for example, a folder of notes or an Obsidian vault), or you can keep the files inside Quilltap itself. Quilltap splits each text document into pieces, creates an embedding for each piece, and makes the pieces searchable next to your characters' memories and past conversations. An embedding is a list of numbers that captures what a passage means, so a search can match ideas and not only exact words.

The Scriptorium is the screen that manages all of your stores. To open it, open **Library** and choose **The Scriptorium**. Quilltap also creates some stores for itself: one for each character (the character's vault), one for each project's files, and a general store called Quilltap General.

## Before you start

Indexing needs an embedding profile, which tells Quilltap which model to use to make embeddings. If you have not set one up, files still appear in a store but are not searchable by meaning. See [Embedding Profiles](embedding-profiles.md).

Creating embeddings may use a paid provider, depending on the profile you chose. A large folder means many embedding calls the first time it is indexed. A local embedding model costs nothing per call.

## The three kinds of store

When you add a store, you choose a **Type**:

- **Filesystem**: a folder on your computer. Quilltap reads the files where they are and watches the folder for changes.
- **Obsidian Vault**: a filesystem store meant for an Obsidian vault. The form's default exclude patterns skip `.obsidian`, `.git`, `.trash` and `node_modules`, so Obsidian's own settings folder is not indexed. The same defaults are filled in for a plain filesystem store.
- **Database-backed**: the files live inside Quilltap's own encrypted mount-index database, with no folder on disk. They are included in Quilltap backups and travel with your data directory. Choose this when you want the store to be self-contained.

You can convert most stores from one kind to the other later. See "Converting between filesystem and database storage" below.

## Add a store

1. Open **Library** and choose **The Scriptorium**.
2. Click **Add Document Store**.
3. Enter a **Name**. Names are unique across all stores, and capital letters do not count (see "Store names" below).
4. Choose **Contents**: **Documents** (notes, references, research) or **Character** (character sheets and related material). The default is **Documents**.
5. Choose the **Type**.
6. For a filesystem or Obsidian store, choose the **Path**: the absolute path of the folder. The folder picker helps you find it.
7. For a filesystem or Obsidian store, optionally change **Include Patterns** and **Exclude Patterns**. These are comma-separated patterns, and capital letters do not matter (`*.md` also matches `Notes.MD`). The defaults are `*.md, *.txt, *.pdf, *.docx` to include and `.git, node_modules, .obsidian, .trash` to exclude. JSON files (`.json`, `.jsonl`, `.ndjson`) are indexed only if you add a pattern for them, such as `*.json`. The patterns apply to every file in the folder, including files a character writes there with a document tool.
8. Click **Add Store**.

Quilltap scans the folder and starts indexing. A database-backed store starts empty. Add files with **Upload here** (see "Browsing a store").

### The Character option

A database-backed store marked **Character** is filled with the standard layout of a character's vault: the usual character files (such as `identity.md`, `personality.md` and `properties.json`) and folders (such as `Prompts`, `Scenarios` and `Wardrobe`). Existing files are never overwritten, so changing a populated store to **Character** only fills in what is missing. A filesystem or Obsidian store marked **Character** is left alone, because Quilltap assumes you pointed it at a vault you already have.

Quilltap creates a vault for every character automatically, named `<Character Name> Character Vault`. You do not need to create these yourself. See [Characters](characters.md).

## The store cards

Each store appears as a card showing its name, its path (or "Database-backed — no path"), badges, the file count, the total size and when it was last scanned. For a database-backed store, the file count and size update a couple of seconds after files are added, changed or deleted, including the files Quilltap writes into a new character's vault. For a filesystem store, a file you delete in Quilltap leaves the file list and the count at once, even when the folder is not being watched.

Badges:

- **Documents** or **Character**: the Contents setting.
- **Filesystem**, **Obsidian** or **Database**: the type.
- **Embedded**: every chunk has an embedding. A figure such as **60% embedded** means embedding is still in progress.
- **Scanning**, **Converting** or **Deconverting**: Quilltap is working on the store.
- **Error** or **Conversion error**: hover over the badge to read the message.
- **Frozen**: the store can be read and searched, but nothing in it changes. See "Freeze a store" below.

The buttons on a card are **Scan**, **Convert** (or **Deconvert**, on a database-backed store that can be moved out to a folder), an edit (pencil) button and a delete (trash can) button. Click the card itself to open the store and browse its files. The buttons are greyed out while a scan or conversion is running.

## Edit a store

Click the pencil on a card, or click **Edit** on a store's own page. The dialog changes only the fields you change, so renaming a frozen store leaves it frozen.

- **Frozen**: tick this to keep the store exactly as it is. You, your characters and search can still read it, but nothing is written to it. See "Freeze a store" below.
- **Include Patterns** and **Exclude Patterns**: empty a field to clear its patterns.
- **Name**, **Contents** and **Path** work as when you add a store. A character's own vault keeps its name, its **Character** classification and its database storage. To rename the vault, rename the character.
- **Type**: a store that reads a folder can be switched between **Filesystem** and **Obsidian** here. A database-backed store shows a note in place of the choices.

### Freeze a store

Freezing a store keeps its contents exactly as they are until you unfreeze it. To freeze one, click the pencil on its card, tick **Frozen** and save. To unfreeze it, untick **Frozen**.

**A frozen store is still read.** You can open and download its files, attach them to a chat and export the store. The menus in the app do not offer **Copy to…** for a frozen store; to copy a file out, use `quilltap stores copy` (see [Document Stores from the Command Line](cli-docs.md)). Characters who can reach the store can read its documents. Search finds everything that was searchable when you froze it. Its pictures, scenarios, wardrobe items, custom tools and saved state are still used.

**Freezing does not hide anything.** Before version 5.1, this setting was named **Enabled**, and turning it off also hid most of the store's contents from search and from characters. If you turned a store off so that characters would not read it, they can read it now. To keep a character away from a document, add `character_read: false` to the top of the file (see "Per-document rules for characters" below), or unlink the store from the project or group.

**A frozen store is not indexed.** It is not scanned, and no new search data is made for it. In a store that reads a folder, a document that you edit with another program opens with its new text, but search goes by the old text. Search can also return a file that was deleted, renamed or replaced on disk while the store was frozen, with its old text, until you unfreeze the store and it is scanned. A Markdown file that now says `embed: false` or `character_read: false` is the exception: search by meaning leaves it out at once. If you choose another embedding profile while a store is frozen, search by meaning may not find its files until it is unfrozen and embedded again. When you unfreeze a store, Quilltap indexes any uploaded files and kept pictures that are not searchable yet, in the background. It also scans a store that reads a folder, so files that changed there in the meantime are found.

**Three stores cannot be frozen**: **Quilltap General**, **Quilltap Uploads** and **Lantern Backgrounds**. Quilltap keeps its own records in them. If one of them was turned off in an earlier version, or was frozen in a backup you restore, it stays as it was, and its card and its page in the Scriptorium say so. You can unfreeze it, and after that it cannot be frozen again.

### What stops while a store is frozen

While a store is frozen, no file, text or caption in it changes. If you delete a tag or a project, the store's files keep its mark until you unfreeze the store. The message after the delete names up to three such stores and counts the rest. Quilltap does not show the mark, and takes it off when you unfreeze the store. The message also names a store that was being converted, or whose files could not be changed; Quilltap takes the mark off there the next time it starts. If the tag or project has come back by then, for example with an import, the mark stays. An action that would change the store is refused with a message that names the store and says it is frozen, and nothing is saved. If you freeze a store while something is being saved, moved or copied, part of it may already be done; the message usually says which part. Changes that characters make in an autonomous room are saved at the end of each turn. If the store is frozen by then, they are not saved, and a note in the chat says what was not done: a letter was not delivered, a garment or an object was not made, an object that was given away is still with the character who gave it. A garment or an object that was never saved is also taken off the character who was wearing or carrying it. The characters read the note too, so they do not go on as if it had happened. If only one character knew of the change, the note is a whisper to that character, which you can see as well. A note names only what the character had made, changed or given away. If the change was to a document with `character_read: false`, a note to you alone names the file, and the character is told only that its change was not saved.

Several features keep what they need in a store. While that store is frozen, they cannot save:

| Frozen store | What you cannot do until you unfreeze it |
|---|---|
| A character's vault | Edit the character's description, personality, prompts, scenarios or fact sheet. Change its wardrobe or Inventory. Save a portrait or a picture to its album. Send it a letter. Archive it or wake it. |
| A project's store | Change the project's instructions, settings or saved state. Add or change its files, scenarios, wardrobe or Inventory. |
| A group's store | The same for the group. |
| **Quilltap General** (only if an earlier version turned it off) | Change the scenarios, wardrobe, Inventory, Atlas entries, image styles and saved state that every chat shares. Attach a file in the Brahma console. |
| **Quilltap Uploads** (the same) | Attach a file to a chat that is not in a project. Save a picture to My Photos. |
| **Lantern Backgrounds** (the same) | Generate a picture. |
| Any store | Change a file, caption or tag in it. **Scan** or **Re-chunk** it. Sync a folder into it (copying it out to a folder and a dry run still work). Save a file in another store that has a hard link in this one. |

A character that tries one of these with a tool is told that it cannot be done right now. It is not told the store's name. When a custom tool has a side effect that would change a frozen store, the roll still counts, but the effect does not happen. Pascal's message says so, and so does the result that the character reads.

A letter that is already in a character's vault when you freeze it is not lost. If the character has not been told about it yet, they are told at their next turn after you unfreeze the vault.

Work that Quilltap does by itself is skipped:

- Story backgrounds, automatic portraits and pictures of wardrobe items are not drawn, so no image provider is charged for them. The Lantern tells you in the chat, at most once a day for each picture, and the characters do not see that note. A skipped picture is not drawn later. Ask for it again, or wait for the next one, once the store is unfrozen.
- A chat summary is not copied into a frozen vault. The next summary of that chat is copied once the vault is unfrozen.
- When you delete a chat, or change a message its summary covers, the copy of the summary in a frozen vault stays there for now. Quilltap removes it when you unfreeze the vault.
- A character's Commonplace Book files are not updated. Quilltap writes them the next time it starts after you unfreeze the vault.
- A new picture description is not saved with a copy of the picture in a frozen store. If every copy is in such a store, the picture is not described, and no model is charged for it.

An import adds nothing to a frozen store and does not overwrite it. A warning names the store. To replace its contents, unfreeze it and import the file again. An import never freezes a store that is already here: if the store was frozen where the file was exported, its contents are replaced, it stays unfrozen here, and a warning says so. A store that is new here arrives frozen if it was frozen where it was exported. Restoring a backup brings back every store as it was in the backup, frozen ones included. That is also true of the three stores listed above; a warning names each one that comes back frozen. A frozen store that reads a folder is not read until you unfreeze it (see below).

**A frozen store that reads a folder is not read until Quilltap has scanned the folder once.** This applies to a folder store that came from an import, to one that was frozen in a backup you restored, and to one that you froze before its first scan had finished. An import or a backup says which folder the store points at, and on this computer that path may be a different folder, so Quilltap waits for you to check it. The store's card says so. Unfreeze the store, and a scan starts at once; when it has finished, the store can be read, and it stays readable if you freeze it again. You can still open and export the uploads that Quilltap keeps in its own database for such a store. Characters cannot see them, and you cannot send them to a chat, until the scan has finished. If you freeze a store while its first scan is still running, the scan finishes, but the store waits until you unfreeze it.

A file on disk can have more than one name (a hard link), and the names can be in two stores. If one of them may be in a store that is waiting for its first scan, Quilltap refuses to save over the file, and the message names that store. Unfreeze it, wait for the scan, and save again. Until then, a text file that asks to be closed to characters and has a second name that Quilltap cannot find in your other stores counts as closed.

While a store is being converted, you can rename it, but you cannot change its path, type, patterns or **Frozen** setting. Quilltap refuses such a change and says that a conversion is in progress. Make the change once the **Converting** or **Deconverting** badge clears.

Renaming a store is safe. See "Renaming a store" below for what keeps working.

This dialog cannot move a store between a folder and the database, because that means moving the files as well. Use **Convert** or **Deconvert** on the store's card, if the card has the button. See "Converting between filesystem and database storage" below.

## Delete a store

Click the trash can on a card, then click **Delete document store** in the confirmation. Quilltap removes the store's index, chunks and embeddings. For a filesystem or Obsidian store, the files on your disk are never touched.

For a database-backed store, the files are held in the database and are not on your disk, so deleting the store deletes your only copy. The confirmation says so. Convert or export the store first if you want to keep the files.

Quilltap refuses to delete a store in two cases, and tells you why:

- **The store is being converted or scanned.** The trash can is greyed out, and pointing at it tells you why. Wait for that to finish, then delete the store. A scan cannot be stopped, and a large folder can take a while. This includes a scan or conversion that starts while the delete is getting ready.
- **The store is a character's vault.** The character reads their details from it. To get rid of both, delete the character first. The vault then stays here as an ordinary document store, usually renamed to the form "Name Version … Store", and you can delete it like any other. See [Character Management](character-management.md).

You can delete **Quilltap General**, **Quilltap Uploads** and **Lantern Backgrounds** like any other database-backed store, and everything in them is deleted. Quilltap needs these three, so it makes the store again at once, empty and under its original name. If it cannot, a message says so, and it tries again the next time it starts. Until then, new shared items, uploads or backgrounds that belong in that store may not be saved.

## Supported file types

Filesystem and Obsidian stores index four kinds of file:

- Markdown (`.md`): the markup is removed and the text is indexed.
- Plain text (`.txt`).
- PDF (`.pdf`): Quilltap extracts the text. Images and layout are not used.
- Word documents (`.docx`): Quilltap extracts the text.

Database-backed stores accept more:

- Text files are kept as editable text: Markdown, plain text, JSON and JSONL, and also YAML, XML, HTML, CSS, CSV, TOML, code files and the other text kinds a character's document tools accept.
- Diagram files (`.mmd`, `.mermaid`, `.dot`, `.gv` and `.svg`) are kept as editable text too. They are not indexed for search or embedded, but `doc_grep` searches them. An `.svg` larger than 1 MB, or one that is not text, is kept as a picture. See [Diagrams](diagrams.md).
- PDF and Word files are kept as the original file plus an extracted text copy, which is what gets indexed and searched.
- A file you uploaded before Quilltap extracted text from uploads gets its text the next time Quilltap starts. This works for every kind of store.
- Images (PNG, JPEG, GIF, TIFF, HEIC, HEIF and AVIF) are converted to WebP when uploaded, and when they are moved or copied in from a store that reads a folder. Most WebP images are kept as they are. A large lossless WebP (512 KB or more) is re-compressed with some loss of detail and keeps its name. [Sync](cli-sync.md) does not convert images of any kind: it keeps every file exactly as it is on disk.
- When a character reads a PDF or Word file with `doc_read_file`, it receives the extracted text with a note saying the text was taken from the original file.
- Any other file type can be uploaded. It is stored as is, with no text, so it does not appear in searches. It is still backed up and can be downloaded.

On a filesystem store, **Upload here** writes the file to disk. If the file is not one of the four indexed kinds, it stays on disk but does not appear in the store's list.

A filesystem store can index other text files, including diagram files, if you add a pattern for them to **Include Patterns** (for example `*.mmd` or `*.yaml`). A store with no include patterns at all indexes every text file. A character's document tools can read and edit a text file on disk either way. A diagram file in a filesystem store is listed but, as in a database-backed store, it is not split into pieces for search.

## How Quilltap keeps a store current

Quilltap uses two mechanisms:

- **At startup**, it compares every file with a stored checksum. New files are indexed, changed files are re-chunked, and files that disappeared are removed from the index. Database-backed stores finish before the loading screen ends. Filesystem stores are checked in the background afterward, so a large folder does not delay startup.
- **While Quilltap runs**, a watcher notices when a file in a filesystem store that is not frozen is saved, moved or deleted by any program. The index updates within a second or two. Open store pages refresh by themselves.

If a change is not picked up, click **Scan** on the store's card. On a database-backed store's own page the same button is named **Re-chunk**. It re-chunks and re-embeds every document, which is what you want after changing your embedding profile.

Files are cut into chunks of roughly 800 to 1,200 tokens, with 200 tokens of overlap between neighbors. Chunks follow paragraph boundaries where possible and remember which heading they sit under. A token is a small piece of text, about four characters.

Before version 4.16, Markdown files in filesystem and Obsidian stores lost their headings when they were chunked, so their search results could not say which section they came from. A file gets its headings back the next time it changes. To rebuild a whole store at once, run `npx quilltap stores reindex "<store name>" --force`. This re-chunks every file and clears its embeddings, so the store is embedded again afterward, which costs a pass through your embedding provider.

Before version 5.1, search results could name the wrong section, such as a `#` comment in a code block or in the front matter, and often named none for files with Windows line ends. This too is corrected for a file the next time it changes, or when you rebuild the store.

## How Quilltap saves a file in your folder

When you, a character or an upload changes a file in a filesystem or Obsidian store, Quilltap writes the complete new text to a second file first and then puts that file in the place of the old one. If the save fails, for example because the disk is full, your old text is still there. While a save runs, the disk needs room for a second copy of the file. On a disk that is nearly full, saving a large file can therefore be refused even if the new text would fit.

- The saved file is a new file to your computer. It keeps its name, its permissions and, on a Mac, its creation date. It loses **Finder tags** and other extended attributes, such as a Finder comment or a custom icon. If you use tags to sort these files, add them again after a save, or edit the files in a program that keeps tags.
- A file with a hard link (see "Hard links" below) is not replaced, because its other addresses would keep the old text. Quilltap writes into the file itself, and it keeps its tags. The change reaches every address of the file, also one outside Quilltap, such as in a backup that is made of hard links. If one of the addresses is in a store that is frozen or being converted, a save of any kind is refused, and the message names the store. This includes a save in Document Mode, a save by a character, and an upload. A save is also refused if Quilltap cannot find all the addresses of the file because it cannot look into a folder; the message says which one.
- Quilltap also writes into the file itself where it may change the file but may not add files to its folder. It cannot make a safety copy there (see below), so if Quilltap or your computer stops during such a save, the text can be lost.

### Files that end in .qtkeep or .qtwrite

Before Quilltap writes into a hard-linked file, it copies the old text to a hidden file in the same folder. The copy's name starts with a period and ends with `.qtkeep`, for example `.notes.md.3f2504e0-4f89-41d3-9a0c-0305e82c3301.qtkeep`. Quilltap removes the copy when the save has finished.

Quilltap makes no such copy for a file without a hard link, unless it cannot replace the file for another reason, such as a file that belongs to another user.

If Quilltap or your computer stops in the middle of a save that made a copy, the copy stays. It also stays if another program saves, moves, replaces or deletes the file during such a save. The document may then be cut off, and **the copy may be the only complete version of your old text**. **Quilltap never deletes a `.qtkeep` file that was left behind unless you tell it to.** It is not indexed, it is not in the store's file list, and characters cannot read it.

A hidden file that ends in `.qtwrite` is different. It is the unfinished new text of a save that was cut off. If the document already existed, that save did not change it. If the save was the first save of a new document, there is no document beside it, and the `.qtwrite` file holds whatever was written before the save stopped; look at it before you delete it. Quilltap does not delete this kind of file by itself either.

### Remove or keep files left by interrupted saves

Open the store from the Scriptorium. If interrupted saves have left files in its folder, the store's page lists them above its files, under **Left behind by interrupted saves**. Each entry shows the hidden file's path, its size, when it was last written, and which document it belongs to. The list does not appear when there are no such files.

Each file has up to two buttons:

- **Keep as a file** turns the hidden file into an ordinary file that you can open in the store. If its document does not exist, the file gets the document's name. Otherwise it is placed beside the document, as `notes (earlier text).md` or `notes (unfinished save).md`. Nothing is overwritten. The text may be incomplete, because the save was interrupted.
- **Remove** deletes the hidden file for good, after asking you to confirm. This cannot be undone.

If you are not sure which version is complete, choose **Keep as a file**, compare the two files, copy what you need into the document, and delete the file you no longer want. Quilltap does not put an old text back into a document for you, because the copy itself may have been cut off.

A few things to know:

- A file that a background task left while Quilltap kept running can take up to ten minutes to appear, because Quilltap first makes sure that no save is still using it. It may also take until the next scan. Click **Scan Now** to look again.
- Files in folders that the store's exclude patterns leave out are not listed. You can find them by showing hidden files in your file manager. In Finder, press **Command+Shift+Period**.
- If the document's name was very long, the hidden file's name does not say which document it belongs to. Such a file has no **Keep as a file** button. Rename it in your file manager instead.
- In a frozen store the files are listed, but the buttons are greyed out.
- If Quilltap cannot read the store's folder, for example because a drive is unplugged, the page says that it could not look.

Each scan also writes the names of these files to Quilltap's log.

## Files stored in the cloud

If a filesystem store is inside a folder synced by iCloud Drive (macOS) or OneDrive (Windows), the provider may replace some files with placeholders that are downloaded on demand. Quilltap does not read placeholders, because reading them would force the provider to download them all. A file that was indexed before it went to the cloud keeps its index entry. A file that was never indexed waits.

To index such a file, open it or tell the provider to keep it downloaded (**Keep Downloaded** in Finder, or the equivalent keep-on-device option in File Explorer). The watcher indexes it when it arrives.

## Network drives and unreliable file events

Some network shares do not report file changes. Quilltap falls back to polling by itself when a filesystem refuses to report changes. To force polling, set the environment variable `QUILLTAP_WATCHER_POLLING=1` before starting Quilltap. Polling works everywhere but uses a little more CPU. With polling, a change to a picture that **Deconvert** wrote into the folder is picked up by the next scan, so click **Scan** if you still see the old picture. If the store's folder goes away while Quilltap is running, for example because a drive is unplugged, the store keeps its list of files and picks up any changes when the folder comes back. Until then Quilltap refuses to delete files or folders in the store or to move or copy its folders, because it cannot reach them. The exception is an uploaded file that Quilltap keeps in its own database, which you can still delete.

## Browsing a store

Click a card to open the store's page. It shows counts, include and exclude patterns, the last scan error if there was one, and a file browser.

The browser has a breadcrumb path at the top, then folders (empty ones too), then the files in the current folder. Click a folder to enter it, or click a part of the breadcrumb to go back. Type in **Search this store…** to list every file whose path matches. Folders step aside while you search, and each result shows its folder under the name.

Two buttons, **List** and **Pictures**, switch the layout. **List** shows one row per file. **Pictures** shows large tiles, with images shown as thumbnails, which helps you find a picture you remember by sight. Quilltap remembers your choice and uses it in every store browser, including the picker behind the Salon's **Attach file from library** button.

Click a file name to open it in a read-only viewer: images and PDFs as themselves, Markdown rendered, plain text as text and Word documents as a reading copy (headings, lists, tables and links survive; finer typography does not). Other files show their details and a **Download** button. You cannot change a file from the viewer. If a text file was not saved as UTF-8, a note above the text says that some characters could not be read, and each of them appears as `�`. **Download** gives you the file exactly as it was saved.

### Upload and create

- **Upload here** (at the bottom of the browser) uploads one or more files into the folder you are viewing.
- **New folder** (in the folder bar) creates a folder. You can also move or upload a file into a new path.
- **Select** turns on checkboxes. Tick files, then choose **Move…**, **Copy…** or **Delete**. **Delete** asks first; its confirmation button names how many files go, such as **Delete 3 files**.

### The ⋮ menu

Every file has a ⋮ menu. Which items appear depends on the store and the file:

- **Open** and **Download**.
- **Rename**: edit the name in place, press Enter to keep it or Escape to cancel.
- **Move to…** and **Copy to…**: choose a store and a folder. You can make a **New folder…** in the chooser.
- **Hard link to…**: see "Hard links" below.
- **Where else this appears…** and **Unlink from its twins**: only on a hard-linked file.
- **Edit description…**: the description or transcript of an image (an `.svg` drawing included), PDF or Word file in a database-backed store.
- **Open in Pascal's Workbench**: only for a custom tool definition in the `Tools` folder. See [Pascal's Workbench](pascals-workbench.md).
- **Delete**.

Each folder has a ⋮ menu with **Rename**, **Move to…**, **Copy to…** and **Delete**. Moving a folder within its store carries everything inside. Documents from the folder that are open in Document Mode stay open at their new place, even if you opened them through a symbolic link to the folder or to the file. The same is true when you rename a scenario, or rename or re-file an Atlas entry, garment, inventory item or disguise, on its own page: its file stays open under the new name. An empty folder can be renamed, moved, copied and deleted too, including one that is left after you delete the uploaded files in it. Copying a folder copies every file the store indexes. If other files or symbolic links are left behind, a message says so, but it does not mention hidden files (names that start with a dot). See [Organizing Files](file-organization.md). Deleting a folder deletes what is inside it, after a confirmation whose button reads **Remove folder**. If any file inside is in use, for example as a character's portrait, Quilltap lists the uses and asks a second time before it deletes anything. On a filesystem store, Quilltap refuses to delete a folder that holds files it does not index, so nothing on your disk disappears unseen. If you move a folder that holds a document open in a chat, the chat follows the document to its new address. If you delete a file or a folder, documents from it are closed in every chat that has them open. The same happens when a sync with a folder deletes the file from the store.

A frozen store, or a store in the middle of a conversion, offers only viewing and downloading. This applies to everything that writes to the store, not only to this page, and to Quilltap's own records too (see "What stops while a store is frozen" above). A save from Document Mode, a character's document tool and a `quilltap stores` command are all refused, with a message that says the store is frozen or is being converted. A character is told only that it cannot be done right now.

The vault of an archived character has an **Archived** badge. You can view, download, copy, move out and delete its files and folders, but nothing can be added, changed or renamed until you rehydrate the character. The file `properties.json` cannot be moved or deleted until then, because the character cannot be rehydrated without it. A file that you move to another store stays there when the character is rehydrated, with a few exceptions. See [Managing Characters](character-management.md).

## Store names and capitalization

Quilltap treats capitals as irrelevant when comparing names, so `Lore` and `lore` count as the same name.

- **Store names are unique.** A store's name is used in `qtap://` addresses and in character tool calls, so two stores cannot share one. Quilltap refuses a duplicate name and asks you to choose another. A restored backup or imported bundle that would collide brings its stores in as `Name (2)`, `Name (3)` and so on.
- **A character's vault is always named for the character.** The vault in use is called `<Character Name> Character Vault`, and the name follows the character through a rename. If two characters share a name, the second vault gets `(2)`. The vault still answers to its old name afterwards, unless another character's vault now has that name.
- **Retired vaults keep their contents.** A vault that no character uses (left behind by a restore, or by a deleted character) is renamed `<Character Name> Version <date and time> Store`, with the time in UTC. A retired vault you renamed yourself keeps your name.
- **Folders and files inside a database-backed store follow the same rule.** Two sibling folders cannot differ only in capitals, and neither can two files. Saving `lore/notes.md` when a `Lore` folder exists files the note in `Lore`.
- **You can change only the capitals of a name.** Renaming `notes.md` to `Notes.md` works as you expect.
- **Existing duplicates are fixed at startup.** The newer of two clashing names gets a `(2)` suffix and the fix is written to the log.

Filesystem and Obsidian stores follow your operating system's own rules about capitals.

## Renaming a store

You can rename any store except a character's own vault. Click the pencil on its card, change **Name** and click **Save Changes**. To rename a vault, rename the character: the vault's name follows.

Nothing that points at the store needs fixing afterwards. Quilltap tracks each store by an internal ID that never changes, not by its name. After a rename:

- Documents that are open in Document Mode stay open, and the **Recent** list still opens them.
- Open document tabs in the workspace reopen their documents the next time you load the page.
- Links from projects and groups to the store are unchanged. So is a project's own store: it remains the project's store whatever you call it.
- Search results, scenarios, custom tools and the Console's context keep pointing at the same store.

A store also keeps the names it used to have. An address written under an old name still reaches the store. This covers:

- `qtap://` addresses in chat messages, including document references made with `#` in the composer (see [Composer settings](chat-settings-composer.md)).
- `qtap://` links you wrote inside documents.
- A character that names the store by its old name in a tool call, because it read that name earlier in the chat. The tool's reply gives the current name.
- A store name passed to the `quilltap stores` commands, `quilltap stores sync` included. The command prints a note saying which store the old name now belongs to.

When a store has former names, the **Edit Document Store** dialog lists them under **Name**, after the word "Formerly".

An old name stops working in one case: when you give that name to another store. A name always belongs to the store that has it now. From then on, an address written under that name opens the store that currently holds the name, and the first store no longer answers to it. If the file is not in that store, the link shows as not found. If you rename a store back to a name it used to have, that name is simply its name again.

Text already in a chat is not rewritten, so a character may go on using the old name it read there. That works: the old name still reaches the store, and each tool reply gives the store's current name.

## Converting between filesystem and database storage

You can move a store between the two kinds of storage without losing its search index.

- **Convert** (filesystem or Obsidian store): reads every indexed file from disk and stores it in the encrypted database. Text files become editable documents. PDFs, Word files, images and other files become stored files. Files the store already kept in the database rather than on disk, such as files attached in the Console, stay as they are. A file that is no longer on disk is dropped from the store's list. Your original files stay on disk, and you can delete them yourself afterward. The database has no symbolic links: each file is stored once, at the path where it really is. If the store's `photos` folder was a symbolic link to another folder in the store, that folder is renamed to `photos` in the database, so the store's album keeps its pictures.
- **Deconvert** (database-backed store): asks for a target folder, which must be empty or not exist yet. Quilltap writes every file to that folder at the same relative path and reads each one back to check it. It makes a folder on disk for every folder in the store, empty ones included. Only when every file is on disk and checked does it switch the store to filesystem storage and start watching the folder. A picture or other uploaded file whose name the store's include and exclude patterns leave out (with the default patterns, that is most pictures) is written to the folder too, but Quilltap keeps its own copy in the database and goes on using that one, so the file stays in the store's list with its caption. A later change to the copy in the folder is not picked up.

Some stores have to stay in the database, so their cards have no **Deconvert** button:

- A character's vault, including an archived character's.
- The store that belongs to a project or a group.
- The three stores that every Quilltap instance has: **Quilltap General**, **Quilltap Uploads** and **Lantern Backgrounds**.

Quilltap General holds the state, scenarios, wardrobe, Atlas and Inventory that all your chats share. Quilltap reads these stores only from the database, and the character, project, group, shared items, uploads or backgrounds would not work without them. The stores you add yourself can be deconverted. To get a copy of any store's files in a folder, use the command-line tool: `quilltap stores export "Quilltap Uploads" ~/uploads-copy`. The store stays as it is. See [Document Stores from the Command Line](cli-docs.md). To work on the files of any of these stores in an ordinary folder, keep the store and a folder in step with [Sync](cli-sync.md). An archived character's vault can be synced only after the character is woken.

In both directions the existing chunks and embeddings are kept, so there is no re-embedding and no extra embedding cost. The one visible change is images: the database stores images as WebP, so a Deconvert writes them out as `.webp` files, not in the format you uploaded.

The card shows **Converting** or **Deconverting** while this runs, and the store is read-only until it finishes. Nothing can add, change, move or delete a file in it during that time, so the copy Quilltap is making cannot miss a change. A document you have open from the store stays open, and its unsaved edits stay in the editor. Save again when the conversion has finished.

You can still rename the store during a conversion. Its path, type, patterns and **Frozen** setting cannot be changed until the conversion has finished.

After a Convert, Quilltap no longer watches the old folder. If you edit the original files that were left there, the store does not change.

If a Deconvert cannot write or check even one file, or cannot make a folder, it stops and changes nothing: the store stays database-backed with every file still in the database, and the card shows **Conversion error**. The files it had already written stay in the target folder. Fix the cause (a full disk, a folder you cannot write to, or two files whose names differ only in capitals on a disk that treats them as one), then run **Deconvert** again into an empty folder.

A Deconvert also stops if, while the files were being written, the store became one that has to stay in the database, for example because it now belongs to a project. The message says whose store it is, and that the folder you chose holds a copy of the files. Nothing in the store has changed, and you can delete the copy.

If a Convert cannot read a file that is still there (for example, because of its permissions), or cannot reach the store's folder at all, it stops and the store stays filesystem-backed, with every file still listed. The card shows **Conversion error**. Fix the cause and run **Convert** again. You can go on editing the files in the folder until then: the store keeps following them, and the next Convert takes them as they are at that time.

A Convert also stops at the start if Quilltap is still indexing a file that just changed in the folder, such as a very large PDF, and has not finished after 30 seconds. Nothing is changed. Wait a minute and run **Convert** again.

If Quilltap is closed while a conversion is running, the conversion does not resume. The next time Quilltap starts, the card shows **Conversion error** with a note that the conversion was interrupted. Nothing is lost: run **Convert** or **Deconvert** again.

### If Quilltap General, Quilltap Uploads or Lantern Backgrounds is in a folder

Earlier versions of Quilltap let you deconvert these three stores. If one of them is in a folder now, Quilltap cannot use much of what is in it. For example, general state and scenarios are missing, or new uploads and backgrounds are refused. The store's card shows a notice that says so. Click **Convert** on that card to move its files back into the database. The folder must still be there, and Quilltap must be able to reach it.

## Hard links

A file in a database-backed store can have more than one address, called a hard link. All the addresses are the same file. Edit it at one and the change appears at all of them, including in search results and in what characters see. Quilltap stores the bytes once, so a link costs no extra space and no extra embedding.

To make one, open a file's ⋮ menu and choose **Hard link to…**. The command line has `quilltap stores link` for the same job.

- Between database-backed stores, you can link a file to any store.
- In filesystem and Obsidian stores, a link is a real operating-system hard link. It is only offered within the same store.
- A link never crosses between a filesystem store and a database store. Copy the file instead. If a file is linked between two folder stores and you convert one of the stores, the two become separate files: a later edit of one does not change the other, though the store browser can still show **Hard-linked** beside them. If you convert the other store too while the two files are still the same, they are linked again.

A linked file shows a **Hard-linked** badge. **Where else this appears…** lists every address. A description you write for one address stays with that address. Only content is shared.

**Unlink from its twins** makes that address an independent document that keeps the current content. Use it also when a save is refused because the file's other address is in a store that is frozen, or in the vault of an archived character. Unlink the file you want to change and save again. The other address keeps the old text. Deleting one address leaves the other address as an ordinary file. Quilltap removes the underlying bytes when the last address is gone.

Two files that happen to have identical content are not linked. Quilltap saves space by storing identical bytes once, but editing one of them does not change the other. A copy (`quilltap stores copy`, or **Copy to…**) is likewise independent from the moment you make it.

## Project stores

A store can be linked to many projects, and a project can use many stores. Index a research folder once, then link it to each project that needs it. To link a store to a project, open the project and use the **Link Document Store** control in its **The Scriptorium** card.

Every project also has its own file store named `Project Files: <project name>`. Story backgrounds, generated images and files uploaded in a project chat are saved in it. The **Files** card on the project page and the **Browse All Files** window show the contents of this same store, so a file you see in one place is the same file in the other. See [Project Files](project-files.md).

## How characters search your stores

Characters search stores with the `search` tool, which looks at stores they can reach and returns results next to memories and past conversations. Each result names the file, the store and, if the document uses headings, the heading it sits under. A character can limit a search to documents only. See [Conversation Records and Search](scriptorium.md) for the options.

## Per-document rules for characters

A Markdown file can carry three settings in its frontmatter (the block between `---` lines at the top) that control what characters may do with it:

```yaml
---
embed: false
character_read: false
character_write: false
---
```

Each setting defaults to `true`. Write one only when you want to turn something off. Values may be written bare or quoted, in any capitalization, and `no`, `0` and `off` also mean false.

- **`embed: false`** keeps the document out of search by meaning, for you as well as for characters. Any embeddings (the search data that Quilltap makes from a text) it already had are deleted the next time Quilltap indexes the store, and until then they are not used. Characters can still read the document if they open it directly, and you can still find it by its name or its words. What a character then says in that turn is left out of search by meaning and of memories too; see "What `embed: false` covers in a chat" below.
- **`character_read: false`** hides the document from characters entirely. It is left out of `doc_list_files`, `doc_list_blobs` and `doc_grep`, never appears in a character's search or recall, is left out of the [Core whisper](core-whisper.md) and of the lore that the [Atlas](atlas.md) gives to characters, and a character who asks for it is told that no such file exists.
- **`character_write: false`** stops characters from editing, moving, renaming or deleting the document. They also cannot delete or move a folder that contains it.

`character_read` is the master switch. When it is `false`, the other two are treated as `false` too, so one line is enough to seal a document away.

These settings apply to characters only. You can always see and edit every document yourself, in Document Mode, the Open Document picker and the Brahma Console. Only Markdown files have frontmatter, so other file types, pictures included, are always available to characters, unless they are in a `Disguises` folder. Quilltap does not have a picture in a `Disguises` folder described by a model on its own. It is sent only when you attach it yourself, for example in the Brahma Console. Another exception: a hard link follows its Markdown file, even if the link has another ending, such as `.txt`, and even if the store does not index one of the two names. A file that was closed this way stays closed if you convert the store, copy or move the file, delete the Markdown name, or export the store and import it again. The same goes for a closed Markdown file that you rename to another ending, in Quilltap or with another program. In a few cases with another program, Quilltap cannot recognize the file, and characters can then read it: you also change its text before Quilltap has noticed the new name; the store did not index the file under its old name; or you move the file to a different store, and that store is on another disk, is not scanned within about an hour or before Quilltap is started again, or does not index the file there. If Quilltap cannot read a file that may be the renamed one, for example because it is stored only in the cloud, the old name stays in the Library until a later scan can read it. To open such a file to characters, delete the line that closes it and save. When you update to version 5.0.6, Quilltap checks every text file that is not Markdown once, and closes the ones that begin with `character_read: false` or `character_write: false`, because an earlier version could leave such a file open after you saved or imported it. It tells you how many files it closed and lists them in the log. If one of them should be open, delete the line and save. If a store's folder is disconnected at that moment, or a file is kept only in the cloud, Quilltap goes by the text it last indexed from the file; when it has none, it tells you how many files it could not check, and it does not check them again later. Give such a file a Markdown name if it should be closed. Restoring a backup made by an earlier version does the same check on the files it restores. A closed file that you copy in Quilltap to a name that is not a text file's, such as `notes.md.bak`, is recorded as closed too, so it is still closed if you later move it into a database-backed store or convert its store. A copy that you make with another program is different: if its name does not have a Markdown ending, it is an ordinary text file, and characters can read it. If you delete the original before the store is scanned again, or while Quilltap is not running, Quilltap can take the copy for the renamed file and keep it closed. The same can happen to a new file with the same text that you save in the same store within a minute after Quilltap notices that the original is gone, or in any store within an hour if Quilltap had not yet seen the original since it was started. It can also happen in any store within an hour if the disk gives the new file the internal file number that the original had. Linux disks do this; macOS and Windows disks normally do not. On Linux and in Docker, Quilltap tells the two files apart by their creation times when the store is on an ext4, XFS, Btrfs or tmpfs disk that records them. If Quilltap cannot record that a copy, a new name or a remaining hard link is closed, it reports an error and does not copy, move, rename, replace or delete the file. A Markdown file you upload follows the same rules from the moment it is stored, and so does one saved on Windows. A Markdown file in the folder that the store does not index, for example because an exclude pattern leaves it out, follows them too. A closed file cannot be attached to a chat. If you choose one with **Attach file from library**, Quilltap refuses and says that the file is closed to characters; this also applies to every file in a `Disguises` folder. A file that you close after attaching it, and a closed Markdown file that you attach from your computer, are no longer sent to characters with later messages. The Brahma Console and the other consoles are yours, not a character's, so files attached there are not affected. To change a setting, edit the frontmatter and save. If you edit a file in a store's folder with another program, a rule that closes the file takes effect at once for the document tools and for every search by meaning, yours included. A rule that opens it again takes effect the next time Quilltap indexes the file.

### What `embed: false` covers in a chat

A reply can repeat what a character has just read. So when a character is given text from a document marked `embed: false`, Quilltap marks the rest of that turn. This happens in two cases:

- The character reads, searches, edits or writes the document with one of its tools, such as `doc_read_file` or `doc_grep`. Running such a tool yourself with **Run Tool** counts too.
- Quilltap adds the text to the character's prompt without being asked, as it does with an [Atlas](atlas.md) entry that someone mentions.

If Quilltap cannot tell whether a document is marked `embed: false`, it treats it as marked.

The tool's result and every line written after it in the same turn are marked, including the replies of other characters in that turn. A turn lasts until your next message, so a reply that you ask for without writing anything is still part of it. In an [autonomous room](autonomous-rooms.md), each reply is a turn of its own. A marked line:

- is left out of search by meaning
- is not made into memories, so the character will not remember what it said about the document (it can read the document again)
- is left out of the chat's running summary and its automatic title

When you save a document in Document Mode, the Librarian posts a message that shows what you changed. If the document is marked `embed: false`, before the save or after it, that message is marked in the same way. The same goes for a document that was deleted before you saved it, and for a copy you keep after a conflict, because Quilltap cannot check the old text. This marks only the Librarian's message. The characters' replies after it are not marked, so a reply that repeats the changed text can still be found by meaning and made into memories.

The line itself stays in the chat as usual. You and the characters still see it, and you can still find it by its words.

Some text is not covered:

- A document that you attach to a message, name with `#` or open in Document Mode does not mark the lines, apart from the Librarian's message about a save.
- Neither do documents that Quilltap always gives to a character, such as the files in its `Core` folder, those of its groups, and Atlas entries that are always on.
- Later turns are not marked, even if a character repeats there what it read before.
- Lines written before you updated to version 5.1 are not marked, because Quilltap has no record of what was read for them. The same goes for the Librarian's messages about saves you made before then.

## Keeping a store in step with a folder

For a database-backed store, `quilltap stores sync` can mirror it with an ordinary folder on your computer. You can then edit chapters in your own editor and have the changes carried into Quilltap, and the other way around. A frozen store can be copied out to the folder (`--direction to-disk`), and a dry run works in every direction. A sync that would change a frozen store is refused; unfreeze the store first (see "Freeze a store" above). A sync that has begun to change files finishes. See [Keeping a Store and a Directory in Step](cli-sync.md) for the full details. Two rules matter whenever you look inside such a folder:

- **Anything that starts with a dot is ignored in both directions.** A file or folder whose name starts with `.`, or that sits beneath one, is never read, copied or deleted on either side. Your `.git` folder stays out of the store. The one exception is `.quilltap-sync.json`, a small record the sync keeps so it can tell a new file from a deleted one. It never enters the store.
- **A description travels beside its file.** An image or PDF description is kept on disk in a file named after the whole file plus `.description.md`, so `harbour.png` has `harbour.png.description.md`. Edit that file to change the description, or delete it to clear the description. An `.svg` drawing has one too. Descriptions of other text documents are not mirrored this way, because a text file's content is its own description.

## Running Quilltap in Docker

A Docker container can see only the folders that were shared with it when it was created. Database-backed stores are always fine, because they live in your data directory. Filesystem and Obsidian stores point at folders elsewhere on your machine, so those folders must be shared with the container.

If a folder is not shared, the symptom is confusing. The store lists its folders and files normally, because that listing comes from Quilltap's index. Reading a document or creating a folder then fails.

The `start:docker` script checks your stores before it creates the container and shares each filesystem store at the same path inside and outside the container. To see what it will share:

```
quilltap stores docker-mounts --instance <name>
```

Sharing can only be set up when a container is created. If you add a filesystem store to a container that is already running, it stays invisible until you recreate the container:

```
npm run start:docker -- --recreate
```

Your data directory and stores are on the host, so recreating the container does not affect them. The script stops the old container cleanly. If you stop it with `docker rm -f` or `docker kill`, the new container may wait about five minutes for the old one to release its claim on your data. If you recreate a container by hand, run `docker stop` first. To prevent the script from sharing store folders, pass `--no-store-mounts`.

Inside a container, a path that was not shared still accepts files, but they live in the container and are lost when it is recreated. Because **Deconvert** removes the database's copy after writing, Quilltap refuses to deconvert (or sync) into a folder that is not shared from the host. Choose a folder inside your data directory (`/app/quilltap/…`) or inside a shared store. The folder picker starts at `/app/quilltap` in a container.

## If something goes wrong

**My files are listed but not found by search.** Check that the store card shows **Embedded**. A percentage means embedding is still running. If you have no embedding profile, or the provider is unreachable, nothing is embedded. Quilltap tries again at startup and once a day. See [Embedding Profiles](embedding-profiles.md). After you change profiles, click **Re-chunk** (database-backed) or **Scan** to rebuild.

**A file I added to the folder does not appear.** Check that the file type is one of the four indexed kinds (or matches a pattern you added), that it is not matched by an exclude pattern, that the store is not **Frozen**, and that the file is not an unsynced cloud placeholder. Then click **Scan**.

**A file I put in the folder is not indexed, and the store already had an uploaded file with that name.** A store that reads a folder can keep an uploaded file inside Quilltap instead of in that folder. If another program then puts a different file with the same name in the folder, Quilltap keeps both. The uploaded file stays in the store's list, but opening that name usually gives you the file in the folder (in some places a picture is shown from the uploaded file). The file in the folder is not indexed, so search does not find it. If the store's include patterns cover that type of file, each scan writes the file's name to Quilltap's log. With `quilltap stores scan <store> --json`, the name is also in the `errors` list of the answer. The default patterns do not cover pictures, so a picture is named only if you added a pattern for it, such as `*.webp`, or if the store has no include patterns.

To keep both files, open the ⋮ menu of the name in the store browser and choose **Rename** or **Move to…**. The file in the folder gets the new name and is indexed on its own if its type is one the store indexes. The uploaded file keeps the old name. You can also rename the file in the folder with another program.

If you write over the name instead, for example with `quilltap stores write --force`, only the file in the folder is replaced. The uploaded file stays.

If you delete the name, only the file in the folder is deleted. The uploaded file stays, and opening the name now always shows it. Delete the name again to remove the uploaded file too. A folder that holds such a pair cannot be deleted, or moved to another store, until you have renamed or deleted one of the two. If you copy the folder, the copy gets the file in the folder and not the uploaded file.

If you **Convert** the store, it keeps the uploaded file. The other file stays in the old folder and is not in the store. The message at the end of the conversion names it. To have both in the store, rename the file in the folder and click **Scan** before you convert.

**The viewer says that some characters in a file could not be read.** UTF-8 is the usual way of saving text with accents and symbols. This file was saved in an older encoding, such as Windows-1252 or Latin-1. Quilltap shows `�` for each character it could not read, and the file itself is unchanged. To see all of the text, open the file in the program it came from, save it as UTF-8, and replace the old file with the new one.

**A save is refused because the file "is not saved as UTF-8 text".** The text you tried to save still has the character `�` in it, and the file in the store was saved in another encoding. Saving would lose every character that could not be read, so nothing was written. This can happen with a custom tool opened in [Pascal's Workbench](pascals-workbench.md). Save the file as UTF-8 in the program it came from, then open it again. You can also replace each `�` with the right character and then save.

**A file in a Docker store lists but will not open.** The folder was not shared with the container. See "Running Quilltap in Docker" above.

**A button is greyed out.** A scan or conversion is running. Wait for the badge to clear.

**Scan says the path does not exist or cannot be read.** Quilltap could not reach the store's folder, for example because an external drive is unplugged, a network share is not connected, or the folder was moved. The scan is refused and the index is left as it was, so the store's files stay listed and searchable from the last successful scan. Reconnect the drive or correct the **Path** in the edit dialog, then click **Scan** again. The same applies to one unreadable folder inside the store: its files are kept in the index and the scan reports the folder as an error.

**Moving, copying or deleting a file says the store's folder cannot be reached, does not exist or cannot be read.** The store's folder is on a drive or network share that is not connected. Nothing was changed. Reconnect it and try again.

**Quilltap says part of the path is an uploaded file, not a folder.** The path you gave uses the name of an uploaded file as if it were a folder, for example `Maps/harbor.webp/notes.md`. A store that reads a folder on your computer can keep an uploaded file inside Quilltap instead of in that folder, so you may not see the file there. The same happens if you type the file's name with different capital letters. Nothing was written. Choose a path that does not go through the file's name. You see the same message if you give a new folder the name of an uploaded file.

**Quilltap says that something in the path "is a file" or "is a folder".** One path in a store is either a file or a folder, as on a disk. If a store has a folder named `Lore`, no file can be named `Lore` in the same place, and nothing can be put inside a file as if it were a folder. Capital letters do not matter: `lore` counts as `Lore`. Nothing was changed. Choose another name, or rename the file or folder that is in the way.

Earlier versions of Quilltap allowed this in database-backed stores. **Convert** can still do it, if a store that reads a folder on your computer keeps an uploaded file inside Quilltap and a folder on disk has the same path. If one of your stores has such a file and folder, you can open, save, move, rename and delete the file in the store's file browser. You can also open, save and delete the files that are already in the folder, and move them out of it. Until you rename or move the file, you cannot add a file to that folder, rename a file inside it or make a folder in it. Once you have, the folder works like any other. If the file is an uploaded picture, PDF or Word document, you cannot rename or delete it from Document Mode, and a character's document tools cannot move or delete it, until you rename it in the file browser. You cannot **Deconvert** the store until you rename the file, because a folder on disk cannot hold both. [The Almanack](the-almanack.md) lists every such file under "Document Stores".

**Quilltap says a file already exists, but I see it under a slightly different name.** In a store that reads a folder on your computer, Quilltap treats an uploaded file's name as taken when only capital letters or the way an accent is stored differ, for example `CAFÉ.webp` when `Café.webp` was uploaded. Many computers treat those as one name, and the new file would hide the uploaded one. This is true for documents, folders and other uploads as well as for files you copy or move. Choose another name.

**I cannot rename a store or Quilltap says the name is taken.** Names are unique and capitals do not count. Choose another name. To rename a character's vault, rename the character.

**A link written before I renamed a store opens a different store, or nothing.** Another store has since been given the old name, so the name now belongs to that store. Rename that store to something else, or rewrite the link with the first store's current name. See "Renaming a store" above.

**A save failed and the message names a file that ends in `.qtkeep`.** Quilltap could not finish the save and could not put your old text back. If the message says that another program wrote to the file at the same moment, Quilltap left the file as it was when it noticed, so the file may hold a mix of the texts. If the message says that another program moved, deleted or replaced the file, Quilltap left alone what that program did. The old text is in the file the message names, in the same folder. See "Remove or keep files left by interrupted saves" above.

**I cannot delete or move a folder, and the message names a file that ends in `.qtkeep` or `.qtwrite`.** A save was cut off and left it there. Open the store and use **Keep as a file** or **Remove** beside that file, as described in "Remove or keep files left by interrupted saves" above. A `.qtkeep` file may be the only copy of your old text, so compare it with the document before you remove it.

**A character says a file does not exist, but I can see it.** Check the file's frontmatter for `character_read: false`. Also check that the store is linked to the project, or is the character's own vault or a group store, because characters only reach stores connected to them.

**A save, an upload or a character's tool says the store is being converted, or is frozen.** Quilltap refuses every change to a store while it is being converted, and to a store you have frozen. This includes features that keep their files in a store, such as a character's page or the wardrobe; "What stops while a store is frozen" above lists them. Nothing was written. For a conversion, wait until the **Converting** or **Deconverting** badge clears, then try again. For a frozen store, click the pencil on its card, untick **Frozen** and save.

**Quilltap says that something could not be read just now, and a change to a store is refused.** Quilltap could not read the store's details at that moment. Nothing was changed. Wait a moment and try again. If a message says that the record of a character is damaged and gives an id, the character is missing from the list of characters. Restore a [backup](system-backup-restore.md) from before the damage; restoring with **Replace Existing Data** drops everything that is newer than the backup. If you have no such backup, you can delete the character. This cannot be undone, and the character's memories are deleted too. The files in the character's vault stay, as a document store, which you can delete afterwards if you no longer want it. To delete the character, open a terminal on the computer that runs Quilltap and type `curl -X DELETE <address>/api/v1/characters/<id>`. On Windows, type `curl.exe` instead of `curl`. Put the address at which you open Quilltap, for example `http://localhost:3000`, in place of `<address>`, and the id from the message in place of `<id>`.

**Convert or Deconvert failed.** Hover over **Conversion error** on the card for the reason. A failed Convert leaves your original files on disk unchanged. A failed Deconvert leaves every file in the database. In both cases you can try again.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/scriptorium")`

## Related Pages

- [Conversation Records and Search](scriptorium.md) — conversation records, the search tool and Document Mode
- [Shared Character Vaults](shared-character-vaults.md) — letting characters read each other's vaults
- [Document Editing Tools](document-editing-tools.md) — the `doc_*` tools characters use on stores
- [Embedding Profiles](embedding-profiles.md) — how text is turned into searchable embeddings
- [Keeping a Store and a Directory in Step](cli-sync.md) — mirror a store with a folder
- [Project Files](project-files.md) — the files card on a project
