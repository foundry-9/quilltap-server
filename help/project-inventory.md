---
url: /prospero/:id
---

# Project Inventory

> **[Open this page in Quilltap](/prospero)**

A project's inventory is a shared shelf of objects for that project: lanterns, charts, issued weapons, a crate of starter kits. It is an `Inventory/` folder in the project's own document store. Every character in the project's chats can reach it, or only the characters on the project's roster if the project keeps one. Pascal the Croupier (the part of Quilltap that handles dice, custom tools and the Inventory) keeps track of it.

## Where to find it

Open a project in Prospero (the projects screen) and expand the **Inventory** card. Its title shows the number of items, for example **Inventory (12)**. The card browses the project's shelf: its items, kits, archetypes and folders. You can also reach the same shelf from the **Inventory:** dropdown in [the Inventory](inventory.md) tab or dialog anywhere in Quilltap. The Inventory page explains how to create items, kits and archetypes, and how to use folders, pictures and archiving. All of that works the same on a project shelf.

## What a project shelf is good for

- **Shared stock.** Any character in any of the project's chats can take up an item here. Two characters can carry the same lantern, and each is described as carrying it.
- **Archetypes.** Put "Magic bow" on the shelf as an archetype and each character can have their own instance of it. The instance is kept in the character's own vault (the document store Quilltap keeps for that character). It inherits the archetype's descriptions and overrides what makes it theirs. If you edit the archetype, every instance that has not overridden a field follows the change.
- **Starter kits.** A kit on the shelf can include archetypes. When a character equips the kit, they receive their own instance of each archetype and carry them all at once.
- **Defaults for the whole cast.** An item or kit marked **Equipped by default** on this shelf is taken up by every character who arrives in any chat of the project. Defaults apply on arrival only. **Reset to defaults** in a chat's **Carrying now** pane applies them again.

## Rules for the project shelf

- **Only the project's own chats use it.** A character in a chat outside the project does not see this shelf.
- **The character roster can close it.** The project's [character roster](project-characters.md) controls who may use the shelf through their own tools, in the same way it controls the project's wardrobe and files. If **Allow Any Character** is off, a character who is not on the roster cannot see, take up or pick up anything here with their own tools or through a custom tool's effects. Whatever they already carry stays with them. You can still hand them objects from the shelf yourself, and items marked **Equipped by default** still arrive with every character.
- **An archetype that has instances cannot be deleted.** This applies wherever the instances are, in this project or elsewhere. Quilltap names the holders and offers to detach them all first.

## If something goes wrong

**A character cannot find an item on the shelf.** Check whether the project's roster excludes them (**Allow Any Character** off). Also check that the chat actually belongs to this project.

**An item marked as a default was not carried.** Defaults apply only when a character arrives in a chat. Use **Reset to defaults** in the **Carrying now** pane to apply them now.

**The Inventory card is empty.** A new project has no items. Click **+ New Item** in the card to add the first one.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/prospero/:id")`

## Related Pages

- [The Inventory](inventory.md) — the full Inventory, including character shelves and Quilltap General
- [Project Characters](project-characters.md) — the roster that decides who may use the shelf
- [Project Wardrobe](project-wardrobe.md) — the project's shared garments
- [Project Files](project-files.md) — the project's document store, where the shelf lives
