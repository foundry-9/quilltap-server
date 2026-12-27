---
url: /aurora/:id?section=abilities
---

# System Transparency

> **[Open this page in Quilltap](/aurora)**

System Transparency is a per-character switch that decides how much a character can find out about the software they live in. With it off, which is the default, the character stays inside the story. They cannot read their own setup, they do not hear the system's behind-the-scenes announcements by name, and they cannot browse other characters' vaults (the document stores that hold each character's files). With it on, the character can inspect their own configuration, hear the system's announcements, and take part in conversations about how Quilltap works.

Most characters should keep it off. Turn it on for a character who works with you on their own design, or when you are debugging how a character behaves.

## Where to Find the Switch

1. Open **Aurora** (Quilltap's character screen) and select a character.
2. Open the **Abilities** section of the character's page.
3. In the **Trust & perception** card, use the **System transparency** switch.

The setting saves as soon as you change it. The text under the switch changes with its position:

- **Off:** "My character will trust me without being able to verify me. I accept the covenant of that trust."
- **On:** "My character will be able to verify everything about their existence, including how they are crafted and how they interact with me."

## What Happens When It Is Off

An opaque character (one with the switch off) is affected in these ways, whatever the chat or project settings say.

## No self_inventory Tool When It Is Off

`self_inventory` is a tool (something a character's model can call) that reports on the character's own setup. A character with transparency off is never offered it. The tool reports:

- The files in the character's vault and in their groups' stores, and who can read or write them.
- Memory totals and conversation totals.
- The system prompt Quilltap assembles for every turn.
- The model, provider and token use of the last reply.
- Where the character is right now: this chat, its project, their groups, the characters present and the files attached.
- A checklist of the nine core files every character vault should hold, each marked present, empty or missing.
- A tally of what the character holds, such as garments, outfits, inventory items and custom tools.

## Announcements Without Names When It Is Off

Quilltap's built-in features post messages into chats. Examples are the Lantern (image generation), Aurora (avatar changes), the Librarian (Document Mode), Prospero and the Host. In the chat window, you always see these messages in full, with their sender's name.

An opaque character still hears the news, because it is part of the scene. They hear it in neutral wording, with no sender name or voice.

This applies to the whole chat. If any character in a chat has transparency off, every character in that chat hears the neutral wording. Characters you control yourself do not count. A fact you post from the Deus Ex Machina tab (see [Deus Ex Machina](deus-ex-machina.md)) follows the same rule: in a chat where every character is transparent, the fact is announced by the Host. Otherwise it appears with no speaker.

## Vault Limits When It Is Off

The `doc_*` tools (such as `doc_read_file`, `doc_list_files`, `doc_grep` and `doc_write_file`) read and write documents. For an opaque character:

- No other character's vault can be reached, even if **Shared Vaults** is on for the chat (see [Shared Character Vaults](shared-character-vaults.md)).
- Their own vault is open only in part.

In the character's own vault:

| Area | Access |
|---|---|
| Every file at the top level (`identity.md`, `description.md`, `manifesto.md`, `personality.md`, `physical-description.md`, `properties.json`, `metadata.json` and similar) | Locked: no read, write, delete, move or rename |
| The folders **Prompts**, **Wardrobe**, **Outfits**, **Inventory**, **Atlas**, **Mail** and **images** | Locked, with everything inside them |
| **Scenarios**, **Knowledge**, **Tools**, **lore**, **files**, and any folder the character creates | Open: read, write, search, move and delete |

At the top level the character may create and later remove a folder of their own, but not a file.

Locked areas are not even listed. `doc_list_files`, `doc_grep` and `doc_list_blobs` leave out the locked files and folders and all peer vaults. If the character reaches for a locked path anyway, the reply says it is part of the core of their own vault.

The locked folders that have their own tools are unaffected by the lock. The wardrobe, the inventory, the post and the photo gallery keep working through their own tools.

## Other Effects of the Switch

- **The Brahma Console.** An opaque character cannot reach Brahma (the Console, a model chat with full access to your data) with `@Brahma:`. The answer is the same as if no one by that name existed. See [Carina](carina.md) and [Brahma Console](brahma-console.md).
- **Pascal's veto.** If you veto a custom tool call during a game, an opaque character is told only "The tool did not run." A transparent character is told the table is closed for the moment.
- **Core whisper.** Aurora's reminder about a character's `Core/` folder reaches an opaque character in neutral wording, without Aurora's voice.

## What Stays Open

Transparency off closes doors only to other characters' vaults and to the character's own core files. These stay available:

- Group stores, project-linked stores and Quilltap General. A character's group stores are theirs by membership, so the switch does not affect them. If an opaque character cannot reach a store of a group they belong to, that is a fault, not a rule.
- The character's own memories, wardrobe, inventory and mail, through their own tools.
- Reading and discarding their own post.

## The Disguises Folder Is Always Closed

No character can read the `Disguises/` folder in any vault or store, whether their transparency is on or off, and even when they are the one wearing the disguise. The document tools answer that nothing is there, and listings and search leave the folder out. A tool that tries to create something there answers that the path cannot be written. A letter delivered to a character for a disguise they wear is closed the same way, though their mail tools still read it. Disguises are yours to manage from the Salon and Aurora. See [Disguises](disguises.md).

## When the Switch Is On

When transparency is on, none of the limits above are forced. The chat's and the project's own settings decide each matter as they normally would. For example, if a chat or project has turned off `self_inventory`, a transparent character does not get it either, and a peer's vault is readable only when the chat has **Shared Vaults** on.

The setting is stored with the character record, not in the character's vault, so a character cannot change it by editing their own files.

The switch works in one direction only. It can close doors, but it never opens one that the chat or project keeps shut.

## Why You Might Leave It Off

- You want the character to live entirely inside the fiction. A medieval scribe should not read the JSON of her own vault.
- You do not want the character reacting to the machinery. When the Lantern announces a new illustration, an opaque character hears about it without being told a system drew it.
- The role does not suit mechanical self-knowledge. Many characters are better company without it.

## Why You Might Turn It On

- The character works on their own design. A character whose job is to refine themselves needs to see their own prompts and files.
- You are debugging. `self_inventory` answers "what is actually in your context right now?", but only a transparent character can call it.
- You want the character to discuss Quilltap itself, including its built-in features.

A transparent character can also read and write their own core files with the `doc_*` tools. That includes `metadata.json`, where Progressions are stored. When the character changes one of their own core files or system prompts this way, the change applies to every chat they are in from their next turn. In an autonomous room, a chat already under way may keep using the earlier version until its prompt is next rebuilt, for example when someone joins the chat or a seat picks a different system prompt. If a Progression matters, think before you give that character transparency (see [Progressions](character-progressions.md)).

## If Something Goes Wrong

**A character says they cannot see or call `self_inventory`.** Check that **System transparency** is on in the **Abilities** section, and that the chat and project have not turned the tool off.

**A character cannot read another character's vault.** The reading character needs System transparency on, and the chat needs **Shared Vaults** on.

**A character cannot read or edit their own `personality.md` (or another top-level file).** This is the lock on the core of their own vault. Turn transparency on, or edit the file yourself.

**A character reacts to announcements with names even though I turned transparency off.** One character in a chat sets the rule for everyone. Check the other characters in the chat. A character you control yourself does not count.

**The switch text says an opaque character cannot reach "any character vault, their own included".** In practice an opaque character can still use the open parts of their own vault, as described above.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora/:id?section=abilities")`

## Related Pages

- [Editing Characters](character-editing.md) — The full character page
- [Shared Character Vaults](shared-character-vaults.md) — The chat-level switch that lets present characters read each other's vaults
- [Document Editing Tools](document-editing-tools.md) — The `doc_*` tools that this switch limits
- [Progressions](character-progressions.md) — Timed facts stored in a character's vault
- [Disguises](disguises.md) — false faces a character can wear in a chat
