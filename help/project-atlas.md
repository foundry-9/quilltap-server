---
url: /prospero/:id
---

# Project Atlas

> **[Open this page in Quilltap](/prospero)**

A project's Atlas is where you write down the named things of that project's world: the ship the cast sails on, the town they stop in, the engine in the hold. It is an `Atlas/` folder in the project's own document store. Every character in every chat of the project can be told about its entries, and image generation uses them as references. For what an entry is and how it works, see [The Atlas](atlas.md).

## Where to find it

Open a project in Prospero (the projects screen) and expand the card titled **The Atlas**. Its title shows the number of entries, and the card browses the project's entries directly. You can also pick the project's shelf from the dropdown at the top of the Atlas anywhere in Quilltap. In a chat that belongs to the project, the **Atlas** button in the left rail (**Objects**, then **The Atlas**) opens on the project's shelf.

## What a project's entries are good for

- **The world of the chat.** An entry here is told to every character in the project's chats when it is named. It is also used as a reference when story backgrounds and `generate_image` pictures are drawn.
- **One shared truth.** Write the Convertible's appearance once, here, and every background and every `generate_image` call in the project uses the same description.
- **A default that a character can improve on.** A character with an entry of the same name in their own vault (the document store Quilltap keeps for that character) is told theirs instead. For example, a mechanic's notes on the engine can override what the rest of the cast knows.

## Rules for the project's Atlas

- **The project roster does not apply.** The roster limits what a character can take from a project, such as its files, its wardrobe and its Inventory shelf. Nothing is taken from the Atlas, so every character in the project can be told its entries, whether or not they are on the roster. See [Project Characters](project-characters.md).
- **Everything else works as in the main Atlas.** Names, aliases, the graphic prompt and its 200-character warning, knowledge, the glyph (an emoji or SVG icon), pictures, folders, moving and copying between shelves, archiving and drafting with Brahma all work as described in [The Atlas](atlas.md).

## If something goes wrong

**A character does not know about an entry.** The entry must be named in the last few lines of the chat, by name or alias, and the chat must belong to this project. Check that the entry is not archived. See the troubleshooting section of [The Atlas](atlas.md).

**The Atlas card is empty.** A new project has no entries. Click **+ New Entry** in the card to add one, or **New Entry from Lore…** to have Brahma draft one.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/prospero/:id")`

## Related Pages

- [The Atlas](atlas.md) — the whole Atlas, including character shelves and Quilltap General
- [Project Inventory](project-inventory.md) — the project's shared shelf of objects
- [Project Files](project-files.md) — the project's document store, where the entries are kept
