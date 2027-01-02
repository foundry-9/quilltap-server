---
url: /settings?section=backup-restore
---

# Backup & Restore

> **[Open this page in Quilltap](/settings?section=backup-restore)**

Backup & Restore saves a complete copy of your Quilltap data as one `.zip` file that you download, and loads such a file back later. Use it to protect your work, to move Quilltap to another computer, or to recover after something goes wrong. It is separate from the automatic daily database copies described on the Database Protection page. Those stay on the same disk as your data. A downloaded backup can live anywhere you put it.

To find it, go to **Settings**, open the **Data & Maintenance** group, and use the **Backup & Restore** card. The card has two buttons: **Create Backup** and **Restore from Backup**.

## What a backup contains

A full backup includes:

- Characters and everything attached to them, including character vaults (the document store Quilltap keeps for each character), wardrobe items, per-character plugin data and character groups with their members.
- All chats and messages, annotations, Informs and Document Mode panes, and each chat's records of what its background tasks (such as scene tracking or titles) used in tokens and cost. Those records are not messages and are not counted as such.
- Memories (a character's long-term memory) with their search data.
- Running histories (their settings, how far each has read and what it has filed) and the scene closes of your chats.
- Every uploaded file and folder.
- Projects, and your document stores in the Scriptorium (the stores themselves, their folders, files, document text, and attached images and PDFs).
- The files of a project that has no document store of its own yet, which Quilltap keeps in the project's folder inside the instance's `files` folder. A restore puts them into the project's document store, at the same paths, because every restored project has a store. A name already taken there gets a number added, so nothing is overwritten.
- Connection, image and embedding profiles, with the API keys left out (see below).
- Chat and display settings, text replacement rules, plugin settings and your instance-wide settings.
- Your own prompt templates, roleplay templates and tags.
- The LLM request logs and the Log (entries your characters wrote with their log tool).
- Themes you installed yourself, the theme registries you added, and a list of your plugins.

## What a backup leaves out

- **API keys.** They are encrypted for this computer and cannot move to another. Your connection profiles are restored but their keys are empty, so open each profile after a restore and enter its key again. Plugin settings that a plugin marks as secret (for example the server list of an MCP plugin) are left out too.
- **The encryption key file** (`data/quilltap.dbkey`). Keep it backed up separately. See the Database Protection page.
- **Background jobs.** Queued or running jobs, such as memory extraction, are not saved. They are started again when needed.
- **Terminal sessions** from Ariel (the terminals you can open in a chat). A shell cannot be restored, and a transcript could contain passwords that scrolled past. Messages from Ariel that were posted into a chat are ordinary messages and are included. The `terminals/` folder where a terminal starts is not included either; copy anything you made there yourself.
- **Open Storyteller rounds.** A round's bids are discarded when the round closes, so one still open at backup time is dropped.
- **The progress of a chat that was still being opened.** A restored chat is treated as fully opened and waits for you to write.
- **Built-in plugins and built-in themes.** They come with Quilltap.
- **Help pages.** They come with Quilltap too.
- **Restored plugin code.** The backup file holds a copy of your installed plugin folders, but a restore does not install them (see below).
- **Your profile.** The display name, email address and avatar on your Profile page belong to this installation, not to the backup. If you restore into a new installation that you set up under a different name, the Home page greeting keeps that new name. Your characters, including the one you play as, come back from the backup as usual. To change the greeting, edit **Display Name** on the [Profile Settings](profile-settings.md) card.

## Create a backup

1. Go to **Settings**, open the **Data & Maintenance** group, and find the **Backup & Restore** card.
2. Click **Create Backup**.
3. Decide whether to tick **Compact backup**. Leave it unticked unless the file size is a problem. The next section explains the choice.
4. Click **Download Backup**. The button reads **Creating Backup...** while Quilltap builds the file.
5. Your browser downloads the `.zip`. A message says **Backup downloaded successfully**. If Quilltap could not read part of your data, the file is still saved, but the dialog stays open and lists what is missing from it. See **If something goes wrong** below.
6. Move the file somewhere safe, preferably off this computer, such as an external drive or cloud storage.

How long it takes and how large the file is depends on how many chats and files you have. A busy instance can produce a file from tens of megabytes to a gigabyte or more.

## Full backup or compact backup

A **full** backup includes the search data (embeddings) for your memories, chat history and document stores. An embedding is a list of numbers that lets Quilltap search by meaning rather than exact words. This data is most of the size of a well-used backup.

A **compact** backup leaves that search data out. Everything you wrote still travels: characters, chats, messages, memories, files and settings. Only the search data is dropped, and Quilltap rebuilds it from your text.

When you restore a compact backup, Quilltap queues a re-indexing job straight away. You can read everything immediately. Searching by meaning works fully again once the Tasks Queue (the background job list) finishes. Each chat is queued to be indexed again too, so you do not need to open it. The files in your document stores are indexed again in the background too. In a store on a drive that is not connected, the files are indexed the next time that store is scanned. A frozen store is not indexed. When you unfreeze it, the files you uploaded to it and the pictures kept in it are indexed. Its other files are indexed the next time that store is scanned: click **Scan** on its card, or restart Quilltap. If you use a paid embedding provider, re-indexing costs money.

If your default is the Built-in embedding profile, what happens first depends on its vocabulary (the list of words it matches by, learned from your memories and the help pages):

- **It has no vocabulary yet.** This is always so after **Replace Existing Data** with a compact backup. Quilltap learns one from your memories, then indexes everything. If there are no memories at all, nothing is indexed until there are some, and the restore says so.
- **It already has a vocabulary.** This can be so after **Import as New Data**, which keeps your own profile. Everything is indexed with the vocabulary you had, so words found only in the imported memories are not matched. To include them, click **Refit Vocabulary** on the profile's card. See [Embedding Profiles](embedding-profiles.md).

Choose full in almost every case. A restore is usually for recovering this same instance, where the search data is still valid and would be costly to rebuild. Choose compact when the file size is the problem, such as a full disk, a slow connection or an email attachment limit.

## Restore from a backup

Restoring changes your data, so make a fresh backup of the current state first if it matters to you.

1. Go to **Settings**, open the **Data & Maintenance** group, and find the **Backup & Restore** card.
2. Click **Restore from Backup**. The **Restore Backup** dialog opens.
3. Click the file box and choose your `.zip` backup, or drag the file onto it. Only `.zip` files are accepted.
4. Click **Next**. Quilltap uploads the file (the button shows the progress) and then analyzes it.
5. Check the preview. It shows counts of characters, chats, messages, tags and memories, and lists any plugins the backup carries. If anything was left out when the backup was made, the preview lists that too. Read it before you choose **Replace Existing Data**, which removes what the backup does not contain. If the backup could not read part of the data it was made from, **Replace Existing Data** also asks you to accept that loss. If a newer version of Quilltap made the backup, the preview says so and names that version.
6. Click **Next**, then choose a restore mode (see below).
7. Click **Start Restore**. The dialog shows **Restoring...**. Keep the browser tab open until it finishes. A long chat can appear in your chat list before all of its messages are in, so wait for the restore to finish before you open it or write in it.
8. When the summary appears, read any warnings, then click **Done** (or close the dialog). The page reloads with the restored data. Other browser windows that have Quilltap open show the restored data by themselves.

Archives that contain symbolic links, or an unreasonable number of entries or amount of data, are refused.

## Replace or import as new data

**Replace Existing Data** deletes your current data (characters, chats, memories, files, profiles, document stores and so on, the same things Delete All Data removes) and fills Quilltap from the backup. Your chat and display settings (theme, time zone, the Concierge, composer and the rest) are cleared and replaced by the backup's. Installed plugins and the other instance-wide settings are not wiped first; the backup's settings are written over them.

- Use it to recover from corruption or to move to a new computer.
- It cannot be undone. You must tick **I understand this action cannot be undone** before **Start Restore** becomes available.
- If some of your data could not be read or was damaged when the backup was made, the backup does not hold it, and replacing would delete it with nothing to put back. In that case the dialog lists what is missing and shows a second box, **I accept that these will be deleted and that this backup cannot bring them back**. **Start Restore** stays unavailable until you tick that box too. To keep the data, use **Import as New Data** instead. Backups made before Quilltap 5.0.1 do not record this in a form Quilltap can check, so for those, read the preview yourself.
- A backup made by a newer version of Quilltap than the one you are running cannot replace your data. **Replace Existing Data** is not available for it, and nothing is deleted. Update Quilltap to the version the dialog names, or a later one, and restore again, or use **Import as New Data**.
- A few things that describe this installation, and not your data, stay as they were: the newest version of Quilltap that has opened it, the identity your browser uses to remember your open tabs, and the time of the last daily maintenance.
- Background tasks stop while the data is replaced. Tasks that are running get a few seconds to finish. Every task in the Tasks Queue, waiting or finished, is then removed, because it belongs to the data being replaced. New tasks, such as re-indexing, start when the restore is done.
- Open terminals are closed.
- Your current data is deleted in one step, damaged items included. If part of it cannot be deleted, the restore stops with an error and nothing has been deleted. If one of Quilltap's database files could not be opened, the rest is replaced, and a warning in the summary names that file.
- Anything you created after the backup was made is lost.
- Default profiles are restored as they were in the backup.
- A backup made before Quilltap 4.17 can hold two profiles of the same kind whose names differ only in capital letters or spaces. The later one arrives with a number added, for example "Flux (2)", because names are now unique within each kind.
- Autonomous rooms keep their schedules, so a room can start at its next scheduled time. A room that was running when the backup was made comes back idle, and a warning names it.

**Import as New Data** keeps what you have and adds the backup's contents alongside it, with new internal IDs.

- Use it to merge data from another instance, or to try a backup out safely.
- Existing data is left untouched. Items from the backup become additional copies, except tags. A theme already installed here is kept as it is.
- Restored themes are loaded right away, so you can choose them without restarting Quilltap. If a restored theme cannot be loaded, the restore says so in its warnings, and that theme is not offered until you install a working copy.
- A backup made by a newer version of Quilltap can be imported. Anything in it that your version does not know is left out, and a warning in the summary names the version that made it.
- Background tasks keep running, and none are removed.
- Autonomous rooms arrive stopped and do not run until you start them, so that a copy does not spend money by itself. Their schedules and limits are kept, and a warning names each one. See [Autonomous Rooms](autonomous-rooms.md).
- Your chat and display settings stay as they are. On a new installation where some of them have never been saved, those take the backup's values. A backup setting that points at a profile, template or character points at that item's new copy, and one that points at a tag points at the tag the backup's items got.
- A tag from the backup that you already have is not added again. It counts as the same tag if it has the same ID or, if not, the same name, ignoring capital letters, spaces around the name and different ways of storing an accented letter. Yours keeps its name and style, and the items from the backup that had the tag get yours. Other tags are added. An item whose tags turn out to be the same tag here gets it once. If Quilltap cannot read which tags you have, the import stops before it has added anything, and a message says so. Try again, and if it keeps failing, restart Quilltap.
- A profile from the backup whose name is already used by a profile of the same kind here arrives with a number added, for example "Flux (2)". Names are compared ignoring capital letters and extra spaces.
- Your default connection, image and embedding profiles stay the defaults. Profiles from the backup arrive as ordinary profiles, even if they were the defaults where the backup was made. To use one as a default, edit it in **Settings** and tick the default box (**Set as default connection profile**, **Set as default image profile** or **Set as default embedding profile**).

## Archived characters and Replace mode

An archived character is stored as an encrypted `.qtap` bundle. Replace mode normally wipes your current data first. Under the mode choices there is a checkbox, **Leave any archived-character bundles on the shelf**, ticked by default, that spares those bundle files from the wipe.

Only the bundle files (each with the small `bundle.json` note that describes it) survive. The archived characters' records are replaced by the backup's contents, so you cannot wake a spared bundle with Rehydrate. It becomes a loose file you can import with the normal character import. Bundles are sealed with your passphrase, so they still open after the restore. Untick the box if you want them deleted with everything else.

## What happens after a restore

- **Plugins.** A restore never installs plugin code from a backup. The preview and the result list the plugins that were in the backup, under **Plugins left at the door**. Reinstall the ones you want from the Plugins page. Each plugin's on or off choice from the backup takes effect as soon as the restore finishes, with no restart.
- **API keys.** Re-enter them in your connection, image and embedding profiles. The easiest way is to add each key once on the **API Keys** page in **Settings**: Quilltap gives a new key to every profile of that provider that has no key.
- **Embedding profiles without a key.** An embedding profile turns text into search data, and most embedding providers need a key. After a restore into another computer or a fresh installation, the summary lists the embedding profiles that need a key under **Embedding profiles awaiting their keys**. Until you add a key, their search-data tasks wait in the Tasks Queue marked **Waiting for an API key**. They do not run, fail or use up their retries, and they do not show on the toolbar's indexing count. When you save a key for that provider, on the **API Keys** page or by choosing it in the embedding profile, the waiting tasks start on their own. Built-in (TF-IDF) and other providers that need no key never wait.
- **Search data.** At the end of every restore, Quilltap checks the search data against this instance's embedding profile. The summary reports one of three results:
  - **Nothing to do.** The data matches. This is the normal result when you restore onto the computer that made the backup.
  - **Re-indexing queued.** Some data did not match, for example because the backup came from a computer with a different embedding profile, or you imported it as new data. Everything is readable at once and search catches up as the Tasks Queue drains. If only this computer's own help pages need indexing again, the summary says that instead. Help pages are not part of a backup.
  - **Inspection skipped.** No embedding profile is set up yet, or the built-in one is in use. Quilltap checks again at the next start.
- **Dates.** Characters, chats, memories, projects and other restored items keep the dates they had when the backup was made, so "3 days ago" still means 3 days ago and memory recall still knows which memories are recent. Backups made before Quilltap 4.16 already contain these dates.
- **Head & Shoulders prompts.** If the backup does not say that Quilltap has already written the missing Head & Shoulders prompts there (a backup from an older version may not), the next start makes one model call for each restored character that has a physical description and no Head & Shoulders prompt. Characters that were already here are not touched.
- **Document stores that read a folder.** When the restore ends, Quilltap watches the folder of each restored filesystem or Obsidian store that is not frozen, with no restart. From then on it notices files that other programs change there. If it could not start watching, a warning says so. The warning names each store whose folder is missing, cannot be opened or does not answer, for example because its drive is not connected. Connect the drive, or correct the store's path or the folder's permissions, and then restart Quilltap. Saving a change to the store's path or patterns also starts the watching, with no restart.
- **Frozen document stores.** A store that was frozen, or turned off in a version before 5.1, when the backup was made comes back frozen. Characters and search can read it, but nothing in it changes until you unfreeze it in the Scriptorium. A frozen store that reads a folder on your disk (a filesystem or Obsidian store) is not read at all until you unfreeze it, because on this computer the path may be a different folder. The warnings name each one and its path. Check the path, unfreeze the store, and wait for the scan that starts then. Before version 5.1, a store that was turned off was hidden from search and from characters. Quilltap General, Quilltap Uploads and Lantern Backgrounds cannot be frozen in this version, but one that was turned off when the backup was made comes back frozen too, and a warning names it. Until you unfreeze it, Quilltap cannot save in it what it usually keeps there. After you unfreeze it, it cannot be frozen again. See [The Scriptorium: Document Stores](mount-points.md).
- **Warnings.** The summary lists anything it could not restore or had to adjust, such as a store it had to recreate. Lines that begin "The backup noted" were written when the backup was made. For example, a damaged message or held letter that could not be saved is named there; restoring with **Replace** removes it from this instance. Read the list.

## Restoring an older backup

Backups from older Quilltap versions generally restore on a current version, and a setting a backup does not carry is filled in with the default it would have had on upgrade. A few things to know:

- Backups made before the built-in roleplay templates received fixed identities cannot say which built-in template a chat used. Such chats fall back to the default template, and you can pick another by hand.
- If you restored an old backup on an earlier Quilltap build and found character vaults unreachable or uploaded files missing, restore the same file again on a current build. The backup was intact. Earlier builds unpacked it incorrectly.
- Backups made before Quilltap 4.16 have **Announce the speaker in multi-character scenes ([Name] prefill)** ticked on most connection profiles, because it was on by default then. The restore clears it, so these profiles follow today's default, which is off. If you want it on for a profile, tick it again. See [Connection Profiles](connection-profiles.md).
- Backups made before Quilltap 4.20 can hold memories with the wrong date for the event they describe, and backups made before 4.13 can hold two memories where only one is linked to the other. The restore corrects both. For a memory that was dated by the moment it was saved, it takes the date of the message the memory came from, if the backup or your instance contains that message.
- Backups made before Quilltap 4.17 point to pictures and attachments in an older way. At the end of the restore, Quilltap matches each restored file to its copy in a document store and updates every portrait, chat attachment, story background and item picture to use that copy, so they keep showing the same picture. A file that the backup did not contain still shows as missing, as it did before.
- Backups made before Quilltap 4.19 also carry an older list of files. Quilltap folds that list into the files it restores: each file keeps its caption, the project it was filed for, and the folder it was filed under. Some entries on that list cannot come back: a file whose contents are neither in the backup nor already on this computer, and a file that had already been deleted from its document store when the backup was made. Those are left out, and the summary gives one warning with the number of each. A file filed for a project that is not in the backup or on this computer is put in Quilltap Uploads, under `restored/`, and the summary says how many.
- Backups made before Quilltap 5.0 can contain outdated copies of the memory digests that Quilltap keeps in each character's vault, in the `Commonplace` folder. Quilltap writes these files again in the background, shortly after the restore finishes. You do not need to restart it. The memories themselves are not affected.
- Backups made before Quilltap 5.0 keep every `.svg` file as a picture. The restore turns the ones that are plain text into diagram files you can edit, with the same names, places and dates. An `.svg` kept in a photo album stays a picture. See [Diagrams](diagrams.md).
- Backups made before Quilltap 5.0.2 can contain document-store files whose folder record is missing, so the folder could not be renamed or deleted. The restore puts each of these files back in its folder, at the same path and with the same date. You do not need to do anything.
- A backup made by Quilltap 4.19 or later does not contain that older list (`data/files.json`). An earlier Quilltap version cannot restore it. Restore it on 4.19 or later.

## When to make backups

- Before upgrading Quilltap, changing major settings, or deleting a lot of data.
- Before moving to another computer.
- On a regular schedule. Weekly is a sensible habit if you use Quilltap daily.
- Before you try a **Replace Existing Data** restore.

Good habits: keep two or three recent backups, put the date in the file name, keep at least one copy off this computer, and treat the files as private because they contain all your data. Test a backup occasionally by restoring it with **Import as New Data**.

## If something goes wrong

**The backup failed.**
Check that the computer has free disk space, wait for running tasks to finish and try again. The server log has details.

**The dialog says something could not be packed.**
Quilltap could not read part of its own database, or some of its records are damaged, so the file you saved does not contain what the list names. Everything else is in it. How to read the list:

- **A number of items**, such as "3 messages of the chat “Harbour Lights”" or "1 connection profile". Those records are damaged, and only they are left out.
- **A damaged chat or character.** Quilltap cannot read its title or name, so the list shows its ID, a long code. Its messages or memories, and other records that belong to it, are listed too, because the backup cannot hold them without it.
- **Files in the folder of a damaged project.** The backup cannot hold them without the project. **Replace Existing Data** leaves the files on your disk, but they no longer belong to a project.
- **An archived character bundle.** Quilltap could not read the file that holds what was packed away when you archived a character, or the small `bundle.json` note beside it. **Replace Existing Data** can delete that bundle if you untick **Leave any archived-character bundles on the shelf**. If the list says a restore does not remove the bundle, it stays on your disk either way.
- **A whole group**, such as "the tags" or "the messages of 2 chats". Quilltap could not read any of it at that moment.
- **Search data** or a **search entry**. You lose nothing you wrote. Quilltap can make this again from the rest.
- **An installed theme or plugin.** Its folder could not be copied. Restoring the backup does not remove the one you have installed.
- **A plugin configuration** or a **saved model of a provider**. Restoring the backup does not remove the ones you have here. On another computer you would enter the plugin's settings again, and fetch the provider's models again.

Keep your older backups. Apart from the last three kinds, do not restore this file with **Replace Existing Data** unless you can do without what the list names, because you would lose it. If you try, Quilltap lists it again and does not start until you tick the box that accepts the loss. **Import as New Data** never asks, because it deletes nothing.

Restart Quilltap and make another backup. If the list appears again, a record or a database file may be damaged. See the [Database Protection](database-protection.md) page.

**The dialog says wardrobe items from an older version are in no character's vault.**
Quilltap 4.7 moved wardrobe items into each character's vault. The items named here belong to a character that had no vault, or are ones Quilltap could not move, and the backup does not hold them. Your current data still does. Restart Quilltap, which tries again to move them, and make another backup. If the message comes back, do not restore the backup with **Replace Existing Data** unless you can do without these items.

**The backup is very large.**
Images and uploaded files make up most of the size. Try a compact backup, or delete files you no longer need.

**The restore failed or the file was refused.**
Check that the file is a Quilltap backup `.zip` and is not damaged or only partly downloaded. A file that Quilltap does not recognize as a backup is refused at the preview step. A `.qtap` file is a different thing. Use Import Data for that. If the restore itself failed, you can click **Start Restore** again without choosing the file again. Quilltap keeps the uploaded file for an hour after a failed try. If the message says "Upload not found or expired", click **Back** until you reach the first step, then click **Next** to send the file again.

**The message says a background task could not be stopped.**
Nothing has been deleted. Wait a minute and click **Start Restore** again. If the message comes back, restart Quilltap, then choose the file again.

**Characters or chats are missing after a restore.**
Look at the warnings in the restore summary. If a chat came back without all of its messages, the warnings name the chat. When the messages could not be written, one warning says how many are in. A message that is damaged in the backup, or whose ID is already in use, is left out by itself, and it gets a warning of its own without a count. A chat that was deleted while the restore was putting its messages in is not restored, and a warning names it. If you used **Import as New Data**, the items are added as new copies rather than replacing existing ones.

**Quilltap stops at a page titled "The Archive Has Gone Missing".**
The database file that holds your characters' profiles and your documents, `quilltap-mount-index.db`, is missing or empty. This happens when only some of the files in the `data/` folder were copied or put back. It can also happen after a restore that was interrupted in a version before 5.1. A restore that is interrupted in 5.1 or later does not lead to this page, unless the file is missing or has nothing in it: start Quilltap and run the restore again. A backup `.zip` cannot be restored from that page, because Quilltap has not started. Put the database files back by hand first: see "I see 'The Archive Has Gone Missing'" on the [Database Protection](database-protection.md) page. Then, if you were restoring a `.zip`, run the restore again.

**Models do not work after a restore.**
API keys are not in backups. Open your connection profiles and enter each key again.

**Search finds nothing in restored chats or memories.**
Re-indexing is probably still running. Open the Tasks Queue and wait for it to finish. A compact backup always needs this step. If the tasks there say **Waiting for an API key**, your embedding profile has no key yet. Add the key for its provider on the **API Keys** page, and the tasks start.

**A restored plugin is missing.**
Reinstall it from the Plugins page. Restores never install plugin code.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=backup-restore")`

## Related Pages

- [Database Protection](database-protection.md) — encryption, the key file and the automatic daily database copies
- [Import & Export Data](system-import-export.md) — move individual characters, chats and settings
- [Deleting Your Data](system-delete-data.md) — erase everything in an instance
- [Managing Tasks](system-tasks-queue.md) — watch re-indexing and other background jobs
- [Plugins](plugins.md) — reinstall plugins after a restore
- [System Tools](system-tools.md) — overview of the maintenance tools
