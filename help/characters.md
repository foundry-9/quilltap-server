---
url: /aurora
---

# Characters Overview

> **[Open this page in Quilltap](/aurora)**

A character in Quilltap is a fictional person you can chat with. You describe who they are, choose which AI model plays them, and Quilltap gives that model the description every time they speak. Characters also keep their own memories, wardrobe, photos and files, so they stay consistent from one chat to the next.

Characters live in Aurora, the part of Quilltap that manages them. Open it by clicking **Characters** at the top of the rail (the strip of buttons down the left edge).

## What a Character Is Made Of

A character is a set of text fields that are sent to the AI model, plus a few things Quilltap keeps beside them.

- **Facts.** Name, title, aliases, pronouns, birthday, kind of character and tags.
- **The Dossier.** Six text fields: identity, description, manifesto, personality, first message and example dialogues.
- **Prompts.** System prompts, subprompts and scenarios. A system prompt is standing instruction text that goes to the model at the start of every conversation.
- **Appearance.** A photo gallery, a physical description, a wardrobe and an inventory.
- **Memories.** The Commonplace Book is the character's long-term memory. Quilltap fills it automatically from your chats, and you can add entries yourself.
- **A vault.** Every character has a folder of files in the Scriptorium (Quilltap's document library). The character's text fields are stored there as ordinary files.

Quilltap has no separate "edit mode" for characters. Each character has one page, and every field on it saves itself as you work.

## The Characters Page

The Characters page shows a card for every character you have. At the top is a row of buttons:

| Button | What it does |
|---|---|
| **Show Archived** / **Hide Archived** | Shows or hides characters that have been archived. See [Managing Characters](character-management.md). |
| **Reset Built-in Characters** | Restores Lorian and Riya, the two guides that come with Quilltap. |
| **Import from SillyTavern** | Imports a character card (PNG, CharX or JSON) made for SillyTavern. |
| **Summon From Lore** | Has an AI build a character from source text such as a wiki page or notes. See [AI Character Import](ai-character-import.md). |
| **Disguises** | Opens the disguise library: false faces a character can wear in a chat. It opens on Quilltap General, and the dropdown at the top reaches every character's, group's and project's shelf. See [Disguises](disguises.md). |
| **Create Group** | Makes a group of characters. See [Groups](groups.md). |
| **Create Character** | Opens the New Character form. See [Creating Characters](character-creation.md). |

Groups appear in their own **Groups** section above the characters.

### What a Card Shows

Each card shows the avatar, name, title, the number of chats, the connection profile (the AI provider and model) the character uses by default, and the start of their description. A card has:

- A star to mark the character a favorite.
- A monitor icon that lets the character answer @-queries, which are quick one-off questions you put to a character in the middle of a chat (see [Carina](carina.md)).
- A person icon that switches the character between AI-controlled and played by you.
- **Chat**, which starts a chat with them.
- A download icon, which saves the character as a JSON file.
- A trash icon, which deletes the character. See [Managing Characters](character-management.md).

Click the name or the card to open the character's page.

### How the Cards Are Ordered

The order is fixed. You cannot change it. Cards are sorted by these rules, in this order:

1. Archived characters come last.
2. Non-player characters (NPCs, supporting characters you mark as such) come after regular characters.
3. Favorites come first.
4. Characters with more chats come before those with fewer.
5. Ties are sorted alphabetically, ignoring capitals and a leading "The", so "The Doctor" files under D.

The page has no search box, tag filter, sort menu or bulk selection. To find a character quickly, use the search bar at the top of Quilltap (Cmd+K on Mac, Ctrl+K on Windows and Linux), which finds characters by name or description. See [Search](search.md).

## The Character's Page

Open a character and you see a header and six sections.

### The Header

The header shows the avatar, name, favorite star, title, pronouns, age (if a birthday is set) and badges for **Roleplay** or **Assistant**, **NPC**, **Played by you**, **Carina** and **Archived**. Click the avatar to choose a photo, upload one, or generate a portrait.

A line of figures counts the character's memories, conversations, wardrobe items, photos, scenarios, knowledge files, core files and managed character files. Click a figure to jump to that part of the page.

Buttons in the header:

- **Start Chat** begins a new chat with the character.
- **Generate** opens a menu with **AI Wizard…**, **Refine from memories & instructions…** and **Non-Quilltap prompt…**. The first two ask an AI model to write or revise text, so they use your connection profile and may cost money with a paid provider. See [Creating Characters](character-creation.md).
- **⋯** opens a menu with **Export SillyTavern JSON**, **Export SillyTavern PNG card**, **Convert to NPC** (or **Convert to character**), **Archive…** and **Delete…**.

### The Six Sections

**Details** holds the **Facts** card (name, title, aliases, pronouns, birthday, kind of character, tags), the **Dossier** card (the six text fields, with a **Template tools** bar), **Progressions** (time-based facts about the character), the **Vault** card and the **Metadata** card.

**Prompts** holds the character's system prompts, subprompts and scenarios. A system prompt marked with the star is the default. A subprompt is a smaller instruction you can switch on for a single chat. A scenario is a scene description a chat can begin in.

**Appearance** holds **Photos**, **Physical description**, **Depiction guidelines**, **Wardrobe**, **Inventory**, **The Atlas** and **Disguises** cards.

**Abilities** holds what the character may do: **System transparency**, **Aurora's Core whisper**, **Can answer @-queries (Carina)**, **Edits their own memories**, drawing diagrams, the wardrobe and inventory permissions, **You play this character** and **Non-player character**.

**Chat Defaults** holds what a new chat with the character starts with: connection profile, conversation partner, image generation profile, timestamps, agent mode and help tools.

**History** holds **Conversations**, **Memories**, **Bulk edits** and the **LLM logs**.

[Editing Characters](character-editing.md) explains each field in depth.

## Who Plays a Character

A character is either played by an AI model or by you.

- **AI-controlled** is the default. The model writes the character's replies.
- **Played by you** means you write the character's lines. Turn on **You play this character** in **Abilities**, or choose **User Acts As Character** as the connection profile in **Chat Defaults**. A character you play (some apps call this a persona) can be chosen as your stand-in in other characters' chats.

A character also has a kind. **Roleplay character** is the default: a person in a story. **Assistant** is a character whose job is to do work for you, such as research or drafting. You choose the kind in the **Facts** card.

## The Character's Memories

The **Memories** card in **History** lists everything the character remembers. Each entry can be searched, sorted by created date, updated date or importance, and filtered by source (**Auto-generated**, **Manual**, **Consolidated (digests)**), by tier (**Active** or **Archived**) and by **Keystones only**. A keystone is a standing fact that is always remembered in full.

- **Add Memory** lets you write an entry. It has a summary, full content, keywords, an importance level and a **Keystone — always remembered** checkbox. Entries you write by hand are never removed by maintenance. If the character already holds the same thing, Quilltap does not file a duplicate. It reinforces the existing memory and tells you so.
- **Edit** on an entry opens it so you can correct it. Saving changes only the fields you edited, so if a character, a chat or another window changes a different part of the memory while you have it open, that change is kept. If the same field was changed in both places, your edit is not saved and a message names the field. Your text stays in the window: copy what you want to keep, close the editor, and open the memory again to see the current version.
- **Maintenance** tidies a crowded Commonplace Book. Some of its steps ask a model to fold related notes into digests, which costs model calls. See [Memory Maintenance](memory-maintenance.md).
- Looking at a memory does not count as the character recalling it.

[Episodic Memory](episodic-memory.md) explains how memories form and how characters recall them.

## Changing Names in Bulk

The **Template tools** bar in the **Dossier** card swaps a name for a placeholder. `{{char}}` stands for the character's name, and `{{user}}` stands for the name of their default conversation partner. This makes a character reusable: the text keeps working if the name changes or a different partner sits opposite them. Each button shows how many occurrences it will change, and the change saves at once.

Two tools in **Bulk edits** change history, and each shows every change before it makes one:

- **Search & Replace** finds text across the character's chats and memories.
- **Rename / Replace** gives the character a new name everywhere: fields, memories and chats, with aliases replaced too.

## Common Questions

**I changed a field. Where is the Save button?** There is none. Each field saves when you pause or leave it. A small status chip in the header reports the save.

**A card says "Archived" and I cannot edit it.** An archived character is read-only. Open their page and click **Rehydrate**. See [Managing Characters](character-management.md).

**A character card has no Chat button.** The character is archived. Rehydrate them first.

**I cannot start a chat, or the character does not reply.** A character needs a connection profile, either their own default (**Chat Defaults**) or one you pick when the chat starts. See [Connection Profiles](connection-profiles.md).

**A character is missing from the page.** Check **Show Archived**. Also check the quick-hide control near the foot of the rail: a character is hidden while any of their tags is hidden. See [Organizing Characters](character-organization.md).

**Some of a character's fields look empty or a file is missing.** Open **Details** and look at the **Vault** card. It lists any managed character files that are missing. A missing file is written again the next time you save its field. The vault itself is a folder in the Scriptorium; see [Scriptorium](mount-points.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora")`

## Related Pages

- [Creating Characters](character-creation.md) — the New Character form and the AI Wizard
- [Editing Characters](character-editing.md) — every field on the character's page
- [Organizing Characters](character-organization.md) — tags, favorites and quick-hide
- [Managing Characters](character-management.md) — archive, delete, help tools and partners
- [Character System Prompts](character-system-prompts.md) — writing system prompts
- [Importing and Exporting Characters](character-import-export.md) — backup, sharing and import
- [Chats](chats.md) — talking to your characters
- [Tags](tags.md) — what tags are and where they are used
- [Disguises](disguises.md) — false faces a character can wear in a chat
