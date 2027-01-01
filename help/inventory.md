---
url: /salon
---

# The Inventory

> **[Open this page in Quilltap](/salon)**

The Inventory keeps track of the objects your characters carry: a sword, a lantern, a signet ring. What a character carries is told to the model on every turn, so the character stays aware of it, and it is added to the character's appearance in pictures. Pascal the Croupier (the part of Quilltap that also runs dice and custom tools) looks after it.

The Inventory is separate from [the Wardrobe](wardrobe.md). The Wardrobe holds what a character wears. The Inventory holds what a character has on them or with them. A cloak goes in the Wardrobe. The dagger hidden in its lining goes here.

## Where to find it

- **From the menu:** open **Objects** and choose **Inventory**. It opens as a workspace tab where you can browse and edit every shelf.
- **In a Salon chat:** each character's card in the participant list has a small inventory button (its tooltip reads "Open (name)'s inventory"). It opens the Inventory for that character in that chat, with a **Carrying now** pane beside the list and an **Equip** button on each row.
- **On a character's page in Aurora:** open the **Appearance** section. The **Inventory** card there has an **Open inventory** button and says what the character carries by default when they arrive in a chat.
- **On a project's page in Prospero:** the **Inventory** card browses the project's own shelf. See [Project Inventory](project-inventory.md).

The dropdown labeled **Inventory:** at the top of the tab or dialog chooses what you are looking at: a character, **Quilltap General**, a project, or a group. Objects are listed alphabetically by title (or by name if there is no title), ignoring capitals and a leading "The". The **Sort** menu beside the **Items**, **Kits** and **Archetypes** tabs changes this: **Name** is the alphabetical order, and **Newest** puts the most recently created first. The choice is not remembered after you close the tab or dialog.

### Star the items you use most

Each row has a star in front of it. Click the empty star (☆) to star an item, a kit or an archetype, and click the filled star (★) to remove it. Starred rows are listed first, above everything else in the same folder, under either **Sort** order. Starred items are also listed first, with a small star beside them, in the pickers: **Take up…**, the kit member list, the archetype list of **+ From archetype**, and the inventory picker in Pascal's Workbench. That last one still puts the kind of item the action needs first, and starred items lead within each kind.

- The star belongs to the item, not to a character. If you star an item on Quilltap General, a project's shelf or a group's shelf, every character who can reach it sees it starred.
- You can only change the star on the shelf the item is kept on. When a character's list shows an item borrowed from a shared shelf, the row shows a filled star if the item has one, and you cannot click it. Pick that shelf in the **Inventory:** dropdown to change it.
- An instance does not take its archetype's star. Star the instance itself.
- A copy of a starred item is starred too, and a starred item stays starred when you move it.
- The star only changes the order of your lists. Characters are not told about it, and it has no effect on what they carry.

The lists update on their own. If a shelf changes while you have it open, whether you changed it in another window, a character changed it, or a Pascal tool did, the lists, folders and pickers redraw to match.

## Where items are kept

An item lives on one of four shelves. Each shelf is an `Inventory/` folder in a document store, with one `.json` file per item. You can also read and edit these files in [the Scriptorium](mount-points.md).

1. **A character's own inventory.** It is kept in their character vault (the document store Quilltap keeps for that character), and only that character can carry from it.
2. **A group's inventory.** It is kept in the group's store, and every member of the group can reach it.
3. **A project's inventory.** It is kept in the project's store, and every character in that project's chats can reach it. If the project keeps a roster that leaves a character off, that character's own tools cannot use the shelf. You can still hand them its objects yourself. See [Project Characters](project-characters.md).
4. **Quilltap General.** This shelf is available to every character in every chat.

When you browse a character, you see everything within their reach, merged: their own shelf first, then their groups', then the project's (when you are in a chat that has a project), then Quilltap General. Items from a shared shelf carry a badge naming where they are kept. If two shelves hold items with the same identity, the nearer shelf wins. Between two shelves at the same distance, the older membership wins: the group the character joined first, or the project's own store ahead of other stores linked to the project.

