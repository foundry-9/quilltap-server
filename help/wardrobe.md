---
title: The Wardrobe
url: /aurora
tags: [characters, wardrobe, outfit, clothing, appearance, tools, image, import, vision, folders, history, rollback, pronouns, pronoun guidance, portrait cue, image prompt, optimize, optimizer]
---

# The Wardrobe

> **[Open this page in Quilltap](/aurora)**

The Wardrobe records what each character wears. Instead of one block of text describing a character's clothes, every garment is a separate item with a title, a description and one or more slots. You can change one piece at a time, build reusable outfits, and let characters dress themselves during a chat. What a character is wearing also feeds into the chat's announcements and into any picture drawn of them.

## How the Wardrobe works

A **wardrobe item** is one garment, accessory or hairstyle. Items are stored in a wardrobe, which belongs to a character, a group, a project, or Quilltap General (the shared collection available to everyone). A character can wear items from several of these wardrobes at once. See "Where a character's garments come from" below.

What a character is wearing is stored per chat. A character can wear a ballgown in one chat and workshop overalls in another.

Each item covers one or more of five **slots**:

| Slot | What it covers | Examples |
|------|----------------|----------|
| **Top** | Upper body | Blouses, jackets, waistcoats, cloaks |
| **Bottom** | Lower body | Trousers, skirts, kilts |
| **Footwear** | Feet | Oxfords, riding boots, slippers |
| **Accessories** | Everything else | Hats, gloves, jewelry, scarves |
| **Hair** | A hairstyle | Braids, a chignon, waves, a wig |

A slot can hold several items at once, for example a t-shirt under a sweater. Quilltap does not enforce an order, so list inner layers first when it matters.

### The Hair slot

The Hair slot holds a hairstyle, not the character's natural hair. Natural color, length and texture belong in the character's physical description.

- An empty Hair slot means the hair is natural. Quilltap says nothing about it, in announcements or in pictures. Other empty slots are reported (for example "barefoot").
- Hats are Accessories. A hat and a hairstyle can be worn together.
- A hairstyle in the Hair slot takes precedence over the natural hair in the physical description. If the description says "straight" and the slot holds "voluminous curls", the curls are used in portrait prompts and backgrounds.
- Taking off all clothing does not remove the hairstyle.

## Opening the Wardrobe dialog

Open **Objects** and choose **Wardrobe**. This works from any screen with the navigation menu. In a character's Aurora page, the **Open wardrobe** button in the **Wardrobe** card (in the **Appearance** section) opens the dialog with that character selected. The dialog also opens from a character's card in a chat.

The dropdown at the top lists every wardrobe you can browse: each character, **Quilltap General**, each project and each group. Choose one to see it.

- For a character, you see everything the character can wear, merged from all their wardrobes.
- For a shared wardrobe (General, a project or a group), you see only what hangs in it, and you can edit, star, duplicate, move, copy and delete its items right there. There is nobody to dress in that view, so the wear controls and the right-hand column are hidden.

The item list has a **Search wardrobe…** box, **Items** and **Outfits** tabs (single garments and outfit bundles are listed separately), slot buttons (**All**, **Top**, **Bottom** and so on) and a **Sort** menu. Each row has a **⋮** menu: **Edit**, **Generate image**, **Mark as default outfit item** (or **Unmark as default**), **Pronoun guidance** (see "Set pronoun guidance from the item menu" below), **Duplicate** (the copy gets "(copy)" in its title; duplicating an outfit keeps the same component pieces), **Archive**, **Move to folder…**, **Copy to folder…**, **Move to another wardrobe…**, **Copy to another wardrobe…** and **Delete**. Rows you cannot manage show fewer entries. The menus work with the keyboard: arrow keys move, **Home** and **End** jump to the ends, **Escape** closes the menu.

### Star the items you use most

Each row has a star in front of its title. Click the empty star (☆) to star an item or an outfit, and click the filled star (★) to remove it. Starred items are listed first, above everything else in the same folder, whichever order **Sort** is set to. Among themselves they follow that order too. Starred items and outfits are also listed first, with a small star beside them, wherever you pick one from a list: the **Wear an outfit…** pull-down, the per-slot **+** pickers, the component list in the outfit editor, and the wardrobe picker in Pascal's Workbench. In the pickers that group items (by slot, or outfits apart from garments), starred items come first within each group.

- The star belongs to the item, not to a character. If you star an item in Quilltap General, a project or a group, every character who can reach it sees it starred.
- You can only change the star in the wardrobe the item is kept in. When a character's list shows an item borrowed from a shared wardrobe, the row shows a filled star if the item has one, and you cannot click it. Pick that wardrobe in the **Wardrobe:** dropdown to change it. The same goes for the pieces listed under an outfit: star a piece from its own row.
- A copy of a starred item is starred too, and a starred item stays starred when you move it.
- The star only changes the order of your lists. Characters are not told about it, and it has no effect on what they wear.
- In an item's file in the Scriptorium, the star is `starred: true` in the frontmatter.

The lists update by themselves if the wardrobe changes while the dialog is open, whether you changed it in another window or a character changed it with a tool.

## Creating a wardrobe item

1. Open the **Wardrobe** dialog and choose a wardrobe from the dropdown.
2. Click **+ New Item**.
3. If you are on a character's wardrobe, use **Add to** to choose where the item is stored: **This character** (the default), **Shared — everywhere** (Quilltap General), or **Shared — this project** (offered only when you opened the dialog from a chat that belongs to a project). On a shared wardrobe there is no choice: the item goes into the wardrobe you are viewing.
4. Choose **Single garment** or **Outfit bundle** (see "Outfits (composite items)" below), then choose the slot or slots it covers.
5. Enter a title (for example "Burgundy velvet smoking jacket") and a description. Characters read the description when they refer to the item.
6. Optionally enter a **Portrait Cue** (see below).
7. Optionally set **Pronoun Guidance** (see below).
8. Save.

