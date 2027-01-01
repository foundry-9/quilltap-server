---
url: /scriptorium
---

# Conversation Records and Search

> **[Open this page in Quilltap](/scriptorium)**

Quilltap keeps a searchable record of every conversation, so you and your characters can find what was said long after a chat has scrolled away. This page covers that record, the `search` tool characters use across memories, conversations and documents, and the document desk beside a chat (Document Mode). Document stores (collections of files that characters can read and search) and the Scriptorium (the screen that lists them) are described in [The Scriptorium: Document Stores](mount-points.md).

You do not need to set anything up. Quilltap records and indexes conversations automatically. The indexing needs an embedding profile, which tells Quilltap which model turns text into searchable numbers (see [Embedding Profiles](embedding-profiles.md)).

## How a conversation is recorded

After each turn, Quilltap renders the conversation as a clean Markdown document and files it for searching. When a character replies through [the Courier](the-courier.md), this happens when you paste in the reply or cancel the turn. It also happens after you edit, regenerate, delete or re-attribute a message, so a search finds the current text. This happens in the background and may take a moment. Rendering is deterministic: the same conversation always produces the same document. Quilltap does not keep a second copy of the text. Whenever a full document is needed, it writes one out fresh from the conversation.

The rendered document begins with a header listing the conversation's title, creation date, participants and basic statistics.

### Message numbers

Every message gets a number, starting at 0, in the order it was posted. Tools and annotations refer to messages by this number.

### Interchanges

Messages are grouped into interchanges. An interchange is one turn of conversation: something you say plus the full chain of replies that follows it. In a chat with several characters, one interchange holds all of their replies to your prompt.

### Searchable chunks

Each interchange is stored as a searchable chunk with an embedding. This lets a character find a past discussion by meaning, not just by keyword. Every conversation is indexed, however old, so a chat you have not opened in a year is as easy to find as one from this morning.

A long interchange is split into several chunks at message boundaries, so each one fits what the embedding model can read. A chat where only characters speak is one long interchange, and it is split the same way. Text that uses more of the model's room per character, such as Chinese or Japanese, tables of figures, or code, is split into smaller chunks. A chunk made up only of whispers is not stored, because whispers are never part of a chunk's embedding. The same goes for lines written after a character read a document marked `embed: false`; see [Document Stores](mount-points.md).

## The search index badge

Each conversation card in the Salon's chat list, and on a character's **Conversations** tab, has a small document badge. Hover over it for a tooltip that starts with "Search index:" and gives details:

- **Green**: the conversation is transcribed and indexed, and every word is findable.
- **Amber**: the conversation is transcribed, but indexing is still in progress. It also shows when Quilltap is waiting for an embedding provider that is not responding.
- **Red**: the conversation has not been transcribed yet.

Click the badge to render and index the conversation again from the start. To do this for all of a character's chats at once, use **Refresh Conversation Archive** on the character's **Conversations** list. You rarely need to. Quilltap checks every conversation at startup and again once a day, and finishes whatever was left undone. That includes conversations indexed by an older version as one oversized chunk, which are split again so they can be searched.

## Tools characters use

Characters call these tools on their own during a chat. You do not call them yourself. Tools must be enabled for the chat; see [Using Tools in Chat](tools-usage.md).

### read_conversation

Reads the rendered Markdown of a conversation. With no `conversationId` it reads the current chat. With a `conversationId` (for example, one found by the `search` tool) it reads any conversation in your archive. The `interchange_start` and `interchange_end` parameters read only a slice of a long conversation. Annotations (below) are included unless the character sets `exclude_annotations` to true.

The `scene` parameter takes the id of a closed scene, which a memory written by [Closing a Scene](scene-closing.md) shows beside it. It reads just that scene's part of the conversation, and it works only for a character who took part in that chat.

A character reads a conversation the way it heard it. Whispers (private messages sent to particular characters) that it neither sent nor received are left out, including the private notes the Commonplace Book (character memory) gives other characters. A character who joined the chat, or came back to it, without **Include chat history in context** reads it only from that point, apart from established facts. Messages and interchanges keep their numbers, so the numbers can start late or skip where something was left out, and the interchange number in a `search` result is the one to ask `read_conversation` for. The `search` tool follows the same rule.

### upsert_annotation

