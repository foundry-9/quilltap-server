---
url: /files
---

# Using Files with AI

> **[Open this page in Quilltap](/files)**

Characters in Quilltap can read, search, create and edit your files during a chat. This page explains which files a character can reach, what it can do with them, and what to check when it says it cannot find something.

There are two separate things to keep in mind:

- **Attaching a file to a message** puts that file in front of the characters in the chat. This works in any chat.
- **Document tools** let a character browse and edit files by itself, without you attaching anything. A tool is something a model can call to do a job, such as "read this file". These tools are offered only in a chat that belongs to a project that has a linked document store.

## Attaching a File to a Message

Use the paperclip (**Attach file**) in the composer to upload from your computer. Use **Attach file from library** to pick a file Quilltap already holds. Both are buttons in the composer's button column. You can also paste or drop a picture.

Quilltap does not send your message while a file is still uploading. The **Attach file** icon spins and **Send** is dimmed until the upload ends. If you press **Enter** before then, you see "One moment — your attachment is still in transit. Send again once it arrives." and your text stays in the composer. When the upload ends, send again.

What the model receives depends on the file and on the model:

- **Images** go straight to a model that accepts images. If the chat's model cannot see images (a connection profile without **Supports image attachments**, or a provider that cannot carry pictures), Quilltap asks a separate model that can see to describe the picture, and sends the description in place of the picture. To choose that describing model, open **Settings**, go to the **Images** group and find the **Image Description** card. If you leave it on automatic, Quilltap uses any connection profile that can receive images, cheaper ones first. If no such profile exists, the picture cannot be described and the model does not receive it. See [Chat Settings: AI Services](chat-settings-ai-services.md).
- **Every image you attach to a chat is also described once, in the background, right after it uploads**, whatever model the chat uses. This takes one call to the describing model (5 to 15 seconds, and it may cost tokens on a paid provider). The description is saved with the file, so it is reused instead of asked for again, and it makes the picture findable by search. You can read or change it with **Edit description…** in the file browser.
- **An `.svg` file** of up to 1 MB that is ordinary text is sent to every model as its code, not as a picture. It is still described once in the background, but the description is only saved with the file. It is not added to the search index. See the SVG Files section of [Diagrams](diagrams.md).
- **Text files** (plain text, JSON, XML and similar) are put into the message as text for a model that cannot take them as files.
- In a chat with several characters, the attachment is shown to each character, not only the first one to reply.

An attachment can be up to 10 MB. In a project chat the file is saved into the project's store. In a chat with no project it is saved in Quilltap Uploads, in the `chat/` folder. Either way it is an ordinary stored file, so you can find, move or delete it from the file browser afterward. See [Uploading Files](file-uploads.md).

### Cancel an upload

While a file uploads, its name appears above the message box with the words "In transit…" and an **×** button. Click the **×** to cancel the upload. You can then send your message without the file. Do this if you picked the wrong file, or if the upload is stuck because the connection dropped. Quilltap sets no time limit on an upload, so a stuck one can hold your message until you cancel it.

If you cancel at the last moment, the file may already have been saved. It is not attached to your message, but you may find it in the file browser, where you can delete it.

## Where Characters Can Look

When the document tools are available, a character can reach these places.

**The project's document store.** Every project has one. Every character in the project's chats can list, read and search files in it, and can write to it (see "What Characters Cannot Change" below). Story backgrounds, uploaded documents and chat attachments in project chats all land here.

**Other stores linked to the project.** A project can link additional document stores. The tools can reach those too. See [The Scriptorium](mount-points.md).

**The character's own vault.** A vault is a private document store that belongs to one character. It holds the character's prompts, scenarios, wardrobe, notes and similar files. A character reaches it by using the name `self`, for example `mount_point: "self"`.

**Group stores.** If a character belongs to a Group, it can reach the document stores of its own Groups. It cannot reach another character's Groups.

**Other characters' vaults (read-only, optional).** In a chat with several characters, turn on the **Shared Vaults** toggle in the chat sidebar. Characters can then read each other's vaults, but never write to them. Characters that do not have System Transparency turned on cannot see other characters' vaults at all. See [Shared Character Vaults](shared-character-vaults.md) and [System Transparency](character-system-transparency.md).

**Quilltap Uploads.** Files on the Files page belong to no project, so they are not part of a project's store. To give characters a file from there, attach it from the library (**Attach file from library**, then **Quilltap Uploads**), or move it into the project's store from its **⋮** menu. See [Files](files.md).

## What Characters Can Do

You can ask for these things in ordinary language:

- "Read the research document."
- "Find everything in my notes about the protagonist's childhood."
- "Create a summary file with your analysis."
- "List the files in the Scenarios folder."
- "Change 'Captain' to 'Commander' in chapter two."

