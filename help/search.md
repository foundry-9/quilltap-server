---
url: *
---

# Search Bar

> **[Open this page in Quilltap](/)**

The search bar at the top of Quilltap finds chats, characters, documents, tags, messages and memories from one place. When a Salon chat (Quilltap's chat screen) is open, it also searches inside that chat first and highlights your words in the transcript. Use it to find something you remember saying, jump to a character, or open a document without browsing.

## Start a search

- Click the search bar and type, or press **Cmd+K** (Mac) or **Ctrl+K** (Windows and Linux) from anywhere in Quilltap, even while you are typing in another field. The search bar shows the right one for your computer. On a Mac, Control+K is left alone, because in a text field it deletes to the end of the line.
- Type at least 2 characters. Results appear after a short pause.
- On a narrow screen (a phone, for example), the bar becomes a search icon. Tap it to open a full-screen search.
- Press **Escape** once to close the results, and again to clear the search. The **×** at the end of the bar clears it too.

## Use the keyboard

The search bar and the search dialog work the same way from the keyboard:

- **Down arrow** and **Up arrow** move the highlight through the results. Moving past the last result goes back to the first, and the reverse.
- **Home** and **End** jump to the first and last result while the results are showing.
- **Enter** opens the highlighted result, as a click would.
- **Enter** with nothing highlighted opens the first result, if the results for what you typed are already showing. If they are not showing yet, Enter searches right away instead of waiting for the pause.
- The highlight moves over every row you could click: matches in the open chat, results, and each category's **Show all** line.

The other keyboard shortcuts in Quilltap are listed in [Keyboard Shortcuts](keyboard-shortcuts.md).

## What each category searches

| Category | What it matches |
|---|---|
| **Chats** | Chat titles. |
| **Characters** | Character names and descriptions. |
| **Documents** | Document names, folders and the text inside them, across your document stores. |
| **Tags** | Tag names. |
| **Messages** | The words of messages you and your characters wrote, in any chat. |
| **Memories** | The summaries and the full text of memories in every character's Commonplace Book (long-term memory). |

Search is not case-sensitive: "alice" finds "Alice". It matches words and phrases you type, not meanings. It finds "manifesto" but not "declaration of principles". Searching by meaning is something your characters do with their own tools; see [Conversation Records and Search](scriptorium.md).

## Read the results

Results are grouped by category, always in the same order: **Chats**, **Characters**, **Documents**, **Tags**, **Messages**, **Memories**. Things you open by name come first, so a chat whose title matches is never pushed out of sight by dozens of memories that mention the same word. A category with no matches is left out. Each category's heading shows how many matches it has. A count such as `100+` means that more messages or documents match than the search reads: only the first 100 can be listed.

The dropdown shows up to 5 results in each category. When a category has more, its last line reads **Show all** with the count, for example **Show all 56 memories →**, or **Show the first 100 messages →** when more than 100 match. Choose it to open the search dialog with only that category.

Within a category, the best matches come first:

1. A name or title that is exactly what you typed.
2. A name or title that contains what you typed. For a document, this includes its folder.
3. Other text (a description, a message, a memory, the text inside a document) that contains what you typed.
4. A message that matched your words without containing them exactly as typed (for example, `cafe` finding "café"), or a memory that has your words in its full text but not in its summary. The result shows the summary, so your words may not appear in it.

Results that match equally well are listed newest first.

Chat and message results also name the characters in the chat, for example "with Alice, Bram". Characters who have been removed from the chat are not named.

## Use the full search dialog

Choose **See all results →** at the bottom of the dropdown to open the full search dialog. It shows up to 5 results in each category, with the same **Show all** lines.

The dialog has a chip for each category. A chip that is on shows how many matches its category has. Click a chip to turn that category off or on, so you search only where you want. When only one category is on, the dialog lists its results, 20 at a time, and loads more as you scroll. The end of the list says whether that was all of them. Choosing a **Show all** line turns on only that category and turns off **This conversation**.

Click a result to open it:

- A **Chat** or **Character** result opens that chat or character.
- A **Message** result opens the chat scrolled to that message, which flashes briefly. If you cannot see the message, it may be a whisper meant for other participants. The chat sidebar has a **Show all whispers** button.
- A **Memory** result opens the character's memories.
- A **Tag** result opens the **Tags** card in Settings, where you can change how the tag looks or hide it. The result also shows how many characters and chats carry the tag.
- A **Document** result opens the document in Document Mode (see below).

## Search inside the open chat

When a Salon chat is open, and in a split workspace the pane you touched last, the placeholder reads "Search this chat & all…" and the results come in two parts:

- **This conversation**: messages and announcements you can see in the open chat that contain your words, newest first, with who said it, when, and an excerpt. The dropdown lists the 5 newest and shows a count such as 5/12 when there are more; the full search dialog (**See all results →**) lists up to 50. A ×2 style count appears on a message that contains your words more than once.
- **Everywhere**: the normal search across all categories.

Choose a line under **This conversation** and the Salon scrolls to the top of that message and flashes it. A long message may need a little more scrolling to reach the passage. An announcement that is folded into a small chip is unfolded first.

While your words are in the search bar, every visible occurrence in the transcript is highlighted, including messages that scroll into view later and replies still being written. The query stays in the bar after you pick a match, so the next match is one click away. To remove the highlighting, press **Escape** twice or click the **×**.

Details:

- It searches only what you can see. Whispers hidden from you stay hidden, and a regenerated reply is searched in whichever version is showing.
- It searches the text as written, not the formatting. `fine morning` finds "a **fine** morning". Underscores and asterisks that are part of the text, as in `config_path`, `_id`, `5*3` or `2 * 3`, are found too, and so is everything inside code. An underscore or asterisk counts as formatting only when it has a matching partner.
- If you type a query with formatting marks around it, such as `__init__` or `*fine*`, the search first looks for exactly that text. If no message shows it that way, it looks for the words without the marks (`init`, `fine`).
- It matches any run of letters, so `walk` also finds "sidewalk" here.
- Tool payloads are not searched.
- If a phrase is split across formatting, such as half of it in bold, it is listed but the highlight may not show on screen.
- In the full search dialog, **This conversation** is a chip of its own beside the categories. Turn it off to search only everywhere else.

## Open a document from search

Clicking a **Document** result opens it in Document Mode. Where it opens depends on what you are doing.

- **A chat is open:** the document opens in that chat, as if you had picked it from the composer's document picker. The Librarian (the system sender for Document Mode events) posts a note in the chat saying so, and your characters see your later saves.
- **No chat is open:** the document opens on its own, in standalone Document Mode. No chat is told about it.
- **Middle-click, or "open in new tab":** always the standalone route, whatever else is on screen.

## What the document search reaches

- Documents in frozen document stores are searched too. A store that came from an import and points at a folder is searched once you unfreeze it and it has been scanned. Search can return a file that was deleted, renamed or replaced on disk while its store was frozen, with its old text.
- Only documents that can be opened and edited are searched: Markdown, plain text, JSON and JSONL. PDFs, Word files, photographs and other binary files are not searched.
- A new file's text may not be searchable for a moment while it is being read.
- Character vaults (the document store Quilltap keeps for each character) are searched, but archived characters' vaults are not.
- Documents marked as hidden from characters (`character_read: false` in the file's frontmatter) are still found by you.
- Up to 100 documents are listed. When more match, the count reads `100+`; type more words to narrow the search.
- If Quilltap cannot read a store, or cannot tell which character vaults belong to archived characters, a line under the results says what was not searched. The document you want may be there. Quilltap's log has the reason.

## How message search treats your words

The Messages category uses a fast word index. It behaves in these ways:

- **Whole words and word beginnings.** `walk` finds "walking" and "walked" but not "sidewalk". Use the in-chat search if you need to find a fragment inside a word.
- **Accents and capitals are ignored.** `café` finds "cafe" and the reverse, in any alphabet.
- **Punctuation is ignored.** `Mr. Smith` and `Ms. Havisham (née Anybody)` work as you would expect.
- **A query made only of punctuation or single letters**, such as `C++`, is searched letter by letter instead. It is slower but exact.
- **Word order matters.** Two words are searched together, in the order you typed them.
- **The newest 100 matches** are listed. When more match, the count reads `100+`; type more words to narrow the search.

Only what was said is indexed: your messages and your characters' messages. Announcements, system events, tool results and the Staff's own notes (including the whispered reminders from the Commonplace Book) are not.

## Limits

- At least 2 characters are required.
- You see only your own content. Quilltap has one user per instance.
- Calliope's theme-editing conversations are not listed as chats or messages.
- Tag search finds tags by name. It does not list the characters or chats that carry the tag. To see the tags on a character, open the character's page; see [Tags](tags.md).
- A very large document store can take a moment to search.

## Common questions

**I know I wrote it, but Messages does not find it.**
Check that you typed whole words or the start of a word. Check that the text was spoken in a chat rather than posted as an announcement. If the message sits in a chat that is open, try the in-chat search, which matches any run of letters.

**A document I just added does not appear.**
It may still be being read, or it may be a file type that is not searched (PDF, image, Word). Convert it to Markdown or plain text, or add it to a document store as text.

**A character's document does not appear.**
Documents in the vault of an archived character are not searched.

**The shortcut does nothing on my Mac.**
On macOS the shortcut is **Cmd+K**, not **Ctrl+K**. It also waits while a dialog is open; close the dialog first.

**I searched for a word and the chat I wanted is not in the list.**
Look under **Chats**, the first category. Only chat titles are searched there. If the word is in the chat's messages but not its title, look under **Messages**, and choose **Show all** (or **Show the first 100**) if the message is not among the first 5.

**Clicking a message result did not highlight the right place.**
The highlight is on the top of the message. For a long message, scroll down to the passage.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/")`

## Related Pages

- [Conversation Records and Search](scriptorium.md) — conversation records and searching by meaning
- [The Scriptorium: Document Stores](mount-points.md) — document stores
- [Tags](tags.md) — organizing and hiding characters with tags
- [Quick-Hide](quick-hide.md) — hiding tagged content
- [File Search Preview](file-search-preview.md) — searching files in the Files screen
- [Keyboard Shortcuts](keyboard-shortcuts.md) — every shortcut in one list