A character can attach a short note (up to 2,000 characters) to a message, identified by its message number. Each character has at most one annotation per message. Calling `upsert_annotation` again on the same message replaces the earlier note. A character cannot remove a note, only replace it. Annotations appear in the rendered document as fenced blocks that name the character who wrote them.

A note carries the name its writer was using at the time. If the character was wearing a [disguise](disguises.md), that is the disguise's name. The writer can still replace the note after putting on, changing or taking off a disguise, and the note keeps the name it was first written under. If two characters wear the same disguise in turn, each has its own note under the disguise's name, and neither can replace the other's.

Quilltap records which character wrote each note, not just the name on it. If two characters in a chat have exactly the same name, each can leave its own note on the same message, and each can replace only its own. The rendered document then shows two notes with the same name, the older one first. Renaming a character does not change who its notes belong to: they keep the old name, and only that character can replace them. A note also stays after its writer leaves the chat.

Notes written before version 5.0.3 recorded only a name. When you update, Quilltap adds the writer to an older note if only one character had been in the chat by then. For any other older note it goes by the name. If more than one character was using that name when the note was written, Quilltap cannot tell which of them wrote it, and none of them can replace it. A character who cannot replace such a note also cannot leave its own on that message while using the same name.

### search

`search` looks across several kinds of material at once and returns one ranked list:

- **memories**: the character's own Commonplace Book (their long-term memory).
- **conversations**: rendered past chats.
- **documents**: every file in the document stores the character can reach.
- **knowledge**: only files inside a `Knowledge/` folder in those same stores.

Each result says where it came from: the memory summary, the conversation title and interchange number, or the file path and store name. A character can pass `sources` to limit the kinds searched. If it omits `sources`, all four are searched. When it gives a date range (`since` or `until`) without `sources`, only memories and conversations are searched, because documents have no dates. Other parameters are `limit` (default 10, at most 20), `minImportance` for memories and `aboutCharacter`.

### Choosing a scope

The `scope` parameter decides which stores the `documents` and `knowledge` sources search. It does not affect memories or conversations.

- **`all`** (the default): the character's own vault (the document store Quilltap keeps for that character), the stores of the groups the character belongs to, every store linked to the chat's project, and Quilltap General.
- **`project`**: only the stores linked to the chat's project. It returns nothing if the chat has no project.
- **`character`**: only the character's own vault.
- **`group`**: only the stores of the groups the character belongs to. It returns nothing if the character is in no group.

### Knowledge folders

A folder named `Knowledge` (capitals do not matter) is treated specially. The `knowledge` source searches it at four levels, and each result is labeled with its level (character, group, project or global):

- **Character**: the `Knowledge` folder in the character's own vault. Good for research notes and private reference.
- **Group**: the folder in the stores of the character's groups.
- **Project**: the folder in every store linked to the chat's project. Good for a lore bible or campaign rules.
- **General** (labeled global): the folder in Quilltap General, available to every character in every chat. Good for a house style guide or a master glossary.

When ranking, a match in the character's own vault beats the same match in a project store, which beats the same match in Quilltap General. If the query has no literal match anywhere, ranking uses meaning alone.

Knowledge files may be Markdown, plain text, PDF or Word files. Markdown files may carry frontmatter such as `tags:` to help retrieval.

Quilltap also searches Knowledge folders on every turn, without the character asking, and quietly supplies the best matches to the responding character. A short file (up to about 500 tokens) arrives in full. A longer file arrives as a pointer that shows the `doc_read_file` call the character can use to read the rest.

### Who sees the results

The results of `search` and `read_conversation` are always private to the character that called them. You see them in the Salon, but other characters in the chat do not get them in their context. A character can still quote what it found in its own reply. The **Shared Vaults** switch does not change this. See [Shared Character Vaults](shared-character-vaults.md).

## Conversation summaries in character vaults

Quilltap keeps a running summary of each conversation. Whenever the summary is updated, a copy is saved in the vault of every character in the chat, in a folder named `Conversation Summaries`. Quilltap creates the folder when it is first needed. A character who joined without **Include chat history in context** gets no copy if the summary covers anything said before they joined. See [Chat Sidebar](chat-participants.md).

Each file starts with frontmatter that records the conversation's ID, its cast, the number of messages (only real messages from you and the characters, not announcements or whispers) and the times of the first and last messages. Because the ID is stored, each update replaces the earlier copy even if you renamed the conversation, so you do not collect stale duplicates. If you delete a conversation, its summary is removed from every vault. The copies are also removed when you edit, delete, regenerate or re-attribute a message that the summary covers, because Quilltap then discards the summary. New copies are saved when the conversation goes on and is next summarized.

