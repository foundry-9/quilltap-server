---
url: /prospero/:id
---

# Project Characters

> **[Open this page in Quilltap](/prospero)**

Every project has a character roster, which is a list of characters you choose. The roster does not decide who can chat in the project. Any character can be added to any project chat, and every character there receives the project's instructions. The roster decides who may use the project's shared things with their own tools: its files, its wardrobe and its inventory.

Use the roster when some characters should not read or change the project's material. For example, a game master character may keep secret notes in the project's files that the player characters should not open.

## What the Roster Controls

The roster gates these three things, when a character uses its own tools on them:

- **Project files.** Whether a character may list, read, search, write or edit the project's documents, with tools such as `doc_read_file`, `doc_list_files`, `doc_grep`, `doc_write_file` and `search`.
- **The shared wardrobe.** Whether a character may browse and put on the garments in the project's `Wardrobe/` folders, with the `wardrobe_*` tools such as `wardrobe_list` and `wardrobe_wear`.
- **The project's inventory.** Whether a character may see, take or pick up the objects on the project's inventory shelf, with the `inventory_*` tools or a custom tool's inventory effects. See Project Inventory.

A character who is not allowed can still chat. If it tries one of these tools, the tool tells the character that the project's things are closed to it.

## The Two Modes

The **Allow Any Character** switch at the top of the **Characters** card chooses between the two modes. New projects start with it on.

### Allow Any Character On (Default)

- Every character in a project chat may use the project's files, wardrobe and inventory.
- The roster is ignored, and the card says "Open to every character".
- Good for general projects and for worldbuilding where everything is shared.

### Allow Any Character Off (Roster Only)

- Only characters on the roster may use the project's files, wardrobe and inventory.
- Other characters can still chat. Their file, wardrobe and inventory tools find nothing in this project.
- You build the roster by hand. Joining a chat never adds a character to it.
- Good for campaigns with secrets and for projects where only some characters are collaborators.

## Managing the Roster

The roster controls appear only when **Allow Any Character** is off. The card's summary reads "N characters in roster".

### Add a Character

1. Open the project and expand the **Characters** card.
2. Make sure **Allow Any Character** is off.
3. Click **Add character**.
4. Type in **Search characters…** to filter by name or title.
5. Click a character to add it. The row says "Adding…" for a moment.
6. Click **Done** when you have finished.

Characters already on the roster are not in the list. Archived characters cannot be added. Characters hidden by Quick-hide are not in the list either.

### Remove a Character

Click the **×** in the corner of the character's card in the roster. The character keeps its chats, messages and everything else. It loses only access to the project's files, wardrobe and inventory, starting with its next tool call.

A character that you delete is taken off every project's roster. If that leaves the roster empty, no character has access until you add one or switch **Allow Any Character** on.

### What Each Card Shows

Each card shows the character's avatar, its name and the number of chats it has in the project. Click the name to open the character's page. Quick-hide applies to the roster card, so a hidden character does not appear there, but it keeps its access. The card says "No visible characters (some may be hidden)." when every roster member is hidden.

## What the Roster Does Not Control

- **Chatting.** Any character may join any project chat.
- **Project instructions.** Every character in a project chat receives them.
- **Automatic knowledge.** What Quilltap supplies to a character's context each turn is not gated. Only deliberate use of the tools above is gated.
- **What a character already has on.** Garments already worn stay on. A character off the roster just cannot choose new ones from the project's wardrobe.
- **What a character already carries.** An object already in a character's hands stays there. The character can still see it and set it down. It cannot take anything new from the project's shelf or pick up a copy of one of its objects.
- **You.** When you dress a character yourself in the Salon's outfit dialog, or hand it an object from the Inventory dialog, the project's wardrobe and inventory are always available. Items the project's shelf marks **Equipped by default** still arrive with every character.
- **Other stores.** A character's own vault (the document store Quilltap keeps for that character), group stores and Quilltap General follow their own rules.

## Troubleshooting

### A character says the project files are closed to it

The project is on roster only and the character is not on the roster. Add it, or switch **Allow Any Character** on.

### A character cannot find a garment or object from the project

The project's wardrobe and inventory follow the same roster. Add the character to the roster, or put the item on the character yourself from the Salon's outfit or Inventory dialog.

### I removed a character, but it still takes part in project chats

That is expected. The roster does not control chat membership. Remove the character from the chat itself if you want it gone. See Chat Participants.

### Nobody can reach the project's files

**Allow Any Character** is off and the roster is empty. The card says "No characters in the roster yet." Add the characters who should have access, or switch **Allow Any Character** back on.

### The Add character button is missing

The controls only show when **Allow Any Character** is off. Switch it off first.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/prospero/:id")`

## Related Pages

- [Projects Overview](projects.md) — The project page
- [Project Settings](project-settings.md) — Instructions and defaults
- [Project Chats](project-chats.md) — Conversations in projects
- [Project Files](project-files.md) — The files the roster gates
- [Project Wardrobe](project-wardrobe.md) — The shared wardrobe
- [Project Inventory](project-inventory.md) — The shared inventory
- [Characters](characters.md) — Character management
- [Chat Participants](chat-participants.md) — Adding and removing characters in a chat
- [Multi-Character Chats](chat-multi-character.md) — Group conversations
