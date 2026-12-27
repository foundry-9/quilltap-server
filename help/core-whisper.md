---
url: /settings?section=core-whisper
---

# Aurora's Core Whisper

> **[Open this page in Quilltap](/settings?section=core-whisper)**

In a long chat, a character can slowly drift toward the voices around them and lose what makes them distinct. The Core whisper guards against this. Every so often, before the character speaks, Quilltap hands them back a small set of their own notes, the files in the `Core/` folder of their vault (the document store Quilltap keeps for that character). Aurora (Quilltap's character system) is the sender of the whisper. The character is invited to check whether their next reply still comes from them.

It is an offering, not an order. The character has not forgotten anything, and the whisper does not tell them to behave as before. They stay free to change, grieve, doubt or contradict their older self if the scene calls for it.

## What goes in the Core folder

Every character vault has a folder named `Core/`. A character's vault is the set of documents stored for them in the Scriptorium (Quilltap's document stores). Only Markdown (`.md`) files in `Core/`, including those in subfolders, are included in the whisper. Their frontmatter, the settings block at the top of a file, is removed, and the files are ordered by path. A file whose frontmatter says `character_read: false` is left out. See [The Scriptorium](mount-points.md).

Keep `Core/` small and deliberate: the character's foundational beliefs, lasting desires, the few sentences of their manifesto that matter most, and the patterns they would not want to lose in a long conversation. A handful of short documents works better than a large pile. Put old letters, scratch notes and day-to-day details elsewhere in the vault.

You can edit `Core/` yourself in the Scriptorium. A character may also edit their own `Core/` with the document tools (`doc_write_file` on their own vault), so it can change as they grow. A character can only reach vaults through the document tools when their **System Transparency** setting is on (see [Character System Transparency](character-system-transparency.md)).

If a character has no `Core/` folder, or it has no Markdown files, nothing happens: no whisper, no error.

## Shared Core files from groups

If a character belongs to a group (see [Groups](groups.md)), the group's own store can also have a `Core/` folder. Its files are added to the same whisper after the character's own, each marked `[Shared — group name]` so the character can tell their own grounding from the group's. A character with no personal `Core/` still gets a whisper if one of their groups has one. The same advice applies: a few short documents.

## What the whisper looks like

When the whisper fires, a small system message from Aurora appears in the chat. It contains a short fixed introduction and then the Core files in order. The whisper is private: only the character about to speak receives it, and other participants do not see it.

To the model, the same material is written in the second person. It ends with a note that the contents are offered rather than imposed, and that if the scene calls for silence, grief, confusion or change, the character should ask whether the old pattern still comes from them instead of acting out a familiar version of themselves.

## When the whisper fires

Before a character's next turn, the whisper fires if any of these is true:

- **First time.** The character has never been given a Core whisper in this chat. This also applies to chats that existed before the feature, even if the character has already spoken.
- **Periodic.** The character has taken a set number of their own turns since the last whisper. The default is 12.
- **Silence.** Several turns in a row by other voices came just before the character's turn. The default is 3. A long stretch of other people talking is where a character's own voice tends to fade.
- **After a summary.** The first turn after the Librarian folds older messages into a rolling summary (the Librarian is the staff sender that condenses long chats). After memory is condensed, identity is the right thing to restore.

Only one whisper is given per turn. Continue and nudge turns do not trigger it, because a continuation is not a new reply.

## Where to change the settings

There are three levels. The most specific one that has a value wins: chat first, then character, then the global default.

### Global defaults

Open **Settings** and go to the **Characters & Prompts** group, then the **Aurora's Core Whisper** card. It has:

- **Enable Aurora's Core whisper.** The master switch, on by default. When off, no whispers happen anywhere, whatever the chat or character says.
- **Whisper Cadence.** How many of a character's own turns pass between whispers: 3, 6, 9, 12 (default), 15, 20, 25, 30, 40 or 50. Lower values whisper more often.
- **Silence Threshold.** How many turns by other voices must come before the character's turn to trigger the silence whisper: 1, 2, 3 (default), 4, 5, 6, 8, 10, 15 or 20. Use a lower number in busy rooms.
- **Soft Packet Budget.** A size hint for the `Core/` material: 1,024, 2,048, 4,096 (default), 6,144, 8,192 or 12,288 tokens. A token is a small piece of text, roughly three-quarters of a word. This is a warning level only. A packet over the budget is still delivered in full and is not shortened. It is logged so you know to trim your files.
- **Offer the packet after major context transitions.** On by default. This controls the after-a-summary trigger.

### One chat

In a chat, open the chat sidebar and its **Visibility** drawer. Under **Aurora's Core Whisper** there are two menus:

- **Offering** with the choices **Inherit**, **Always** and **Never**.
- **Cadence** with the choices **Inherit** and 3 to 50 turns.

**Inherit** means the chat uses the character's setting or the global default. Each **Inherit** choice shows what it currently gives and where it comes from, for example **Inherit (never, from character Ada)**, **Inherit (always, from Settings)** or **Inherit (12 turns, from Settings)**. A chat's **Always** or **Never** wins over the character's setting.

In a chat with several characters, the **Offering** label names the chat's first character. Each character is offered the whisper according to its own setting, so another character may get a different answer.

### One character

Open the character in Aurora and go to the **Abilities** section, in the **Trust & perception** card. The **Aurora's Core whisper** control has the choices **Always offered**, **Never offered** and an inherited default. A chat may still switch the whisper off for itself.

## Common questions

**Nothing happens, and my character never gets a whisper.** Check each of these: the master switch in Settings is on; the chat's **Offering** is not **Never**; the character's setting is not **Never offered**; the character has a vault with a `Core/` folder containing at least one `.md` file; and the character has had enough turns for the cadence to trigger (the very first turn always qualifies).

**How do I stop the whisper in one chat only?** Set **Offering** to **Never** in that chat's **Visibility** drawer.

**The whisper is too long.** Trim the `Core/` files. Quilltap does not shorten the packet itself. It logs a note when the packet is over the budget.

**Other characters can see the whisper.** They cannot. It is addressed only to the character about to speak.

**Does it make the character act the same every time?** No. The whisper asks the character to check, and it explicitly allows change.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=core-whisper")`

## Related Pages

- [Characters](characters.md) — How characters and their vaults work
- [Scriptorium](mount-points.md) — Where the vault files live
- [Groups](groups.md) — Shared grounding for a circle of characters
- [Chat Sidebar](chat-participants.md) — The Visibility drawer