These files are indexed like the rest of a vault, so a character can recall the gist of a finished conversation without rereading it.

## The document desk (Document Mode)

Document Mode puts a document beside the conversation so you and a character can work on it together. The Librarian is the Quilltap announcer for this feature. When a document is opened, saved, renamed or deleted, the Librarian posts a short system message in the chat so that everyone knows. If the document is in a character's private vault, only that character and you are told, unless the chat [shares its vaults](shared-character-vaults.md). If a character did it with a `doc_*` tool, the message names the character. These messages do not take your turn.

Details of the tools characters use here are in [Document Editing Tools](document-editing-tools.md). The two ways in are:

- In a chat, use the **Open document** button in the composer's toolbar (behind the **Tools** button when the chat is narrow, as on a phone), or press Cmd+Shift+D (Mac) or Ctrl+Shift+D (Windows and Linux) when no document is open.
- With no chat at all, open **Library** and choose **Open Document…**. The same dialog and editor open, with no chat attached and no announcements. See [The Tabbed Workspace](tabbed-workspace.md).

### The Open Document picker

The picker has two columns. On the left are:

- **New blank document**.
- **Project library**: the chat's project store. It appears only when the chat belongs to a project.
- **General library**: Quilltap General.
- **Recent**: the ten most recently opened documents, starting with those from this chat and then those from other chats.

On the right are your stores, grouped into three folding sections: **Character Vaults** (the characters in this chat), **Database-backed document stores** and **Filesystem-backed document stores**. By default you see only stores this chat can reach. Tick **Look everywhere** to see every store, including every character's vault. Choose a store to browse it, and use **Back** to return.

The store browser is the same one the Scriptorium page uses, including search, folder rows and the ⋮ menu on every file (see [The Scriptorium: Document Stores](mount-points.md)). **Upload here** adds a file to the folder you are viewing. **New document here** creates a blank file named `Untitled Document.md` in that folder, or `Untitled Document 2.md` and so on if the name is taken. It is saved right away, so you can rename it from the editor's title bar.

### Editing

Markdown files open in a rich-text editor, and you can switch to the raw source. A backslash escape such as `\*` and a numeric character reference such as `&#169;` are shown as the character they stand for, and are saved as they were written unless you change that character. If a Markdown file starts with YAML frontmatter, rich mode shows it as a read-only **Document Info** table, and source mode shows the raw `---` block, which you can edit. JSON and CSS files open in a code editor with syntax colors and line numbers. In it, Tab indents and Shift+Tab outdents; to leave the editor with the keyboard, press Escape and then Tab. A JSON or CSS file longer than 100,000 characters opens in the plain text box instead. Any other text file opens in a plain text box, so it is not reformatted. While a character is editing the page, the editor is read-only. When the character's changes land, the text is replaced under you and your place is kept where possible.

In rich mode, press Tab inside a list to nest an item under the one above, and Shift+Tab to lift it back out. The formatting bar has buttons for the same. Elsewhere in the editor, Tab moves focus as usual. In a table cell, press Shift+Enter to start a new line. It is saved as `<br>`, because each row of a Markdown table has to stay on one line. The document keeps whatever indentation it already used.

Your changes are saved automatically, 30 seconds after you stop typing, and right away when you click outside the editor, close the tab or window, or switch to another app on a phone or tablet. If a save is refused, a notice explains why and your text stays in the pane until a save succeeds.

If the file was changed somewhere else while you had unsaved edits (for example, a character edited it, or it is open in another window), Quilltap does not overwrite either version. A notice appears above the text, the status bar reads **Changed elsewhere**, and nothing more is saved until you choose:

- **Keep mine, replace theirs** saves your version over the other one.
- **Take theirs, discard mine** shows the other version and drops your edits.
- **Keep both** saves your version as a new file beside the original, such as `notes (my copy).md`, and then shows the other version.

Until you choose, Quilltap will not close or rename the document, and will not close the chat it belongs to.

### Reading a Markdown document

To see a Markdown document as a reader would, click **Read** (the eye) at the right end of the formatting bar, beside the source button. The document appears formatted and read-only, the way the file preview in the Scriptorium shows it. Diagram blocks are drawn as pictures (see [Diagrams](diagrams.md)), and math is shown as formulas. Click **Read** again to go back to the editor, or click the source button to go straight to the raw Markdown. **Read** and source view cannot both be on.