The character picks the right tool, runs it, and the result appears in the chat. A file you attached to a project chat is in the project's store, so characters can read and search it too. Markdown, text and JSON uploads are returned as they arrived, and can be edited like any document. For a PDF or Word document, characters read the text Quilltap extracted when the file arrived. Tools exist to read, search, create, edit, move, copy and delete files, to edit just one heading or the front matter of a Markdown file, and to open a file in Document Mode (the side-by-side editor next to the chat). The full list, with every setting, is in [Document Editing Tools](document-editing-tools.md).

Characters can also use the general `search` tool, which looks across memories, past chats and documents by meaning. See [Search](search.md).

Whenever a character changes a file, the Librarian posts a note in the chat showing what changed, so nothing is edited out of sight. Deleting a file is permanent, so a careful character will usually describe the plan and wait for your go-ahead. You can also ask it to do so.

The `project_info` tool gives a character a quick overview of the project: its name, description, characters, file and chat counts, the linked store, and the full project instructions.

## What Characters Cannot Change

A character's vault holds two kinds of file: ordinary notes, and the files that define the character (identity, manifesto, personality, prompts, scenarios, wardrobe). Quilltap reads the defining files back into the character every turn, so it treats them with more care.

- **A character's own defining files.** A character with System Transparency can read and edit its own core files. Any character can read and rewrite its own `Scenarios/` folder. When a character opens or changes one of these files, the tool reply includes a short note about what the file is for and whose voice it is written in. The note is not saved into the file.
- **Another character's defining files.** These are read-only to everyone but the owner and you. This holds whether Shared Vaults is on or off.
- **A character without System Transparency.** Its own vault's top-level files and its `Prompts`, `Wardrobe`, `Outfits`, `Inventory`, `Atlas`, `Mail` and `images` folders are closed to the document tools. Its `Scenarios`, `Knowledge`, `Tools`, `lore` and `files` folders, and any folder it makes itself, are open.
- **A project's or group's own papers.** The `instructions.md`, `description.md`, `properties.json` and `state.json` files at the top of a project's or group's store can be changed only by you, from that project's or group's page. Characters can read them.
- **A file with a protection flag.** A Markdown file can carry `character_read: false` or `character_write: false` in its front matter. See [The Scriptorium](mount-points.md). You are never restricted by these flags, only characters.

## Common Questions

### The character says it cannot find or open a file

Check these in order:

1. Is the chat in a project? Document tools are not offered in a chat with no project.
2. Does the project have a linked document store? Check the project's page.
3. Is the file actually in that store? It may be in Quilltap Uploads instead. Attach it from the library or move it into the project.
4. Are the document tools turned on for this chat? In the Salon, open the right-hand sidebar, open the **Chat** section and click **Tools…**. Check the **Document Editing** group. See [Configuring Chat Tools](tools-settings.md).
5. For another character's vault, is **Shared Vaults** on, and does the asking character have System Transparency?
6. For a character's own vault, does the character have a vault? Open the character in Aurora. The **Vault** card in the **Details** section shows it, or says there is none.

### The character cannot find a file it wrote earlier

Characters sometimes write to a different folder than you expect. Ask it to list the files, or look in the store yourself on the project's page.

### A write fails

- The target must be the character's own vault or a project-linked store. Other characters' vaults are read-only even with Shared Vaults on.
- If the message says a file belongs to another character, or is a project's or group's own settings, that is deliberate. Make the change yourself, or have the owner make it.
- The file may carry `character_write: false`.

### I do not want characters changing my files

In the Salon, open the right-hand sidebar, open the **Chat** section and click **Tools…**. Turn off the writing tools in the **Document Editing** group, or turn off the whole group. Reading tools can stay on. See [Configuring Chat Tools](tools-settings.md).

### Attached files are charged to my provider

Yes. An attached file or the text pulled from it is part of the message sent to the model, and counts toward tokens (the units a provider bills by) and the context window (how much a model can read at once). A long file in a long chat can get expensive or run out of room. Attach only what the characters need, or let them read parts of a file with the document tools.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/files")`

## Related Pages

- [Document Editing Tools](document-editing-tools.md) — every tool and its settings
- [The Scriptorium](mount-points.md) — document stores and how to link them
- [Files](files.md) — Quilltap Uploads
- [Uploading Files](file-uploads.md) — every way a file gets in
- [Shared Character Vaults](shared-character-vaults.md) — letting characters read each other's vaults
- [Configuring Chat Tools](tools-settings.md) — turning tools on and off per chat
- [Chats Overview](chats.md) — working with files in conversations