Editing an item keeps it in the wardrobe where it already lives. The editor also shows **Wear history** (see "Wear counts") and an **Image** section (see "Pictures of garments").

### Portrait Cues

A **Portrait Cue** is a short, plain description of how the item should look in a picture. When Quilltap draws a character (an avatar or a Lantern backdrop), it tells the image model each worn item's Portrait Cue if there is one, and otherwise the item's title. The long description is never sent to the image model, so a paragraph of costume prose is not copied onto the canvas.

Write a cue that is literal and visual, not lavish: "intricate burnished-gold circular insignia on the left shoulder", not a paragraph of lore. Keep it under 200 characters, because the cues for everything a character wears are joined into one list. Image models cannot reliably draw a specific symbol, but they follow relative complexity well: "intricate, many-ringed gold glyph" for a senior rank and "small, simple gold glyph" for a junior one. Placement words like "on the left shoulder" are suggestions the image model may ignore. A cue gives the impression of a symbol, not an exact copy. If you need exact artwork, generate the portrait without it and add the artwork afterward. A cue changes only what the image model is told. The title and description are unchanged elsewhere.

When a character creates an item with `wardrobe_create`, it is told to supply a cue. If a character-made item has a good description but no cue, open it and add one.

### Polishing all cues at once

To review every cue in a wardrobe:

1. Browse the wardrobe you want to review (a character, a group, a project or Quilltap General).
2. Click **Polish portrait cues** at the foot of the list, then **Begin the review**.
3. Your cheap LLM (the inexpensive background model) compares each cue with its description. It proposes filling blanks, revising cues that no longer match, and trimming long ones. This calls a model, so it costs a small amount.
4. Edit any proposed cue, then choose **Make all** or **Let me choose** (tick the ones you want, then **Apply chosen**).

Only that wardrobe's own items are reviewed. Archived items and outfits made of other items are skipped. Nothing changes until you confirm. If part of a large wardrobe was not read, the dialog says how many items were skipped; run it again to pick them up.

## Pronoun Guidance

A shared wardrobe can hold both ball gowns and morning suits. **Pronoun Guidance** says which characters an item is meant for, so the Wardrobe does not offer it to others.

In the item editor, under **Appropriateness**, tick the pronouns the item is for: **He/Him/His**, **She/Her/Her**, **They/Them/Their**, **It/It/Its**. Tick as many as apply.

- An item with no guidance is offered to everyone. All older items are like this.
- An item with guidance is offered only to characters whose pronouns it lists.
- A character with no pronouns set, or custom pronouns, is offered everything.
- Guidance affects what is offered, not what is allowed. A character who asks for an item by name can wear it, and anything already worn stays visible.

The filter is on by default in these places:

- The Wardrobe dialog, through a **Pronoun-aware** checkbox with a count of items held back. Untick it to see everything. It appears only for characters with one of the four standard pronoun sets, and not when you browse a shared wardrobe.
- The starting-outfit panel of a new chat (beside **Clear all**).
- The **Let character choose** option when a chat starts: the model sees only offered items.
- The character's own `wardrobe_list` tool, which reports how many items it held back. The character can pass `pronoun_aware: false` to see all. `wardrobe_create` and `wardrobe_update` accept `pronoun_guidance`.

Each row notes its guidance (for example "For He/Him/His, They/Them/Their"). In an item's file in the Scriptorium, guidance is the `pronounGuidance` list in the frontmatter, for example `pronounGuidance: [she, they]`. Unrecognized values are ignored.

## Set pronoun guidance from the item menu

You can change an item's pronoun guidance from the list, without opening the editor.

1. Open the item's **⋮** menu.
2. Choose **Pronoun guidance**.
3. Choose **Everyone**, or one of **He/Him/His**, **She/Her/Her**, **They/Them/Their**, **It/It/Its**.

A check mark shows what the item has now. Choosing a pronoun set that is not checked adds it. Choosing one that is checked removes it. **Everyone** removes all guidance, so the item is offered to every character; it is checked and greyed out when the item already has no guidance. The menu closes after each choice, so open it again to add a second set.

Adding a set to an item that had no guidance narrows it from everyone to that set. This is the same as ticking the box in the editor.

The entry appears for items you can manage in the wardrobe you are viewing, including the pieces listed under an expanded outfit. It does not appear on an item borrowed from another wardrobe: open that wardrobe to change it. The menu is unavailable while **Select** is on.

### Changing an outfit and its pieces

When you change the guidance of an outfit, and the same change would also alter at least one of its pieces, Quilltap asks what to do:

- **The outfit and its pieces**: makes the same change to the outfit and to each piece. A piece keeps any other pronoun sets it already had. For example, adding **She/Her/Her** to a piece marked **He/Him/His** leaves it marked for both.
- **Only the outfit**: changes the outfit and leaves the pieces alone.
- **Cancel**: changes nothing.

The question counts only the pieces that would change. If none would, Quilltap changes the outfit without asking. Pieces include an outfit inside the outfit and that outfit's own pieces, and archived pieces.

Two things to know:

