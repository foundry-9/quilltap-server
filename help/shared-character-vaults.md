---
url: /salon/:id
---

# Shared Character Vaults

> **[Open this page in Quilltap](/salon)**

Every character has a private vault: a document store that holds the character's own files, such as its description, personality and notes. Normally only that character can read its vault with the `doc_*` tools (the tools characters use to read and write documents). The **Shared Vaults** switch lets the characters in one chat read each other's vaults. Sharing is read-only: no character can change another character's files.

Use it when characters should know each other's established details without you retelling them. It applies to one chat at a time and is off by default.

## Turn it on or off

1. Open the chat in the Salon.
2. Open the chat sidebar (the panel at the side of the chat; if it is collapsed, use its expand button).
3. Expand the **Visibility** section.
4. Switch **Shared Vaults** on or off.

A message confirms the change: "Shared vault reads enabled" when it is on, and "Shared vault reads disabled" when it is off. The setting is saved with the chat and stays after a reload. Another chat is not affected.

The switch only matters in a chat with more than one character, because a lone character has no one to share with.

## What changes when it is on

- **Each present character can read the vaults of the others.** "Present" means a participant whose status is active or silent. The tools `doc_read_file`, `doc_list_files`, `doc_grep`, `doc_read_frontmatter`, `doc_read_heading`, `doc_read_blob`, `doc_list_blobs` and `doc_open_document` can all reach a peer's vault, as they would the character's own.
- **Writing is still refused.** If a character tries to edit, rename, move or delete a file in a peer's vault, the tool replies that the other character's vault is read-only in this chat and that sharing permits reads only.
- **Read results become public.** Every character in the chat can see what was read, and the contents enter each character's context on later turns.

## What changes when it is off

Each character reads only its own vault plus the stores linked to the chat's project (and its groups' stores and Quilltap General, as usual). The results of these reads are private: only the character that made the call, and you, see them. Other characters never receive the contents. This also holds in a chat where you have no seat of your own, such as an autonomous room: the other characters do not receive it. A character that looks up a private note in its own vault does not broadcast it to the room.

## Most other tools are always private

This switch is only about reading documents. The results of most other tools stay with the character that used them, and you, in every chat. See "Who sees a tool's result" in [Tools](tools.md).

The Librarian's notices follow the switch. When you or a character open, create, change, move or delete a document in a character's vault, the notice in the chat goes only to that character and to you while Shared Vaults is off, because a notice can quote the document's text. While it is on, the notice is for everyone in the chat. If the vault is linked to the chat's project, the notice is always for everyone. A picture or file you attach to the chat is shown to everyone, whichever store it comes from.

In particular, the tools `search` and `read_conversation` keep their results private in every chat, whether Shared Vaults is on or not. Memories and conversation histories belong to a single character, so a result could expose another character's private recollection. A character can still quote what it found in its own reply. See [Conversation Records and Search](scriptorium.md).

## A character must have System Transparency on

Shared Vaults only helps characters that have **System transparency** switched on. A character with it off cannot read any peer's vault, even when Shared Vaults is on, and its own vault's core files stay locked. This is a per-character setting in the **Trust & perception** card of the **Abilities** section of the character's page. If characters seem unable to read each other's files, check this first. See [System Transparency](character-system-transparency.md).

## When to use it

Turn it on when:

- Characters should react to each other's known traits. If one character's `personality.md` says she flinches at loud noises, another can read that and respond when a thunderclap hits.
- Characters would naturally know each other's background, such as roommates, colleagues or partners.
- You are testing that several characters stay consistent with each other's files.

Leave it off when:

- A secret is part of the scene, such as a story about what one character does not know about another.
- You have not checked the characters' vaults for anything you would not want others to read. The switch opens all present characters' vaults at once. You cannot pick which ones.

## The fact sheet

Each vault has a `metadata.json` file, the character's fact sheet. All of its keys are yours to define except `progressions`, which holds timed spans such as a pregnancy, a recharging weapon or a fuse. That key is checked for shape. See [Progressions](character-progressions.md).

With Shared Vaults on, a peer can read this file, so it can see what a character is carrying. Think twice before sharing a vault that holds a condition someone is meant to keep quiet. A character with System transparency can edit `metadata.json` in its own vault, but Shared Vaults never widens that. A peer's fact sheet is read-only like all its other files.

## Documents can opt out

A Markdown file with `character_read: false` in its frontmatter is hidden from every character, including peers who could otherwise read the vault. See [The Scriptorium: Document Stores](mount-points.md).

## Disguises stay hidden

Two things in a vault are never shared, whatever the switch says:

- **The `Disguises/` folder.** No character can open, list or search it, in any vault or store. See [Disguises](disguises.md).
- **A disguised character's vault.** While a character wears a disguise, their vault is hidden from every character who is not in on it, because its name would give the wearer away. Tool results and Librarian notices that would name that vault go only to the wearer and those who know.

Letters delivered to a character for a disguise they wear are also closed to every document tool and to search.

## If something goes wrong

**A character says it cannot find the other character's file.** Check that Shared Vaults is on for this chat, that the other character is active or silent, that the reading character has **System transparency** on, and that the file is not marked `character_read: false`.

**A character tried to edit another's file and failed.** This is intended. Sharing is read-only. Edit the file yourself, or let the owner's character edit it in a chat where it is the acting character.

**The other characters saw something I wanted private.** Results of document reads are public only while Shared Vaults is on. Turn the switch off before the sensitive lookup. A result that has already been posted stays in that chat.

**I do not see the switch.** It is in the **Visibility** section of the chat sidebar. Open the sidebar and expand that section.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Multi-Character Chats](chat-multi-character.md) — how characters share a chat
- [System Transparency](character-system-transparency.md) — the per-character switch that gates vault access
- [Document Editing Tools](document-editing-tools.md) — the `doc_*` tools
- [The Scriptorium: Document Stores](mount-points.md) — how vaults and stores are configured
- [Progressions](character-progressions.md) — the reserved key in `metadata.json`
- [Chats Overview](chats.md) — general chat settings and state
- [Disguises](disguises.md) — a character appearing to the others as someone else
