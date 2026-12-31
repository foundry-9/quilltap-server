---
url: /search-replace
---

# Search & Replace

> **[Open this page in Quilltap](/search-replace)**

**Search & Replace** changes a word or phrase everywhere in Quilltap at once: in what was said in every chat, in your characters' memories, in the characters themselves, and in your documents. Use it to rename a person, a place or a thing that you have been writing about for a long time. It first shows you what it would change, lets you switch kinds of record on or off, and only then rewrites anything.

To open it, open **Library** and choose **Search & Replace**. It opens as a tab.

A replace cannot be undone. Make a backup first if the change is large. See [Backup & Restore](system-backup-restore.md).

## Search first to see what would change

1. In **Find**, type the word or phrase to look for.
2. In **Replace with**, type what should stand in its place. Leave it empty to delete the term.
3. Leave **Match case** and **Whole words only** ticked unless you need a looser match. "How matching works" below explains both.
4. Click **Search**, or press **Enter**.

Nothing is changed by a search. Each kind of record in the **The Shelves** card now shows what was found, for example "12 messages · 31 occurrences", or **Nothing found**. Click **Show samples** under a row to see a few of the places, each with the line as it is now and the line as it would become.

The search always covers every kind of record, so you can switch rows on and off afterwards without searching again. If you change **Find**, **Replace with** or either checkbox, the results are cleared and you must click **Search** again.

A search across a large instance can take several seconds.

## Choose which kinds of record to change

Every row in **The Shelves** has a checkbox, and all of them start ticked. Untick a row to leave that kind of record alone. **Select all** and **Select none** change every row at once.

