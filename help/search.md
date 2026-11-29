---
url: *
---

# Search Bar

> **[Open this page in Quilltap](/)**

The search bar at the top of Quilltap finds chats, characters, messages, documents, tags and memories from one place. When a Salon chat (Quilltap's chat screen) is open, it also searches inside that chat first and highlights your words in the transcript. Use it to find something you remember saying, jump to a character, or open a document without browsing.

## Start a search

- Click the search bar and type, or press **Cmd+K** (Mac) or **Ctrl+K** (Windows and Linux) from anywhere in Quilltap.
- Type at least 2 characters. Results appear after a short pause. Press **Enter** to search immediately.
- On a narrow screen (a phone, for example), the bar becomes a search icon. Tap it to open a full-screen search.
- Press **Escape** once to close the results, and again to clear the search. The **×** at the end of the bar clears it too.
- Use the arrow keys to move through results, and **Enter** to open one.

## What each category searches

| Category | What it matches |
|---|---|
| **Chats** | Chat titles. |
| **Characters** | Character names and descriptions. |
| **Messages** | The words of messages you and your characters wrote, in any chat. |
| **Documents** | Document names, folders and the text inside them, across your document stores. |
| **Tags** | Tag names. |
| **Memories** | The summaries of memories in every character's Commonplace Book (long-term memory). |

Search is not case-sensitive: "alice" finds "Alice". It matches words and phrases you type, not meanings. It finds "manifesto" but not "declaration of principles". Searching by meaning is something your characters do with their own tools; see [The Scriptorium](scriptorium.md).

## Read the results

The dropdown shows up to 20 results, grouped by category, with a count for each category. Results are ordered by how closely they match: a result whose whole text is exactly what you typed comes first, then results that contain your text as typed, then looser matches. Within each group the most recently updated comes first. Click a category's count to see everything in that category.

Choose **See all results →** to open the full search dialog. It has a chip for each category; click a chip to turn that category off or on, so you search only where you want. The dialog loads more results as you scroll.

Click a result to open it:

- A **Chat** or **Character** result opens that chat or character.
- A **Message** result opens the chat scrolled to that message, which flashes briefly. If you cannot see the message, it may be a whisper meant for other participants. The chat sidebar has a **Show all whispers** button.
- A **Memory** result opens the character's memories.
- A **Tag** result tries to open `/gallery?tag=` followed by the tag name. That page does not exist in this version, so a tag result is useful for confirming a tag's name but does not take you anywhere useful. To work with a tag, see [Tags](tags.md).
- A **Document** result opens the document in Document Mode (see below).

## Search inside the open chat

When a Salon chat is open, and in a split workspace the pane you touched last, the placeholder reads "Search this chat & all…" and the results come in two parts:

- **This conversation**: messages and announcements you can see in the open chat that contain your words, newest first, with who said it, when, and an excerpt. The dropdown lists the 5 newest and shows a count such as 5/12 when there are more; the full search dialog (**See all results →**) lists up to 50. A ×2 style count appears on a message that contains your words more than once.
- **Everywhere**: the normal search across all categories.

Choose a line under **This conversation** and the Salon scrolls to the top of that message and flashes it. A long message may need a little more scrolling to reach the passage. An announcement that is folded into a small chip is unfolded first.

While your words are in the search bar, every visible occurrence in the transcript is highlighted, including messages that scroll into view later and replies still being written. The query stays in the bar after you pick a match, so the next match is one click away. To remove the highlighting, press **Escape** twice or click the **×**.

Details:

- It searches only what you can see. Whispers hidden from you stay hidden, and a regenerated reply is searched in whichever version is showing.
- It searches the text as written, not the formatting. `fine morning` finds "a **fine** morning". It matches any run of letters, so `walk` also finds "sidewalk" here.
- Tool payloads are not searched.
- If a phrase is split across formatting, such as half of it in bold, it is listed but the highlight may not show on screen.
- In the full search dialog, **This conversation** is a chip of its own beside the categories. Turn it off to search only everywhere else.

## Open a document from search

Clicking a **Document** result opens it in Document Mode. Where it opens depends on what you are doing.

- **A chat is open:** the document opens in that chat, as if you had picked it from the composer's document picker. The Librarian (the system sender for Document Mode events) posts a note in the chat saying so, and your characters see your later saves.
- **No chat is open:** the document opens on its own, in standalone Document Mode. No chat is told about it.
- **Middle-click, or "open in new tab":** always the standalone route, whatever else is on screen.

## What the document search reaches

- Only documents in enabled document stores are searched, and only ones that can be opened and edited: Markdown, plain text, JSON and JSONL. PDFs, Word files, photographs and other binary files are not searched.
- A new file's text may not be searchable for a moment while it is being read.
- Character vaults are searched, but archived characters' vaults are not.
- Documents marked as hidden from characters (`character_read: false` in the file's frontmatter) are still found by you.
- Up to 100 document matches are returned.

## How message search treats your words

The Messages category uses a fast word index. It behaves in these ways:

- **Whole words and word beginnings.** `walk` finds "walking" and "walked" but not "sidewalk". Use the in-chat search if you need to find a fragment inside a word.
- **Accents and capitals are ignored.** `café` finds "cafe" and the reverse, in any alphabet.
- **Punctuation is ignored.** `Mr. Smith` and `Ms. Havisham (née Anybody)` work as you would expect.
- **A query made only of punctuation or single letters**, such as `C++`, is searched letter by letter instead. It is slower but exact.
- **Word order matters.** Two words are searched together, in the order you typed them.
- **Newest first**, up to 100 messages.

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
On macOS the shortcut is **Cmd+K**, not **Ctrl+K**.

**Clicking a message result did not highlight the right place.**
The highlight is on the top of the message. For a long message, scroll down to the passage.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/")`

## Related Pages

- [The Scriptorium](scriptorium.md) — document stores and searching by meaning
- [Tags](tags.md) — organizing and hiding characters with tags
- [Quick-Hide](quick-hide.md) — hiding tagged content
- [File Search Preview](file-search-preview.md) — searching files in the Files screen
