---
url: /prospero/:id
---

# Project Wardrobe

> **[Open this page in Quilltap](/prospero)**

A project's wardrobe holds clothing that belongs to the project as a whole instead of to one character: a household livery, a regiment's greatcoat, masks handed out at a party. Items are stored in the project's own document store and are available to every character in that project's chats, so you create each garment once instead of copying it into every character's wardrobe. For how garments, outfits and slots work in general, see [The Wardrobe](wardrobe.md).

## Where to find it

Open a project in Prospero (the projects screen) and expand the card titled **Wardrobe**. Its title shows the number of items, for example **Wardrobe (6)**. It is the same browser that [the Wardrobe](wardrobe.md) dialog shows when you pick the project in its **Wardrobe:** dropdown, with the same search, **Items** and **Outfits** tabs, slot filters, **Sort**, **Show archived**, **Never worn**, item editor and **⋮** menu on every row.

## Where a character's garments come from

A character's wearable garments come from four places, nearest first:

1. **The character's own vault.** Their personal garments, kept in the document store Quilltap keeps for that character.
2. **Their groups' wardrobes.** Shared garments of the [groups](groups.md) they belong to. These go with the character into every chat.
3. **The project's wardrobe.** This page.
4. **Quilltap General.** Shared garments available to every character in every chat. These are also called shared items or archetypes.

When the same garment (the same identity) appears in more than one place, the nearer place wins. A character's own garment outranks their group's, which outranks the project's, which outranks Quilltap General. Project garments are available only in chats that belong to the project. Outside the project they are not offered.

The project's [character roster](project-characters.md) also applies. If **Allow Any Character** is off, a character who is not on the roster cannot browse or put on the project's garments with their own wardrobe tools.

## Garments worn by default

Mark a project garment as a default and every character who joins a chat in the project arrives wearing it. This applies when the character is part of the new chat, when you use **Add Character** during a chat, and when two chats are merged. It is the way to put a whole cast in the same uniform without dressing each one by hand.

To mark a default, tick the default checkbox in the item's editor (its label reads "Worn by default by every character who can reach this item"), or use the star entry on the item's **⋮** menu (**★ Mark as default outfit item**). Use this sparingly, and only for true uniforms.

A default reaches every character who can reach the item. There is no per-character opt-out. A copy of the garment in a character's own wardrobe is a separate garment with its own identity, so it does not hide the project's one. To stop a default, unmark it (**☆ Unmark as default**), which stops it for everyone.

Defaults layer instead of replacing each other. A character with a default coat of their own keeps it and also wears the project's waistcoat. A default outfit (a composite, such as a "House Livery" made of coat, waistcoat and boots) is expanded into its component garments, so the character is dressed in the pieces.

## What you can do from the card

- **Create an item.** Click **+ New Item**. The editor asks for a **Title**, the slot types it covers (top, bottom, footwear, accessories, hair), an optional **Appropriateness** note (200 characters at most), an optional **Portrait Cue**, and a **Description**. The title is required. For an outfit, you also choose the existing items it gathers. The **Portrait Cue** is a short, literal phrase (200 characters at most) that image generation uses in place of the title when the bare name does not produce the right picture. The description is for people and is never sent to the image model.
- **Edit, duplicate, move or copy** an item from its row and its **⋮** menu: **Edit**, **Duplicate**, **Move to another wardrobe…** and **Copy to another wardrobe…**.
- **File items in folders.** Use **New folder**, **Move to folder…** or **Copy to folder…**, or **Select** several items at once. An outfit asks whether its components should go along. Folders are for browsing only and change nothing about who can wear what.
- **Generate a picture** with **Generate image** on the **⋮** menu, or from the editor's **Picture** section. See [Wardrobe Images](wardrobe-images.md).
- **Archive** an item from the **⋮** menu. An archived item disappears from the project's wardrobe lists and the outfit composer, and it is never offered to a character choosing their own outfit. The file stays where it is. Tick **Show archived** to see archived items, which carry an **archived** badge. **Restore from archive** brings one back. A character already wearing an archived item keeps wearing it.
- **Delete** an item from the **⋮** menu, after confirmation. References to it in existing chats are cleaned up. Outfits that included it continue without it.
- **Edit the Dressing Instructions.** See below.

Project garments can have pictures too. Because no one in particular wears them, they are drawn catalog-style, on a dress form or laid flat.

## Dressing Instructions

The card has a collapsible **Dressing Instructions** panel above the item list. It edits an optional `instructions.md` in the project's `Wardrobe/` folder. This is a standing note, written to the character in the second person, that is used when a character chooses their own opening outfit (the **Let character choose** option under **Starting Outfit** when a chat starts). The nearest set of instructions wins: the character's own first, then their groups', then the project's, then Quilltap General. The search stops at the first one found. The summary row of the panel says whether instructions are on file. The same panel appears in the Wardrobe dialog when you pick the project.

## One wear history across all borrowers

A shared garment has one wear history for everyone who borrows it. If three characters wear the project's dinner jacket over a season, it shows a single count, and the item's editor shows each borrower's wear history under **Wear history**. [The Wardrobe](wardrobe.md) page explains what counts as a wear.

## The files

Each project wardrobe item is a Markdown file in a `Wardrobe/` folder inside the project's own document store. That store is the one the Scriptorium lists as "Project Files: (project name)". Character vaults and Quilltap General use the same `Wardrobe/` layout, so you can move an item between places by moving its file.

An item file starts with a block of YAML frontmatter that holds its metadata: title, slots covered, an optional appropriateness note, and whether it is a default. The description follows below. Subfolders of `Wardrobe/` are folders of garments, so `Wardrobe/Livery/Coat.md` is an item filed under "Livery". You can organize items in the Scriptorium or in the browser, and each sees the other's changes. The exception is `Wardrobe/images/`, where item pictures are kept. Outfits work as they do in personal wardrobes: Quilltap works out which slots an outfit covers from its components, and it refuses an outfit that would contain itself.

## If something goes wrong

**A character cannot wear a project garment.** Check that the chat belongs to the project, and that the character is on the roster if **Allow Any Character** is off. An archived garment is not offered.

**A default garment was not put on.** Defaults are applied when a character arrives in a chat. A chat that is already running keeps what the characters wear.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/prospero/:id")`

## Related Pages

- [The Wardrobe](wardrobe.md) — the full wardrobe system, including character vaults and shared items
- [Wardrobe Images](wardrobe-images.md) — pictures of garments and outfits
- [Project Characters](project-characters.md) — the roster that decides who may use the project's wardrobe
- [Project Inventory](project-inventory.md) — the project's shared shelf of things to carry, as opposed to wear
- [Project Scenarios](project-scenarios.md) — the same tiered idea, for opening scenes
- [Projects Overview](projects.md) — the main project documentation
- [Project Files](project-files.md) — the document store where wardrobe files live
- [The Scriptorium](mount-points.md) — browsing and editing document stores directly