## Quilltap General

Quilltap General is the shelf every character in every chat can use. It suits common things such as coins, torches and rope, so you do not need duplicates for each character. Choose **Quilltap General** in the **Inventory:** dropdown to edit it directly. Every item there has the full **⋮** menu, and **+ New Item** creates items straight onto it. It is also a good home for archetypes (see below) that everyone shares.

## What an item is

Every item has a **Name**, which says what it is ("sword"). It may also have a **Title**, which says what this particular one is called ("Excalibur"). When both exist, Quilltap shows the title with the name in parentheses.

Each item has two descriptions, written for two different readers:

- **What the characters know about it.** The model reads this on every turn while the item is carried, for example "A broad blade of pattern-welded steel…". An item with no description is carried silently: the model is told nothing about it. The list and the **Carrying now** pane mark such items.
- **How it should be drawn.** These are hints for image generation. While the item is carried they are added to the character's appearance, so story backgrounds and the image tool show it ("carrying a longsword with a jewelled pommel"). Avatars show it only if **Show in avatar** is also on. Keep it short and visual. If you leave it empty, the item does not appear in any picture of the character. The item's own picture falls back to its description, title or name.
- **Show in avatar.** Whether the item is drawn into the character's avatar while carried. An avatar is a head-and-shoulders portrait, so turn this on only for things that would be seen there, such as spectacles, a hat or a pipe. It is off by default. With it off, picking the item up or putting it down never causes a new avatar to be painted.

The other fields:

- **Equipped by default.** The character carries the item automatically when they arrive in a chat.
- **Carried at most.** How many items of one sort a character may carry at once in one chat. "One sort" means items with the same name, ignoring capitals, so two magic bows count together even if they have different titles. The value runs from 1 to 999 and the default is 1.
- **Can be copied.** Whether the item may be duplicated (**Duplicate** on its **⋮** menu) or copied to another shelf or folder. This is off by default, so a unique object stays unique. Moving an item and making an instance of an archetype are always allowed.
- **Glyph.** The small icon shown in lists, in the **Carrying now** pane and beside a character's messages: an **Emoji**, and optionally an **SVG** drawn in its place. In the **Emoji** field you can type a colon and part of an emoji's name, such as `:mask`, and pick from the list that opens (arrow keys and Enter or Tab, or click), or type the full name with a closing colon, such as `:performing_arts:`, to insert it at once. Any short text up to 16 characters is also accepted. An SVG is a small drawing stored as text. Paste its code into the **SVG** box, or choose **Choose file…** to load a `.svg` file from your computer; the file is read in your browser and nothing is uploaded. It can be at most 16 KB, and the meter under the preview shows how much you are using. When it saves, Quilltap removes anything that could run or load from elsewhere: scripts, styles, embedded web content, event handlers and links to outside files. An SVG drawn in one color using `currentColor` (or with no color set) takes the color of the text around it, so it suits light and dark themes; one with its own colors keeps them. **Clear** removes the SVG. The emoji is kept when you add an SVG and is still used wherever only text can appear. An instance of an archetype has an **Inherit** checkbox beside each of the two, as for its other fields. Characters never see the SVG: one that reads the item's file with its document tools sees `[an SVG glyph, not shown]` in its place.
- **Folder.** Where the item is filed for browsing (see Folders below).
- **Metadata.** A JSON object for your own notes: weight, charges, the smith's name. Quilltap does not read it.
- **Pictures.** See Pictures below.

Click **+ New Item** to create one. The footer also has **+ New Kit**, **+ New Archetype** and **+ From archetype**.

## A title may not borrow a name

When a character's tool, a custom tool or a message placeholder asks for an item by a word, Quilltap looks first for a matching id, then a matching **Title**, then a matching **Name**, and stops at the first hit. So a title that equals some other item's name would answer in that item's place. If you gave a pencil the title "tape measure", every request for a tape measure would find the pencil, and nothing would warn you. Quilltap therefore refuses such a title when you create an item, retitle it, or rename an item that has a title. The message says which of two rules applied:

- **The title is a name.** It matches the name of any item within reach, including the item's own name. "Lantern" is refused for an item whose name is "lantern", and "Sword" is refused for an item named "pencil" if a sword exists.
- **The title is a word that a custom tool's gate asks after, and that word already finds a different item.** A custom tool can restrict who may use it by checking for an item. A second item titled with the same phrase would take the gate away from the first.

The refusal names the title, every conflict and the tool involved. The comparison ignores capitals, extra spaces and accents. Apostrophes count.

There is one exception. If a gate asks for a phrase that currently finds nothing else, an item titled with that phrase is the thing the gate means, and the title is allowed. Pascal records this in the log.

Retitling an item away from a gate's phrase is never refused, and neither is archiving, deleting or moving it. Pascal does note the effect: the gate may now find nothing (the tool has gone dark), find a different item, or be unverifiable because a shelf or a tool file would not open.

Edits made directly to an item's file, by a character's document tools or by you in the Scriptorium, are checked the same way. A retitle, an archive, a restore, a deletion, or a move into or out of `Inventory/` all count. A new description or a new folder does not. If Quilltap cannot read something it needs for the check, it refuses the title and says what it could not read. An item with no title is never refused.

## Archetypes and instances

A shared shelf often holds the idea of a sword rather than one particular sword. An **archetype** is such a class of item. You can edit, browse and instantiate it, but it is never carried. Create one with **+ New Archetype**, or tick **Archetype** in a new item's editor.

An **instance** is a real item made from an archetype. It inherits everything from the archetype except the fields you override. For example, "Excalibur" can be an instance of "Sword": it takes the archetype's description and drawing hints, and overrides the title. Make one with **Instantiate…** on the archetype's **⋮** menu or with **+ From archetype** below the list, and choose which shelf it goes on.