- Quilltap saves your pending edits before it switches to the reading view.
- The formatting buttons are greyed out while you read.
- If a character edits the document while you are reading, the change appears in place.
- If a character points to a passage with `doc_focus` while you are reading, the editor shows it when you go back. Source view works the same way.
- Links to other files (`[[wikilinks]]` and relative links) are shown, but do not open anything from the reading view. Open the file from the store browser instead.
- Links to web pages and email addresses open in a new tab, so the document stays open.
- Quilltap does not remember the choice. A document always opens in the editor.

### Rename and delete

To rename a document, click its title at the top of the editor, type a new name and press Enter. The file is renamed in place. If you leave off the extension, the old one is added back. Path separators and `..` are refused. Quilltap saves any pending edits first. If that save fails, the rename waits and a notice appears.

To delete a document, click the trash can button next to **Close**, then confirm. This deletes the file from its store and cannot be undone. The Librarian announces it in the chat.

### Diagram files

A diagram file (`.mmd`, `.mermaid`, `.dot`, `.gv` or `.svg`) opens with its drawing at the top of the pane and its code below. Edit the code and the drawing updates a moment after you stop typing. Edits save the same way as for any other document. See [Diagrams](diagrams.md).

### Images, PDFs and Word documents

You can open an image, a PDF, a Word document or any other non-text file from a store. It appears in the pane as read-only, with a banner saying so, and the header offers **Download** and **Close**. Where your system can share files, the header also has a Share button, both here and on a text document you are editing; see [Sharing a File or Picture](sharing.md). Images show as themselves, PDFs page by page and Word files as a reading copy.

The Librarian announces the opening, but the file's contents are not sent to characters. A character reads a PDF or Word file's text itself with `doc_read_file`. To show a character a picture, attach it as described below.

## Showing a file to a character

To draw a character's attention to a file, such as a reference picture or a chapter, use the **Attach file from library** button in the composer's button gutter. Choose a source (General, a gallery, a project, a group store or another store), browse to the file and select it. The Librarian posts a message saying the file is on the table, and the file travels with that message so the next character to speak sees it.

- For an image, a vision-capable model receives the image itself. The message also contains a written description, so models without vision still know what is shown. The first time an image is attached, Quilltap creates the description with your image description profile and saves it with the file, which is a call to that profile's model and may cost money. To choose the profile, open **Settings**, go to the **Images** group and use the **Image Description** card (see [Chat Settings: AI Services](chat-settings-ai-services.md)). Later attachments reuse the saved description at no cost.
- For a text file in a database-backed store (Markdown, plain text, JSON and the other text kinds), the full text is included.
- The file is read fresh on each turn, so edits you make in Document Mode after attaching are seen the next time a character responds.

## If something goes wrong

**The badge is red or amber for a long time.** Amber usually means embedding is not finishing. Check that you have an embedding profile and that its provider is reachable. Click the badge to retry. See [Embedding Profiles](embedding-profiles.md).

**A character cannot find an old conversation with `search`.** Check that the conversation's badge is green. Also check that the search used a `sources` list that includes `conversations`. A date range limits the search to memories and conversations.

**`search` finds nothing in my documents.** The `scope` may be too narrow. A `project` scope returns nothing in a chat with no project. Also check that the store is not an imported folder store that is still waiting to be unfrozen, and that the file does not have `character_read: false` or `embed: false` in its frontmatter (see [The Scriptorium: Document Stores](mount-points.md)).

**My save was refused in Document Mode.** Another change reached the file first. Read the notice, copy any text you want to keep and reopen the document.

**Other characters did not see a search result.** This is by design. Results of `search` and `read_conversation` are private to the character that called them.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/scriptorium")`

## Related Pages

- [The Scriptorium: Document Stores](mount-points.md) — add and manage document stores
- [Shared Character Vaults](shared-character-vaults.md) — let characters read each other's vaults
- [Document Editing Tools](document-editing-tools.md) — the `doc_*` tools
- [Chat Settings](chat-settings.md)
- [Using Tools in Chat](tools-usage.md)
- [Embedding Profiles](embedding-profiles.md)
- [The Tabbed Workspace](tabbed-workspace.md)
- [Keeping a Store and a Directory in Step](cli-sync.md)