- A piece that belongs to other outfits, or is worn on its own, is changed for those uses too.
- Pieces that live in another wardrobe (for example a Quilltap General item used in a character's outfit) are not changed. The question says how many were left out.

If **Pronoun-aware** is ticked and the change means an item is no longer offered to this character, the item leaves the list. The message that confirms the change says so. Untick **Pronoun-aware** to see it again.

## Where a character's garments come from

A character draws wearable items from four places, nearest first:

1. **The character's own wardrobe**, kept in the character's vault (the document store Quilltap keeps for that character).
2. **Their groups' wardrobes.** Every member of a group can wear its items in any chat. See [Groups](groups.md).
3. **The project's wardrobe**, available only in chats that belong to that project. See [Project Wardrobe](project-wardrobe.md).
4. **Quilltap General**, the shared collection available to every character in every chat.

If the same item appears in more than one place, the nearer one wins. Within a level, the group the character joined first wins. A project can have several stores: its official store is checked first, then the others linked to it.

A shared item that is marked as a **default** is worn by every character who can reach it when a chat starts with **Use defaults**. Use that only for true uniforms. There is no per-character way to opt out of a shared default: a copy of an item gets a new ID, so it does not replace the original. To keep a character out of it, choose **Compose outfit**, **Let character choose** or **Start undressed** for that character when the chat starts, or unmark the shared item.

### Shared items in a character's wardrobe

When you view a character's wardrobe, each borrowed wardrobe appears as its own row after the character's own folders, for example **Group: The Sisters**, **Project: Thornfield** or **General**, with a chip showing its type and item count. Borrowed items carry a chip naming where they came from. They can be worn but not edited from the character's view. They offer only **Move to another wardrobe…** and **Copy to another wardrobe…**. To edit, star, duplicate or delete one, choose its wardrobe from the dropdown at the top.

To hide borrowed items, untick **Show shared** beneath the slot filters. It starts ticked. It changes only the view. The character can still wear shared items, and what they already wear is unaffected. The box does not appear when you browse a shared wardrobe.

### Moving and copying between wardrobes

From an item's **⋮** menu, choose **Move to another wardrobe…** or **Copy to another wardrobe…**. A picker lists General, Projects, Groups and Users (character vaults).

- **Copy** makes a new item with a new ID. Its wear count starts at zero. A copy of an archived item is not archived.
- **Move** keeps the item's ID and removes it from the source after the write succeeds. The wear count goes with it, and so does archived status. If the same item is moved somewhere else at the same moment (for example, from another window), only one move goes through. The other is refused with a message saying the item was moved elsewhere, and nothing it did is kept. A move is also refused, with nothing changed, if the item is edited while it is being moved. Move it again to take the edit along.
- The item keeps its folder path. If the folder does not exist at the destination, it is created.

When the item is an outfit, the picker also asks what to do with its component items: move them too, copy them too (moving an outfit only), or leave them. This applies to nested components as well. Only components stored in the same wardrobe as the outfit travel; borrowed ones stay where they are. The outfit's component list is rewired to the pieces that arrived with it. The outfit and its components arrive together or not at all: if the destination refuses one of them, any that had already arrived are removed again and the originals stay where they were.

## Folders

You can file items and outfits into folders, for example **Formal**, **Formal › Evening**, or **Rainy days**.

- The breadcrumb above the list shows where you are. Click any part to go back up.
- Folders are listed first, each with the number of items directly inside it, followed by the items filed at your level. An empty folder says "Nothing hangs here yet."
- The search box searches every folder and every borrowed wardrobe. While you search, folders are hidden, each result shows the folder it is in, and the breadcrumb reads "Searching everywhere".
- **New folder** creates a folder inside the current one. Folders can nest eight levels deep. Names are not case-sensitive (creating "formal" next to "Formal" reuses "Formal"). The name `images` is reserved because garment pictures are stored there.
- **Move to folder…** and **Copy to folder…** in an item's **⋮** menu open the folder tree. You can create a folder from there with **New folder…**. A copy gets "(copy)" in its title, a new identity, a fresh wear count and its own copies of any pictures.
- Outfits ask the same question about their components as in a move between wardrobes.
- **Select** puts a checkbox on every item you can manage. Tick several and use the bar at the bottom (**Move to folder…**, **Copy to folder…**, **Cancel**) to move or copy them all at once. While you are selecting, the wear buttons and row menus are paused, and opening another folder or starting a search clears the ticks.
- **Rename** and **Delete** are in each folder's **⋮** menu. Deleting a folder never deletes its items: they and any subfolders move up one level, after a confirmation. Quilltap refuses to delete a folder that contains files that are not garments (such as a note stored through the Scriptorium) until you move those, or one that contains a subfolder with the same name as itself.
- New items go into the folder you were viewing. The item editor has a **Folder** field you can change, or you can type a path such as `Formal/Evening`.

Folders only organize. A garment is wearable wherever it is filed, outfits can gather pieces from any folder, and characters' tools see a folder only as a label. A garment a character creates lands at the top level.

Folders are real folders in the wardrobe's document store, so the [Scriptorium](mount-points.md) shows the same tree. Moving a garment's file into `Wardrobe/Formal/` there files it under **Formal** here, with its pictures, wear count and outfit memberships intact. Moving it out of `Wardrobe/` removes it from the wardrobe. Other files you keep among the garments are left alone. If one of them already has the file name a garment would get, the garment is saved with a number, such as `Coat-1.md`.

## Outfits (composite items)

A composite item is an outfit built from other items. A "Garden Party Attire" outfit might bundle a blazer, slacks and oxfords. It covers every slot its pieces cover, and one action dresses the character in all of them.

To build one, create or edit an item, switch it to **Outfit bundle**, and use the **Components** panel to pick the pieces. Quilltap works out the slot coverage and refuses to save an outfit that contains itself or forms a loop with another outfit. In the editor, **Slots this outfit covers** (it reads **Slots this outfit clears** once Replace is ticked) shows the slots the pieces cover (ticked and locked) and lets you tick extra slots. Switching an outfit back to **Single garment** asks first, because it drops the components. Coverage only widens: changing an outfit's pieces never drops a slot it already covers, so untick an extra slot yourself if you want it gone. Archived pieces can be seen in the picker (marked archived), but you cannot add one to an outfit. An outfit that already contains one keeps it, and wearing the outfit skips archived pieces.

You can also build an outfit in the **Outfit Builder** tab (see "Dressing a character in a chat") and click **Save as outfit**.

### An outfit comes apart when worn

When a character puts on an outfit, its pieces go into their own slots, each as a separate item. For example, the blazer goes in Top, the slacks in Bottom and the oxfords in Footwear. Nested outfits come apart down to single garments. You can then remove one piece (the oxfords, say) without disturbing the rest. Outfits worn before this behavior was introduced are still shown as one card with a **Break apart** button.

Outfits are chosen from a **Wear an outfit…** pull-down above the five slot rows, wherever you dress a character slot by slot (the **Live outfit** tab, the **Outfit Builder**, or the **Starting Outfit** panel of a new chat). The per-slot **+** pickers list single garments only. A day dress that covers Top and Bottom is a single garment, not an outfit, and appears in the slot pickers.

### Layer or replace

Wearing an item **layers** it over what is already worn by default. A "Nice Jewellery" outfit adds its pieces to the current outfit. This is the same in the dialog, in the tools, and when a character dresses themselves.

To make an outfit swap the whole look, tick **Replace everything in its designated slots** in the outfit's editor. When worn, it first empties every slot it designates and every slot its pieces land in, then puts on its own pieces.

An outfit can designate slots it has no piece for. A "Naked" outfit holding only a wedding ring, with all four clothing slots designated and Replace ticked, strips a character down to the ring. The Replace checkbox exists only on outfits. A single garment always layers, so use **Clear** on its slot first, or have a character use the `replace` mode of `wardrobe_wear`.

## Dressing a character in a chat

When the dialog is opened from a chat, a second column appears with three tabs for the selected character. Out of a chat, only **Outfit Builder** appears.

### Live outfit tab

This shows what the character is wearing in this chat, with each slot's items as removable chips. Changes here are staged: nothing is applied until you click **Done** (or close the dialog). That way the chat gets one announcement and one avatar update, however many changes you made. If your final state matches what the character already wears, nothing happens.

- **+** in a slot opens a picker of garments. Choosing one wears it in every slot it covers. A borrowed garment shows the wardrobe it came from.
- **Wear an outfit…** puts on a whole outfit.
- **Clear** empties a slot.
- In the item list on the left, the buttons are **Wear** (replacing, per the item's setting) and **+ Layer**.

If you dress the character before their current outfit has loaded, your changes are held and merged once it arrives. If it never arrives, the dialog says so and asks before discarding your changes.

### Outfit Builder tab

This is a scratch area. Compose an outfit here without changing the chat. Buttons: **Save as outfit** saves it as a reusable outfit, **Try on** (in a chat) replaces what the character is wearing with it and closes the dialog, and **Reset…** offers **Reset to worn**, **Reset to defaults** and **Clear all**. In the item list, the equivalent buttons are **Try on** and **+ Add**. In a chat, **Try on** stays unavailable until what the character is wearing has loaded. Out of a chat, the builder starts from the character's default items.

**Try on** discards any changes you staged for this character on the **Live outfit** tab, because the outfit you composed takes their place. Changes you staged for other characters are applied at the same time, as if you had clicked **Done**.

The builder also has an **Image model** dropdown and a button for generating an avatar from the outfit you composed. In a chat the button is **Generate avatar**: it replaces the character's avatar in that chat only and leaves the connection profile's default alone. Out of a chat the button is **Preview**: it paints a portrait, files it in the character's photo album (you can download it), and does not change the avatar. The photo count on the character page goes up, and the portrait also appears in Avatar Rolls. To make it the avatar, choose it from the avatar menu with **Choose from photos…**. If generating fails, an error message stays in the corner until you close it or until the next try works. Generating an avatar calls an image model and costs whatever your image provider charges.

### History tab

See "Outfit history" below.

## Importing items

### Import from an image

Quilltap can read a photo of an outfit and propose items for it. Choose a character in the dialog, then:

1. Click **Import from image** (beside **+ New Item** under the item list).
2. Drop an image on the upload zone or click to browse. JPEG, PNG, WebP and GIF are accepted, up to 10 MB.
3. Under **Reading the photograph**, choose the connection profile to use. The list contains only profiles whose model can read images and whose provider delivers them. The default is your **Image Description Profile** if it qualifies, otherwise the first profile that does.
4. Optionally add guidance notes ("this is a medieval fantasy setting", "focus on the woman on the left").
5. Click **Analyze Image**.

This calls a vision model and costs a small amount. If the model gives an answer without having received the image, the dialog says so instead of offering invented garments. A request that takes more than two minutes is abandoned. If one model does poorly, pick another and analyze again; the review screen shows which profile read the picture.

You get a review screen with one card per proposed item, showing the title, slot types, appropriateness, Portrait Cue (200 characters or fewer) and description. You can edit any field, untick items you do not want, and re-analyze. A box above the cards, ticked by default, keeps your photograph as the first picture of each imported piece (it is stored once, however many pieces use it).

If you tick **Also create an outfit from these pieces**, Quilltap builds an outfit from the imported pieces. The analyst proposes a title, description and tags for the whole look. The card needs at least two selected items. If the analyst did not name the look, the card starts unticked; tick it and enter a title yourself. The outfit replaces what is in its slots when worn unless you untick **Replace everything in its slots when worn**. If some pieces fail to import, the outfit is built from the rest; if fewer than two arrive, the pieces are kept and a notice says no outfit was made.

Click **Import Selected**. Items are created in the character's own wardrobe, not as defaults.

### Import from instructions

If you have no photo, describe what you want and Quilltap's design assistant, which the screen calls Aurora, designs it. You can use this on any wardrobe: a character, group, project or Quilltap General.

1. Select the wardrobe and click **Import from instructions** (beside **Import from image**). If you are inside a folder, the new items are filed there.
2. Under **What shall Aurora design?**, describe the request. A sentence works; more detail gives better results.
3. Choose what it may consult:
   - **Search the stores and records** lets it read your documents, characters and conversations, for example to find a dress described in an earlier chapter. It only reads and changes nothing. It researches the way the [Brahma Console](brahma-console.md) does.
   - **Consult the wider web** lets it look up real uniforms, periods and makers, and open pages. It is told to search for the subject only and never send your characters' names or your prose.
4. Choose a **Model** and click **Set Aurora to work**.

This calls the model you chose (and a search provider, if used), so it costs money. Aurora starts from a brief that includes who the wardrobe belongs to (for a character, their looks, pronouns and manner), any dressing instructions, and a list of what already hangs there, so it avoids duplicating items. While it works, the dialog shows each lookup. **Stop** returns you to your instructions with nothing created.

Web access needs a way to search: either a search plugin with an API key and **Allow web search** on the chosen model's connection profile, or **Use provider native web search** on a profile whose provider has its own search. Opening pages needs the `curl` plugin with at least one permitted address pattern (it can only fetch, never send). If neither searching nor opening pages is available, the web box is greyed out and says why. Aurora then designs from what it knows and says where it was unsure. A model with tool use switched off can neither search nor look anything up.

You then get the same review screen as the image import, plus Aurora's note about what the design rests on and what it could not confirm. Two extras:

- **Also include from this rail**: if a piece already in the wardrobe fits the look, Aurora names it instead of redesigning it. It appears as a ticked line in the outfit card. Only items from this wardrobe can be borrowed this way.
- **Revise**: type a follow-up ("make the skirt longer, drop the gloves") and Aurora redesigns starting from your edited design, keeping only the items you left ticked.

**Start over** returns to the instructions. **Import** creates the ticked items and, if requested, the outfit. Nothing is created until you click it, so you can close the dialog at any time. Items arrive without pictures. Aurora designs at most twelve items per request, a single-garment request produces no outfit, and an outfit needs two pieces (borrowed ones count). It does not dress anyone.

## Starting outfits for a new chat

When you create a chat, the **Starting Outfit** section asks, for each character, how to handle their clothes. The dialog proposes a sensible default for each character, and a badge on each collapsed panel shows the choice: **Defaults**, **Composed**, **Dress Themselves**, **Undressed** or **Same as Last**.

- **Use defaults**: the character wears every item marked as a default, from all four wardrobes, layered. This includes shared defaults from Quilltap General, the project and the character's groups. Archived pieces of a default outfit are skipped, and an outfit whose pieces are all archived is not worn.
- **Compose outfit**: you choose the items. The panel has the **Wear an outfit…** pull-down, the five slot rows, and **Clear all**.
- **Let character choose**: before the chat begins, a model looks at the scenario and the character's wardrobe (less items meant for other pronouns) and chooses. It also chooses which [Inventory](inventory.md) items the character carries.
- **Start undressed**: the character starts with nothing equipped.
- **Same as last conversation**: when you continue an earlier chat, everyone keeps what they last wore.

The dialog starts a character on **Same as last conversation** when continuing a chat, on **Let character choose** if **Let this character choose their opening outfit** is ticked on their Aurora page, on **Use defaults** if they have default items, and otherwise on **Compose outfit** with the panel open. Every character you play appears here too.

### How "Let character choose" behaves

- It uses the cheap LLM by default. To use a stronger model, set **Green Room Wardrobe Model** under **Settings**, in **Connections**, in the **Cheap LLM Settings** card ([open it](/settings?section=cheap-llm)). If it is unset or its profile is deleted, the cheap LLM is used.
- Archived items are never offered to the model, in any wardrobe. There is no setting to change this.
- The model is shown which pieces make up each outfit and may take a single piece from one.
- It remembers what each character arrived in at the start of their last five chats and is told not to repeat the same outfit, though pieces a character is never without (a wedding ring) stay. If the Dressing Instructions or the scenario call for a specific outfit, it can repeat.
- If the model puts two complete outfits on (a suit plus a gown in Hair), it keeps the one it plainly meant.
- If the model fails or takes more than a minute, the character gets their default outfit.
- A character can choose to wear nothing, for a bath scene for example, and that is respected. An empty answer that is not an explicit "nothing" is treated as a failure and the defaults are used.
- Several characters choose in parallel.

### Dressing Instructions

Each wardrobe (a character's, a group's, a project's or General's) can have one page of **Dressing Instructions**, edited in a collapsible panel under the wardrobe selector in the Wardrobe dialog. A character's own page can also be edited in the **Wardrobe** card of their Aurora page.

Write the page to the character in the second person: "You prefer practical tweeds for fieldwork and keep the brass-buttoned frock coat for occasions with an audience."

- Only the nearest page is used. The search order is the character's own wardrobe, then their groups' (in join order), then the project's (official store first), then General. The first page found is the only one read.
- It is read only when an outfit is chosen for a character dressing themselves: **Let character choose** at the start of a chat, or a character joining a chat that way. It is not read later.
- It is optional. Clearing the panel and saving removes the page.
- It is stored as `instructions.md` in the wardrobe's folder and travels with exports and backups. It is never treated as a garment.
- If you upload an `instructions.md` that Quilltap cannot read as text (for example, one an older editor saved in an encoding other than UTF-8), the panel looks empty. Saving the panel is then refused with a message that names the file, and the upload is left as it is. Rename or move the file in [the Scriptorium](mount-points.md), then save again.

### An outfit that comes with a disguise

A [disguise](disguises.md) can name an outfit: wardrobe items, picked by item or typed by title, that go on with the disguise and come off with it. Each piece is looked for in the wearer's own wardrobes when the disguise goes on, and a piece that cannot be found is skipped.

- **Putting a disguise on.** With **Dress the part** ticked (the default), the outfit is put on as one change. Aurora's announcement follows the way the room hears of the disguise: after **Slip out, stroll in**, she describes what the newcomer is wearing; after **Before their very eyes**, she announces the change of clothes; after **Not a word**, she says nothing.
- **Taking it off.** With **Change back (when taking it off)** ticked (the default), the outfit returns to what the character wore before the disguise. Items archived or deleted since then are left off.
- **Arriving in a disguise.** The disguise's outfit is the starting outfit, unless you chose one in the Starting Outfit section.

## Characters and the wardrobe tools

Characters with the right permissions change their own clothes in a chat with these tools. A character sees its own items plus the shared items from its groups, the project and Quilltap General. Shared items can be worn but not changed by a character.

- **wardrobe_list**: lists the available garments, with composites' components, whether the character owns each, how often the character and the household have worn it, and the picture's image file id. It holds back items meant for other pronouns and reports how many.
- **wardrobe_read**: shows one item in full: Portrait Cue, default status, composite details, slots occupied, wear history and image file id. A character can pass the image file id to `describe_image` to see the picture.
- **wardrobe_wear**: puts items on, as an ordered list of changes. Each change uses a mode: `wear` (all covered slots, honoring the item's replace setting, normally layering), `replace` (clear the covered slots first), or `add_to_slot` (put it in one named slot).
- **wardrobe_take_off**: removes items, as an ordered list. Modes: `remove` (take off a worn item across its slots, optionally one slot only) or `clear_slot` (empty one slot).
- **wardrobe_history**: lists the outfits worn in this chat (see below).
- **wardrobe_rollback**: returns to an earlier outfit by number, or one step back.
- **wardrobe_create**: creates a garment, or an outfit from `component_item_ids` or `component_titles`. It accepts a Portrait Cue (`image_prompt`), `equip_now`, and a `recipient` to give the item to another character in the chat. If two other characters in the chat go by that name, nothing is made and the character is told so.
- **wardrobe_update**: changes an item the character owns. Only the fields supplied change.
- **wardrobe_archive**: retires an item the character owns. Characters cannot delete permanently; only you can.

Models without native tool use can use text blocks instead: `[[WARDROBE]]`, `[[READ_WARDROBE]]`, `[[WEAR]]`, `[[TAKE_OFF]]`, `[[OUTFIT_HISTORY]]`, `[[ROLLBACK_OUTFIT]]`, `[[CREATE_WARDROBE_ITEM]]`, `[[UPDATE_WARDROBE_ITEM]]` and `[[ARCHIVE_WARDROBE_ITEM]]`. A gift uses the `recipient` attribute: `[[CREATE_WARDROBE_ITEM title="Red Scarf" types="accessories" recipient="CharacterName"]]A gift for you[[/CREATE_WARDROBE_ITEM]]`.

A [custom tool](custom-tools.md) can also change an outfit: its wardrobe effects put on items, take them off or clear a slot for the character who ran it. Aurora announces these changes like any other. See [Pascal's Workbench](pascals-workbench.md).

### The three permission flags

Each character has three settings, in the **Wardrobe & inventory** card of the **Abilities** section of their Aurora page. Each saves as soon as you change it. The first two are menus with **Inherit**, **Enabled** and **Disabled**. **Inherit** (the default) currently means enabled.

- **Dresses themselves** (on by default): allows `wardrobe_list`, `wardrobe_read`, `wardrobe_wear`, `wardrobe_take_off`, `wardrobe_history` and `wardrobe_rollback`. Turn it off if you want to control what the character wears.
- **Creates outfits** (on by default): allows `wardrobe_create`, `wardrobe_update` and `wardrobe_archive`. Turn it off to keep the wardrobe fixed.
- **Let this character choose their opening outfit** (a checkbox, off by default): new chats with this character open with **Let character choose** preselected. You can still change it for any chat.

## Archiving and deleting

**Archive** hides an item from lists and tools but keeps it. To archive, open the item's **⋮** menu and choose **Archive**. Archiving an already archived item changes nothing and keeps the original archive date. To bring one back, choose **Restore from archive**.

- Archived items are hidden from the wardrobe list and the outfit builder. Tick **Show archived** (beneath the slot filters, and on the project wardrobe card) to see them, each with an **archived** badge. You can edit and restore them but not wear them. Pressing **Wear** on one, or adding it to the Outfit Builder, is refused with a message that it is archived. Restore it first.
- An item archived while someone is wearing it stays on until it is taken off.
- A character who archived their own copy of a shared garment still sees the shared one.
- "Let character choose" never offers archived items.

**Delete** removes an item permanently and clears it from what is worn in every chat. An outfit that contained a deleted item simply drops it.

### Duplicate files

If you copy a garment's file inside the same wardrobe through the Scriptorium, two files claim the same item ID. The Wardrobe uses the file whose name matches the item. If both names match, it uses the one with the later `updatedAt` date inside the file, and if those are the same, as they are in a fresh copy, the one whose path comes first in alphabetical order. The other file is ignored: it is not listed or worn, and it stays as it is when you edit or archive the item.

Deleting the item, or moving it to another wardrobe, is refused until the other file is dealt with. The message names the files, and nothing is deleted or moved. Delete the extra file in the Scriptorium, or give it its own `id:`, then try again.

## Wear counts

Every item keeps a count of how many times it has been worn, when, and by whom. It updates itself.

- **What counts.** An item gets a wear each time it is put on and was not already on: from the dialog, when a chat opens with it, with `wardrobe_wear`, from an outfit pull-down, or when a gift is worn. Saving the same outfit again counts nothing. Taking an item off and putting it on again counts twice. Each character has their own count.
- **Outfits.** Putting on an outfit counts once for the outfit and once for each item it actually put on. If every piece was already worn, nothing counts. Building the same look piece by piece counts the pieces but not the outfit.
- **Not counted.** Merging two chats counts nothing. Continuing with **Same as last conversation** counts, because the items are put on again in a new chat. When the counts were first introduced, each chat's current clothing was entered once, dated to the chat's last activity.
- **Where to see it.** Each row in the Wardrobe dialog shows "Worn 4× · last 3 days ago", "Worn once · last a week ago" or "Never worn", counting all wearers. The **Sort** selector offers **Title** (ignoring capitals and a leading "The"), **Recently worn**, **Most worn** and **Newest**. Starred items stay at the top under every one of them (see "Star the items you use most"). The **Never worn** checkbox shows only items nobody has worn. Neither setting is remembered after the dialog closes. The item editor's **Wear history** section shows when it was created, how often it was worn, first and last worn (and the chat), and who wore it. The project wardrobe card shows the same one-line count.
- **Characters.** `wardrobe_list` and `wardrobe_read` report the counts when a character asks. They are not put in the prompt otherwise.

The count moves with an item when it is moved to another wardrobe. A copy starts at zero. Deleting an item deletes its count. If a character is deleted, their wears stay but have no name.

## Outfit history

Each chat keeps a numbered record of every outfit each character has worn in it. Number 0 is what they arrived in (or wore when they joined partway). Each change after that gets the next number.

- **One entry per announcement.** A reply in which a character takes off a hat, gloves and coat is one change. One press of **Done** is one change. Putting a hat on and taking it off again in the same reply writes nothing. Each entry records when it happened and who made the change: the character, another character's gift, you (shown as "the operator, as" and the name of the character you were speaking as), a custom tool (shown by name), or the chat's opening.
- **Numbers never change.** Entries are never renumbered or removed. Chats that began before the record existed start it with what everyone had on when it was first opened.
- **Going back.** The record keeps a bookmark on the outfit currently worn. Returning to an earlier outfit moves the bookmark without writing a new entry. The next real change is added at the end. From outfit 6, going back lands on 5 and then 4; putting on a scarf there makes the scarf outfit number 7. A return counts as a change of clothes: Aurora announces it, the portrait can be repainted, and wear counts go up for items put back on.
- **Unavailable items.** If an old outfit includes an item that has since been archived or deleted, going back restores everything else, skips those items, and tells you which. An archived item the character is still wearing in the same slot stays on. If part of the wardrobe cannot be read at that moment, items that were not found go back on, because they may be in the part that could not be read. A character who used `wardrobe_rollback` is told which ones; the Wardrobe dialog does not say so yet.
- **Characters** reach only their own record, with `wardrobe_history` and `wardrobe_rollback`. A change made earlier in the same reply may not appear yet.

### The History tab

In a chat, the **History** tab shows entries newest first, with number, time, who changed it, a summary and its garments by slot. The current one is marked **Wearing now**. **Wear again** stages that outfit on the **Live outfit** tab, marked **Staged — on at Done**; **Unstage** removes it. Nothing is applied until you click **Done**, and then Aurora announces it. Garments that cannot be put back on appear greyed with an **archived** or **gone** tag, and the button warns you. If you already have staged edits on the **Live outfit** tab for that character, you are asked whether to discard them. If you change the staged outfit afterward, **Done** applies what you see as a new change instead of a return.

## Announcements and pictures

### Aurora's announcements

When a character's outfit changes in a chat, Aurora posts a short Markdown summary of the current outfit that every character in the chat can see. It appears as a message from Aurora. It is posted right after the change. Changes made in the Wardrobe dialog are committed together when you click **Done**, so they produce one announcement. This applies whether you changed the outfit, a character used a `wardrobe_` tool, a gift was equipped, or a custom tool did it.

A character with no wardrobe at all (nothing of their own and nothing shared within reach) is not announced as undressed. Aurora says nothing when they arrive, and the physical description is used. A character who owns clothes but wears none of them is announced as such.

### How the wardrobe affects images

When Quilltap draws a character (a Lantern backdrop or an image request), it uses the worn items: their Portrait Cue or, without one, their title. If nothing is worn, it falls back to the character's older clothing description.

### Per-chat avatars

Quilltap can generate a new portrait whenever an outfit changes. Turn on **Auto-generate character avatars** in the chat sidebar (or in the new-chat form). Each change calls an image model, so this costs money and is off by default.

- Portraits are generated in the background. The chat is not interrupted. An outfit change does not start a portrait at once: Quilltap holds it until the chat's next turn, so several changes in a row cost one portrait per character. If you turn the setting off while one is waiting, it is skipped. Autonomous rooms never repaint portraits. Each message keeps the portrait that was current when it was written, so scrolling back shows each change.
- The new look takes effect when the portrait arrives, not at the moment of the change.
- Picking up or putting down an Inventory item repaints the portrait the same way.
- A portrait you pick by hand for a character in a chat, or remove, takes effect from that point.
- If a portrait is lost, earlier messages use the latest portrait of that character in the chat that still exists, or the character's current avatar.
- Chats from before this feature look as they did. If you resume one, it starts keeping a record from then on.

### Reusing saved portraits

Quilltap files each portrait against the exact set of garments, the same image model and its settings. When a character puts the same outfit on again, the saved portrait is reused: it costs nothing, appears at once, and keeps the character looking the same. Change any item and it is a different outfit and needs a new portrait.

A saved portrait that an uncensored image profile painted is not reused in a **Locked** chat, or in a chat where the Concierge is off duty, unless that chat's own image profile is itself uncensored. Such a chat gets a new portrait from its own image profile instead. See [The Concierge](the-concierge.md).

If the saved portrait is poor, use the **regenerate** button on the character's portrait in the **Participants** drawer of the chat sidebar. The new portrait replaces the saved one for that outfit, and is reused from then on. This is also how to get a portrait from a different image provider: changing the chat's image provider does not repaint an outfit that already has a portrait. The character's standing portrait (their avatar everywhere else) is not changed.

Chats begun before the Hair slot existed work normally. They had a bug where such outfits produced no portrait and no scene description; that is fixed.

## Pictures of garments

An item or outfit can have its own picture, shown as a thumbnail in lists and choosers and at full size in the item's editor. Open an item for editing to find the **Image** section under the title. A new item must be saved once before this section is available.

- **✦ Generate** draws a picture with the image profile set under **Settings**, in **Images**, in **Wardrobe Images** ([Wardrobe Images](wardrobe-images.md)), falling back to your default image profile. The **▾** beside it picks a different profile for one picture. It takes roughly half a minute, the **Img** chip in the toolbar stays lit until it arrives, and it costs whatever your image provider charges.
- **⬆ Upload** attaches your own picture (JPEG, PNG, WebP or GIF, up to 10 MB).
- **The history strip** keeps every picture the item has had. The newest is current. Hover over or focus an older one to **Make current** or **Delete** it.

A caption names the profile that drew the current picture and says if the Concierge (Quilltap's refusal-failover system) had to use another model. If the image model refuses and no other is available, the editor says so and lists your profiles so you can try another. The **⋮** menu on an item you manage also offers **Generate image**, which draws with the designated profile and puts the result in the row's thumbnail. Borrowed items do not offer it: draw them from their own wardrobe.

Characters can request pictures when they create or update items, but only if you ticked **Portraits from the Wardrobe Tools** in [Wardrobe Images](wardrobe-images.md). Those pictures are drawn in the background and follow the chat's moderation setting: refused pictures stay refused in a **Locked** chat, go straight to the uncensored profile in an **Unmoderated** chat, and in a **Moderated** chat a refusal is retried on the uncensored profile and announced.

### What the picture shows

- A character's own garment is drawn worn by that character, standing and full length against a plain studio background, with the rest of the outfit kept plain. A hairstyle is drawn head and shoulders.
- A shared garment (General, a project or a group) belongs to nobody, so it is drawn catalogue style on a dress form or laid flat. The caption says "catalogue shot".
- An outfit follows the same rule for the whole ensemble.
- The prompt is built from each piece's cue or title, never the description, and is saved with the picture so you can see it. The "people and their outfits" aesthetic from **Settings** and **Images** applies.

### Viewing a picture full size

Click a thumbnail, the picture in the editor, or any picture in the history strip. It opens across the window with three buttons: **Save to a document store** (the bookmark) copies it into the `photos/` folder of a store you choose (a character's vault, a project's files, any document store, or Quilltap General) with an optional caption, and tells you if the store already has it; **Download**; and **Copy** (to the clipboard). Opened from the editor, the arrow buttons or the left and right arrow keys step through the history. **Escape**, the close button or a click outside the picture closes it.

Pictures are stored with the item, move or copy with it, are deleted with it and are included in a character's `.qtap` export. An archived character's pictures can be viewed but not changed.

## Older clothing descriptions

Characters created before the Wardrobe existed had a single clothing description. Quilltap converts it into wardrobe items covering all slots and keeps the original `clothingRecords` data, so nothing is lost.

## If something goes wrong

- **A character has no wardrobe items, or the list looks short.** Check **Show shared** and **Show archived**, and the **Pronoun-aware** checkbox, which hides items meant for other pronouns. Check that you are viewing the right wardrobe in the dropdown. Items from a project are shown only in chats that belong to that project.
- **I cannot wear an item.** It may be archived (restore it first). The dialog also refuses an archived item staged in the Outfit Builder.
- **I cannot edit or delete an item.** It is probably borrowed from General, a project or a group. Choose that wardrobe from the dropdown and edit it there. Characters cannot change shared items either.
- **Changes in the Live outfit tab did nothing.** They apply only when you click **Done** (or close the dialog), and only if the result differs from what the character already wears.
- **A character will not change clothes.** Check **Dresses themselves** on their Aurora page, and that the model supports tools.
- **A character created an item but the picture ignores it.** Open the item and add a **Portrait Cue**. Image models see only the cue or the title.
- **Import from image says no model can read pictures.** You need a connection profile whose model supports images, such as a current Claude, GPT-4o class, Gemini or Grok model. Set an **Image Description Profile** in the chat settings to choose which one.
- **Import from instructions cannot use the web.** See the requirements under that heading. Aurora still works from what it already knows.
- **A notice says Aurora's design may be missing its ending.** The provider ended the design without saying why, which usually means the connection closed partway. Items, the outfit or Aurora's note may be missing, or a description may stop short. If so, run it again or use **Revise**. If it was a revision, **Show the previous draft** brings back the design you had before. See [Connection Profiles](connection-profiles.md).
- **An outfit does not clear what the character was wearing.** Tick **Replace everything in its designated slots** on the outfit.
- **The portrait did not change after an outfit change.** Auto-generation must be on, and the portrait appears only after the image model finishes. Reuse of a saved portrait for a repeated outfit is normal.
- **Let character choose picks poorly.** Set a stronger **Green Room Wardrobe Model** and add Dressing Instructions.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora")`

## Related Pages

- [Wardrobe Images](wardrobe-images.md) — pictures of garments and the setting that lets characters commission them
- [Project Wardrobe](project-wardrobe.md) — the wardrobe shared by every chat in a project
- [Groups](groups.md) — shared wardrobes for groups of characters
- [Characters](characters.md) — general character management
- [The Inventory](inventory.md) — what characters carry, as opposed to what they wear
- [Pascal's Workbench](pascals-workbench.md) — pick garments and outfits for a tool's change-the-outfit effect
- [Custom Tools](custom-tools.md) — tools that can dress and undress characters
- [Tools](tools.md) — overview of the tools available to characters
- [Using Tools in Chat](tools-usage.md) — how tools work during conversation
- [The Scriptorium](mount-points.md) — the document stores that hold wardrobe files
- [Disguises](disguises.md) — false faces that can bring their own outfit