- In an instance's editor, each inheritable field shows the archetype's value in italics, with an **Inherit** checkbox. Clear the checkbox to give the instance its own value. Tick it again to follow the archetype.
- If you edit the archetype, every instance that has not overridden that field changes with it.
- **Detach from archetype…** (on the instance's **⋮** menu) copies the current values into the instance, which then stands alone.
- An archetype cannot be deleted while anything derives from it. Quilltap tells you how many instances exist and who holds them, and offers **Detach all and delete**, which turns every instance into a standalone item and then deletes the archetype. If an instance cannot be changed, or the archetype cannot be deleted, the archetype is kept and its instances still follow it. If one of them cannot be put back that way, the message names it; it keeps all its details. If one of the holders is an archived character, the delete is refused and the character is named. Archived characters' vaults are sealed, so restore the character first.
- An instance and its archetype may live on different shelves. Moving either one keeps the link.

## Kits

A kit is a named loadout that is picked up or put down in one action, such as a burglar's kit of lockpicks, a dark lantern and soft shoes. Create one with **+ New Kit** and tick its **Members**.

- A kit is never carried itself. In a chat it shows as **all**, **some** or **none** of its members carried.
- **Equip** on a kit takes up every member. If any member would break its **Carried at most** limit, nothing is taken up and Quilltap names the item and the limit.
- A kit may include archetypes. Equipping it then gives the character their own instance of each, kept in their own vault. A character who already has a spare instance of that archetype uses it instead of getting another. This is how a "starter kit" on a project shelf works.
- **Unequip the kit** puts every member down. Instances the kit made are kept.
- A kit cannot contain another kit.

## Carrying things in a chat

What a character carries is tracked per chat, as outfits are. When you open the Inventory from a participant card, the **Carrying now** pane shows that character's load in that chat:

- **Unequip** beside a carried item puts it down. An item with no description is labeled "silent".
- The kits within reach show their **all**, **some** or **none** state, with **Equip** and **Unequip** for the whole kit.
- **Take up…** opens a picker of everything within reach that is not already carried, with pictures.
- **Reset to defaults** asks for confirmation, then discards this chat's choices for this character and carries exactly the items marked **Equipped by default**. If Quilltap cannot read the character's record, or any inventory within their reach, at that moment, you see an error and nothing changes. Try again.

Each row in the list also has **Equip** (or **Unequip**). Archetypes and archived items cannot be carried. Use the **Equipped only** checkbox to show only what is carried.

A row of small glyphs appears under a character's name beside their messages in the Salon, showing what they carry. Hover over one to see the full name and description.

Each time items are equipped or put down, Pascal posts a short system message in the chat, such as "Vivienne takes up Excalibur and a signet ring." If the character's avatar is redrawn per chat, it is redrawn with the new items.

## Giving an item to another character

When more than one character is in the chat, the **⋮** menu of each of a character's own items has **Give to…**. Choose it, then choose a name from the list. The item moves from the giver's vault to the receiver's and keeps its identity. The giver stops carrying it in every chat, and the receiver decides for themselves whether to take it up. Pascal posts a line in the chat ("Vivienne hands the lantern to Marcus"). Use **Back** or the left arrow key to return to the main menu without giving anything.

This does the same as a character calling `inventory_give` on their own. The same rules apply. Only items from the giver's own vault can be given. You cannot give an item borrowed from a shared shelf, a kit (give its contents one by one), an archetype or an archived item. An archived character cannot receive anything. A character gives by name. If two others in the chat go by that name, a disguise's name included, the gift is refused and nothing is given. A character who shares a name with one other character gives to the other one. If a gift is refused for the name, hand the item over yourself with **Give to…**. If the hand-over is refused, nothing changes. It is refused when the vault of either character is frozen in the Scriptorium. In an autonomous room, a vault that is frozen before the turn is saved undoes the gift: the item stays with the giver, and a note in the chat says so.

## Equipped by default and arrival

When a character arrives in a chat (a new chat, being added or brought back, or two chats merged), they take up every item within reach that is marked **Equipped by default** and is not archived or an archetype. A kit marked this way brings its members. A continuation of another chat, or a merge, carries over exactly what they carried there instead.

Defaults apply only at arrival. A chat that existed before you changed something, or one where you have already changed what is carried, is left as it is. Use **Reset to defaults** when you want the defaults back. A default on a shared shelf reaches everyone who can reach that shelf, so a project item marked this way is carried by every character in every chat of that project.

## Letting a character choose what to carry

A character whose **Starting Outfit** is set to **Let character choose** also decides what to carry. After they dress, a model looks over everything within their reach (their own shelf, their groups', the project's if the roster admits them, and Quilltap General). It considers the scenario, the character, any subprompts and what they just put on, then picks what suits the occasion. Items marked **Equipped by default** are offered as what the character usually carries and are kept unless the scene makes it absurd. Walking in empty-handed is a valid result. Archetypes are not offered, but kits are.

This happens at every arrival where the choice is offered. It overrides a continuation's carry-over because you asked for a fresh decision. The model used is the one set as the **Green Room Wardrobe Model (Optional)** in the cheap LLM settings. If you leave it unset, the cheap LLM is used. If the choice fails or takes more than a minute, the character takes their defaults, and nothing is announced in the chat. This is a model call, so it can add a small cost to each arrival.

## What the characters are told

While a carried item has a description, each turn ends with a short section for the model:

```
## Carried and equipped

Excalibur (sword): A broad blade of pattern-welded steel…
Dark lantern: Shuttered on three sides; it throws a narrow beam.
```

It comes after the recalled memories and any [progressions](character-progressions.md). It is absent when nothing carried has a description. The same section goes into the character's greeting at the start of a chat, and [Carina](carina.md) answers with it in view.

## Pictures

Each item can keep pictures, stored in `Inventory/images/` beside it. In the item's editor, **Upload…** adds your own (JPEG, PNG, GIF, WebP, AVIF and SVG files up to 10 MB), and **Generate** draws the item as a still life using your image profile, working from its drawing hints, or its description, or its name. [The Concierge](the-concierge.md) can retry on another image profile if the provider refuses. Generating calls a paid image model, so it costs money each time. **Delete** under a picture asks first, because a deleted picture cannot be restored and a generated one would have to be drawn and paid for again.

One picture is the item's current one. Pictures are for choosing items: they appear in the **Take up…** picker, the instantiate picker, the kit member picker and the transfer dialog, and in the item's editor and full-screen viewer. Elsewhere an item shows its glyph. An instance with no pictures of its own shows its archetype's. This includes a new duplicate or copy of an instance, and an instance whose last own picture you delete.

## Folders

An inventory is a folder tree under the same rules as the Wardrobe: up to eight levels deep, the name `images` is reserved, and sibling folder names must be unique regardless of case. The folder bar has **New folder**, rename and delete. Deleting a folder moves its contents up one level and never deletes them.

An item's **⋮** menu has **Move to folder…**, and **Copy to folder…** for items that can be copied. The copy is a new item that nobody carries until it is equipped. Choose **Select** on the folder bar to tick several items and move or copy them together. In the item editor, **Folder** is a list of the shelf's folders, and you can type a new path. Folders are real folders in the document store, so rearranging them in the Scriptorium rearranges them here. Folders affect browsing only, never what anyone carries.

## Moving and copying between shelves

An item's **⋮** menu has **Move to another inventory…** and **Copy to another inventory…**. The item keeps its folder path. Moving keeps the item's identity, so every chat that carries it keeps carrying it. Copying makes a new item and is refused if the item cannot be copied. An instance moved elsewhere still follows its archetype. An item moved out of a character's reach stops counting as carried. If the same item is moved somewhere else at the same moment (for example, from another window), only one move goes through, and the other is refused with nothing changed. A move is also refused, with nothing changed, if the item is edited while it is being moved. Move it again to take the edit along.

Kits are kept intact. If you send a kit to a shelf from which it could not reach all its members, the move is refused and the members it would lose are listed. Moving an item that a kit names onto a shelf that kit cannot reach is also refused, naming the kit. Move the kit first, or take the item out of the kit.

If you duplicate an item's file in the Scriptorium, the copy has the same identity as the original. Quilltap uses the file whose name matches the item. If both names match, it uses the one with the later `updatedAt` date inside the file, and if those are the same, as they are in a fresh copy, the one whose path comes first in alphabetical order. Editing and archiving change that file and leave the other alone. Deleting the item, or moving it to another inventory, is refused until you delete the other file or give it an `id` of its own in the Scriptorium. The message names the files, and nothing is deleted or moved.

## Using menus from the keyboard

Every **⋮** menu works from the keyboard. The arrow keys move between entries, **Home** and **End** jump to the first and last, and **Escape** closes the menu. A submenu such as **Give to…** opens with Enter or the right arrow key, and the left arrow key goes back.

## Archiving

**Archive** puts an item away without deleting it. An archived item is not carried in any chat and cannot be taken up. Archiving an item puts it down for every character who was carrying it, so restoring it later does not put it back in anyone's hands. Tick **Show archived** to see archived items, and use **Restore** to bring one back. An archived archetype still supplies its instances.

## What characters can do for themselves

A character can manage their own inventory with eight tools. All of them need a model that supports tool use.

| Tool | What it does |
|---|---|
| `inventory_list` | Lists what the character carries and can reach, marking each as **equipped** (on them in this chat), **carried** (in their vault but not equipped) or **reachable** (on a shared shelf, read-only). |
| `inventory_read` | Reads one object in full: both descriptions, metadata, its archetype, how many may be carried, and a kit's members. |
| `inventory_equip` | Takes up one to eight objects or kits. If one would break a limit, nothing changes and the character is told why. Naming an archetype makes an instance of it in the character's own vault and takes that up; the limit is checked first. (Before version 4.16 this was a separate tool, `inventory_pick_up`.) |
| `inventory_unequip` | Puts objects down. A kit puts down all its members. |
| `inventory_create` | Makes a new object of their own. It is never an archetype, kit or copyable item. The character is asked to give drawing hints of 200 characters or fewer, because an item without hints is invisible in pictures. |
| `inventory_update` | Edits one of their own objects. Shared objects cannot be edited this way. On an instance, a change is an override. |
| `inventory_archive` | Archives or restores one of their own objects. Archiving also puts it down in every chat. |
| `inventory_give` | Gives one of their own objects to another character in the chat. |

A character can refer to an object by its id, its title or its name, ignoring case. A new or picked-up object lands at the top level of their vault, where you can file it.

However many of these a character uses in one reply, Pascal posts one line at the end ("Vivienne takes up a compass and picks up a magic bow"). A gift gets its own line.

## Letting a character manage their inventory

The **Manages inventory** setting controls whether a character gets these tools. Find it on the character's page in Aurora, in the **Abilities** section, in the **Wardrobe & inventory** card, next to **Dresses themselves** and **Creates outfits**. It is on by default. Turning it off removes the whole set, including `inventory_list`. [The Brahma Console](brahma-console.md) and [the Scenario Builder](scenario-builder.md) never offer these tools.

The [`self_inventory`](character-system-transparency.md) tool is not part of this set and cannot pick anything up or put anything down. It is a character's look at their own settings. Its `holdings.inventory` part does report how many objects, kits and archetypes are within reach, how many are carried in this chat, and which shelves they came from.

## Custom tools and the Inventory

[Custom tools](custom-tools.md) can use inventory too. A tool's outcome table or its "who may reach for it" gate can ask whether the rolling character has an object **equipped**, **carried**, **reachable** or **absent**, or how many of a kind are equipped. A message can quote `{{inventory.sword.title}}`. A roll can use dice named in a sword's metadata. A side effect can equip, unequip or pick up objects for the roller. All of this applies only to the character who rolled, and a run that nobody made has no inventory. [Pascal's Workbench](pascals-workbench.md) builds and tests such tools, with a mock inventory on the Proving Bench.

## If something goes wrong

**A character does not mention an item they carry.** Check that the item has a description. Items with none are carried silently. Also check that the character is actually carrying it in this chat: open their **Carrying now** pane.

**An item does not appear in pictures.** The **How it should be drawn** field is empty. Fill it in.

**An item appears in story backgrounds but not in the character's avatar.** **Show in avatar** is off for it. Turn it on in the editor, then change the character's outfit or use the regenerate button on their portrait.

**An item is not carried when I start a chat.** It needs **Equipped by default**, and it must be within the character's reach. A project shelf is closed to a character that the project roster leaves off. Defaults apply only when the character arrives.

**The Equip button is missing.** Archetypes and archived items cannot be carried. Also, Equip appears only when the Inventory is opened from a chat with a character chosen.

**"Equip" was refused with a limit message.** The item's **Carried at most** value is reached for that name. Put one down or raise the limit.

**I cannot save a title.** The title matches another item's name, or a custom tool's gate. The error names the conflict. Choose a different title.

**I cannot delete an archetype.** Instances still exist. Use **Detach all and delete**, or delete the instances first.

**I cannot copy an item.** **Can be copied** is off for it. Turn it on in the editor if you want copies.

**Give to… is missing.** It appears only on a character's own single items, in a chat with at least one other character, and not for kits, archetypes, archived items, or items borrowed from a shared shelf.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon")`

## Related Pages

- [Project Inventory](project-inventory.md) — a project's shared shelf
- [The Wardrobe](wardrobe.md) — what characters wear, as opposed to what they carry
- [Pascal's Workbench](pascals-workbench.md) — building custom tools
- [Custom Tools](custom-tools.md) — tools that read and change what a character carries
- [The Scriptorium](mount-points.md) — where the `Inventory/` folders live as files