| Row | What it covers |
|---|---|
| **Messages** | What you and your characters said in every chat, including alternate replies. |
| **Staff announcements** | System messages in chats, such as the Host's arrivals and departures and the Librarian's summaries. |
| **Conversation titles** | The titles of your chats. |
| **Running summaries** | The summary Quilltap keeps of each long chat, and the copy of it in each participant's vault (a character's own document store). |
| **Memories** | Every character's Commonplace Book (long-term memory): each memory's text, its summary and its keywords. The markers Quilltap adds to keywords, `from a stretch` and `automatic episode`, are never changed or counted. |
| **Characters** | Names, aliases, titles, identity, description, manifesto, personality, first message, example dialogues, physical description, system prompts and scenarios. |
| **Groups** | Group names, descriptions and instructions. |
| **Projects** | Project names, descriptions and instructions. |
| **Documents** | Text documents in every document store in the Scriptorium that is not frozen (Quilltap's document stores), including project files. |
| **Scenarios** | General, project and group scenarios. A character's own scenarios are part of **Characters**. |
| **Letters** | Mail in your characters' mailboxes. |
| **The Atlas**, **Wardrobe**, **Inventory**, **Disguises** | The files that hold those items. |

The line under the list says what a replace would do with the rows that are ticked, for example "31 occurrences in 12 records across 2 classes."

## Run the replace

1. Click **Replace…**.
2. Read the confirmation. It says how many occurrences in how many records will be rewritten.
3. Click **Replace all**. **Cancel** is selected when the confirmation opens, so pressing Enter cancels.

A progress bar shows which kind of record is being rewritten and how far along it is. The inputs and checkboxes are locked until the replace finishes. Only one replace can run at a time.

### Stop a replace

Click **Stop** under the progress bar. The replace finishes the record it is working on (for messages, the chat it is working on) and then stops. Records it already rewrote stay rewritten, and the rest are left as they were. The Ledger then says the replace was stopped. If the request to stop does not get through, a message says so and you can click **Stop** again. A kind of record it never reached shows "Not started", and one it stopped part-way through shows "Stopped part-way". To finish the job later, search again: only the records that still match are found.

### If you close or reload the page

The replace runs on the server, not in the browser tab, so closing or reloading the page does not stop it. When you open Search & Replace again while it is still running, the page shows it: the **Find** and **Replace with** boxes show its terms, the progress bar picks up where it is, and **Stop** works. When it finishes, The Ledger appears as usual. This also works from another browser tab.

While a replace from this page is running, the **Replace** tool in a chat's sidebar and a character's **Rename / Replace** are refused with a message saying so, because both would change the same chats and memories. The same is true the other way round: this page cannot start a replace while one of those is running.

When it finishes, the **The Ledger** card lists each kind of record with how many records changed, how many were re-embedded or queued for re-embedding, and any errors. Click **Show errors** to read them. A record that fails is skipped and the rest continue, so a replace can finish with some records unchanged. Click **Start again** to clear the page.

Chats that are open in other tabs update by themselves.

## What happens to embeddings

An embedding is a numeric fingerprint of a piece of text. Quilltap uses embeddings to find text by meaning, for example when a character recalls a memory or searches a document. When text changes, its embedding has to be made again, or those searches would still describe the old wording. Search & Replace does this for you. Each row has a badge that says how:

- **Re-embeds at once** (Memories). Each memory is embedded again before it is saved. If the embedding cannot be made, that memory is left exactly as it was and is listed as an error.
- **Re-embedding queued** (most rows). The rewritten text is saved at once, and the new embeddings are made by background jobs afterwards. For messages, Quilltap queues a fresh copy of each changed chat for its searchable archive, and a chat counts once even when both of its message rows changed. A document set to `embed: false`, or anything in a `Disguises/` folder, is rewritten but not counted as queued, because it is never embedded. You can watch the jobs in the Tasks Queue card. See [Managing Tasks](system-tasks-queue.md).
- **No embeddings**. Nothing is embedded for this kind of record, so there is nothing to redo.

Embedding uses your embedding profile. If that profile calls a paid provider, re-embedding a large number of memories and documents costs money. See [Embedding Profiles](embedding-profiles.md).

Until the queued jobs finish, a search by meaning may still find a record by its old wording. The search bar matches words, not meanings, and finds the new text almost at once.

## How matching works

- The text in **Find** is matched exactly as typed. It is not a pattern, and characters such as `.` and `*` have no special meaning.
- **Match case** (on by default): "Rose" does not match "rose". Untick it to match any capitalization. The replacement is always written exactly as you typed it.
- **Whole words only** (on by default): "Al" does not match "Also" or "Malory", but still matches "Al's". Untick it to match inside longer words.
- In a Markdown document that starts with front matter (a block of settings between `---` lines), only the values are changed, never the names of the settings. The same is true of JSON files: values change, keys do not.
- A value that is an ID is never changed.
- In front matter, a few settings that Quilltap reads as fixed choices or as links to other files are never changed: a Wardrobe item's `types` and `componentItems`, an Inventory item's `kind`, and any `id`. Replacing "top" does not change a garment's type from `top`.

## What Search & Replace does not change

- File and folder names, and the names of document stores. Rename those in the Scriptorium.
- Records of tool calls in a chat, and the scenario text a chat was started with.
- Archived characters, their vaults and their memories.
- Document stores that are frozen, and a store that is being converted.
- Uploaded files such as PDFs and Word documents, and picture captions.
- Text files in a photo album: the `photos/` folder of a character's vault, a project's or group's store, or Quilltap General. When `photos` is a symbolic link, the folder it leads to is left alone as well. If Quilltap cannot read where the link leads, it leaves the whole store alone and says so.
- Custom tool definitions, theme drafts, roleplay templates, prompt templates and tags.
- Calliope's theme conversations.
- LLM logs.

## If something goes wrong

**Replace… is greyed out.** Run a search first. The button is also unavailable when the ticked rows hold no matches, and after you change **Find**, **Replace with** or a checkbox, until you search again.

**"Another replacement was already under way, so yours was not started."** Another replace, started in another tab or before the page was reloaded, has not finished. Nothing from yours was written. The page switches to the running replace, shows its terms and progress, and lets you stop it. When it finishes, search again.

**A row says "This class could not be searched" or "This class could not be rewritten".** Quilltap could not read that class's records (for example, the database was busy), so nothing in it was counted or changed. Before, this could look like "nothing found" or "0 changed". Search or replace again.

**"…could not be read and were not searched", or a project or group whose "store could not be read".** That project's or group's document store could not be read, so its name, description and instructions were left unchanged. Check the store in the Scriptorium, then run the replace again.

**"A search and replace in one chat or character is still running."** The **Replace** tool in a chat's sidebar or a character's **Rename / Replace** is working. Wait for it to finish, then search again.

**A memory "could not be embedded".** The embedding provider did not answer for that memory, so it was left unchanged. After five such failures in a row, Quilltap stops rewriting memories and says how many it did not attempt. Check your embedding profile, then run the same search and replace again. Records already changed no longer match, so only the rest are done.

**A memory "kept changing while it was being saved".** If you or a character edits a memory while Search & Replace is embedding it, Quilltap starts again from the edited text, so the edit is kept. If the memory changes three times in a row, it is left unchanged and listed as an error. Run the same search and replace again.

**A document "changed while the replace was running".** Something else saved that document during the replace, such as you in Document Mode or a character using a document tool, so it was left alone rather than overwriting that save. Run the search again to pick it up.

**"…could not be read as the JSON its name says it is".** A `.json` file holds the term but is not valid JSON. It is skipped. Fix the file in the Scriptorium, or change it by hand.

**"Some records may already have been rewritten".** The replace stopped with an error part-way, or the page lost touch with it and could not read how it ended. Records changed before that point stay changed. Search again: what is left still matches, and you can replace it.

**"…not saved as UTF-8 text and was left alone".** UTF-8 is the usual way of saving text with accents and symbols. The file on disk was saved in an older encoding, so writing it back would damage the characters that Quilltap could not read. Open the file in the program it came from, save it as UTF-8 and run the search again.

**A store "was left alone: it is being converted".** Wait for the conversion to finish and run the replace again.

**A character still uses the old name in a chat.** Check that **Messages**, **Staff announcements**, **Running summaries** and **Memories** were all ticked. A model reads all of them. Also check the chat's own scenario, which this tool does not change.

**The replacement contains the search text.** Replacing "Rose" with "Rosemary" is fine once. If you run the same replace a second time, every "Rosemary" becomes "Rosemarymary" unless **Whole words only** is ticked.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/search-replace")`

## Related Pages

- [Editing Characters](character-editing.md) — rename one character and everything about them from the character's own page
- [Message Actions](chat-message-actions.md) — search and replace inside one chat
- [Search Bar](search.md) — find text without changing it
- [Backup & Restore](system-backup-restore.md) — make a backup before a large replace
- [Managing Tasks](system-tasks-queue.md) — watch the re-embedding jobs
- [Embedding Profiles](embedding-profiles.md) — the model that makes embeddings
- [The Scriptorium](mount-points.md) — your document stores
