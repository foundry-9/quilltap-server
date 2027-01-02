---
url: /aurora
---

# Groups

> **[Open this page in Quilltap](/aurora)**

A Group is a set of characters who share things: a document store with reference material, scenarios, a wardrobe, a saved state and standing instructions. Use a Group when several characters belong together (a household, a crew, a company, a club) and you want them to have the same background without copying it into each character. Where a Project collects files and chats, a Group collects characters.

Groups are on the **Characters** page, in a **Groups** section above the characters.

## What a Group gives its members

Every Group has an official document store of its own, which Quilltap creates when you create the Group. A document store is a folder of files that characters can read and search (see [The Scriptorium](mount-points.md)). The Group's store can hold:

- **A description** (`description.md`): a few lines about what the Group is. It is for you.
- **Standing instructions** (`instructions.md`): optional text added to the system prompt of every member in every chat. The system prompt is the hidden text that tells the model who it is playing and how to behave. Where the description tells you what the Group is for, the instructions tell the members how to act. Write them to the character in the second person, for example: "You have known the others here for years; you do not explain yourselves to each other." They can run to 10,000 characters and use the same placeholders as other prompts, such as `{{char}}` and `{{user}}`. They also apply when a member is asked a one-off question with an `@Name?` aside (see [Carina](carina.md)), but not in the Help chat or the Brahma Console.
- **Scenarios**: ready-made starting situations for new chats. See below.
- **Knowledge**: reference files members can search and read.
- **Core** (optional): a `Core/` folder of the few things the whole Group holds in common. What is kept there is offered back to each member with their own Core reminders, marked as the Group's. See [Core Whisper](core-whisper.md).
- **A shared wardrobe**: a `Wardrobe/` folder of garments every member can wear.
- **Dressing instructions** (optional): a standing note on how members like to dress, kept in the Group's wardrobe folder and used when a member picks their own opening outfit and has no instructions of their own.
- **Shared state** (`state.json`): values the whole Group can read and write. See [Chat State](chat-state.md).

You can also link any other document store from the Scriptorium to a Group. Members get full read and write access to linked stores as well.

## One rule to remember: membership belongs to the character

A Group's stores are available to a character only because that character is a member. When a character takes a turn, Quilltap gathers the stores of every Group that character belongs to, and nothing more. Another character in the same chat who is not in the Group cannot see any of it, and standing in the same room as a member does not unlock anything.

This is deliberate. Two characters in one chat can be working from different document stores, and each Group's material stays with its own members. Standing instructions work the same way: a non-member in the chat neither sees nor follows them.

There is one exception, in the new-chat form. If any character you invite belongs to a Group, that Group's scenarios are offered in the **Scenario** menu under a heading **Group Scenarios: (Group name)**. That is only a menu of starting points. It does not give anyone access to anything. **Browse all scenarios…** in the same menu lists every Group's scenarios, member or not. A scenario you pick is copied into the chat. No Group knowledge comes with it. See [The Scenario Browser](scenario-browser.md).

## Create a Group

1. On the **Characters** page, click **Create Group**.
2. Type a **Group Name** (required). Optionally add a **Description**.
3. Click **Create**.

The Group appears in the **Groups** section as a card showing its member count. Click **Edit** on the card to open it.

## Edit a Group

Open a Group from its card. The page is titled **Edit Group**.

- **Group Name** and **Description**.
- **Group Instructions** (optional): the standing instructions, in a Markdown editor.
- **Color**: pick a color or type a hex value such as `#808080`.
- **Icon**: an **Emoji** and, if you like, an **SVG** drawing shown in its place on the Group's card and on the Group badges of its members' pages. See "The Group's icon" below.

Click **Save Changes** to save. If you go back to the list, open another Group in the same tab or close the tab with unsaved changes, Quilltap asks first: **Keep editing** stays on the page and **Discard changes** leaves without saving. The **Group State** button next to it opens the Group's shared state for editing.

### The Group's icon

In the **Emoji** field you can type a colon and part of an emoji's name, such as `:mask`, and pick from the list that opens (arrow keys and Enter or Tab, or click), or type the full name with a closing colon, such as `:performing_arts:`, to insert it at once. Any short text up to 16 characters is also accepted. Flags, skin tones and family emoji all fit.

An SVG is a small drawing stored as text. Paste its code into the **SVG** box, or choose **Choose file…** to load a `.svg` file from your computer; the file is read in your browser and nothing is uploaded. It can be at most 16 KB, and the meter under the preview shows how much you are using. When it saves, Quilltap removes anything that could run or load from elsewhere: scripts, styles, embedded web content, event handlers and links to outside files. An SVG drawn in one color using `currentColor` (or with no color set) takes the color of the text around it, so it suits light and dark themes; one with its own colors keeps them. **Clear** removes the SVG. The emoji is kept when you add an SVG and is still used wherever only text can appear.

The icon is saved with the rest of the form when you click **Save Changes**. If the SVG cannot be used (it is not an SVG, or it is still over 16 KB after cleaning), a message appears under the box and nothing is saved.

Below the form are three collapsible cards.

### Members

The **Members** card lists the characters in the Group. To add one, choose them from **Select a character...** and click **Add**. To remove one, use the remove button on their row. An archived character (one you have put away from the Characters page) cannot be added to a Group. If a member is archived later, they stay a member, are marked **Archived**, and take no turns until you click **Rehydrate** on their page.

Membership gives access to the Group's stores. It does not decide who may be invited to a chat. A character can belong to as many Groups as you like, and their Groups' stores are pooled.

A member's Groups appear as badges at the top of the character's page and on the card that opens when you rest the pointer on their portrait on the [homepage](homepage.md). Rest the pointer on a badge to read the Group's description. Click it to open the Group.

Removing a member takes effect on their next turn. When you delete a character, they leave all their Groups. See [Managing Characters](character-management.md).

### The Scriptorium (linked stores)

This card lists the extra document stores linked to the Group. Choose one from **Select a document store...** and click **Link**, or unlink one with its button. Unlinking does not delete the store.

### Scenarios

The **Scenarios** card lists the Group's scenarios and lets you create, edit, rename, archive, restore, delete and choose a default, the same way a project's scenarios work. See [Project Scenarios](project-scenarios.md).

A scenario that is out of season can be **archived** instead of deleted. It disappears from the menus until you tick **Show archived**. Chats that already started from it are not affected, and an archived scenario cannot be the Group's default.

The **Ask the Host to set the scene** button has the Host (the part of Quilltap that sets scenes) draft a scenario from the Group's store, its linked stores and Quilltap General. It is filed under this Group unless you choose another place. See [The Scenario Builder](scenario-builder.md).

## Shared wardrobe

Every member can wear a Group's garments in any chat, whether or not the Group is mentioned. No member owns them.

To add a garment to the shelf, open the item's **⋮** menu in the Wardrobe dialog and move or copy it to the Group, under **Groups**. Or choose the Group in the dialog's **Wardrobe** list and add and edit items directly. **Archive** in the same menu retires a garment from listings without deleting it. Tick **Show archived** to see and restore archived items.

A Group garment marked as **default** is put on every member at the start of a chat, together with any default items the member owns personally. Quilltap matches wardrobe items by their internal ID, not by name. If you copy a garment to a member's own wardrobe, the copy is a separate garment with a new ID. It does not replace the Group's original, so the member then has both. See [The Wardrobe](wardrobe.md) for the full rules.

## How a Group's knowledge reaches a chat

When a member speaks, Quilltap searches the Group's Knowledge in the background and brings in whatever is relevant, the same way it does for a character's own vault (the document store Quilltap keeps for that character) or a project's files.

- **Store names.** At the start of a chat, and now and then as it continues, each member receives a private note from the Prospero system listing the stores they can reach by membership, including their own vault. It tells them the exact names to use with document tools. Non-members never see it.
- **Attaching files.** When you attach a file in a chat, Groups that the character you play in the chat (some apps call this a persona) belongs to appear under **Group Files** in the file picker, above your Projects. The **Open Document** picker has a **Group Files** section too, listing the stores your characters reach by membership.
- **Searching.** A character can limit a search to their Groups' stores by passing `scope: "group"` to the `search` or `doc_list_files` tool.
- **Memory.** A character's Commonplace Book gives extra attention to the members of their Groups, even when those members are not in the chat. The smaller the Group, the closer it counts. A household of four ranks as closer than a club of forty, so give a family or a crew a Group of its own. See [Recall Relevance](memory-recall-relevance.md).

Any member can add, edit or delete files in the Group's store and its linked stores. These are working folders, so tell members (through the instructions) what you do not want changed.

## Delete a Group

1. Click the trash button on the Group's card.
2. Click **Delete group** in the confirmation. The confirmation names the Group, because deleting cannot be undone.

Deleting a Group removes its memberships and unlinks its linked stores. The Group's own store and its files are not deleted. They stay in the Scriptorium in case you want them. If the Group kept a [running history](histories.md), no more entries are written, and the entries already written stay in the Group's store.

If Quilltap says that the Group could not be deleted, nothing has changed, and you can try again.

## If something goes wrong

**A character does not seem to know the Group's material.** Check that the character is in the **Members** card. Membership is per character, so a friend in the same chat who is not a member will not see anything. Also check that the files are in the Group's store or a linked store, and that the character has document tools available (see [Tools](tools.md)).

**The instructions are ignored.** Instructions are added only to members' prompts. Check membership. Write them to the character ("You..."), not about them. The Help chat and Brahma (the character-less console) never receive them.

**I can't find a Group's scenarios in a new chat.** They are offered only when at least one invited character is a member. Otherwise use **Browse all scenarios…**.

**The Group State button affects the wrong Group.** A chat with characters from two different Groups does not merge their states. The Group level is left out of the merged view. Edit each Group's state on its own page.

**I deleted a Group by mistake.** The Group itself cannot be restored, but its store and files are kept. Look for the store in the Scriptorium.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora")`

## Keeping a History

A group can keep a running history of what happens in the chats its members take part in. Its entries and standing facts follow every member into any chat. Start one on the group page's **History** card. See [Running Histories](histories.md).

## Related Pages

- [Running Histories](histories.md) — a daily record shared by every member
- [Projects Overview](projects.md) — the file-and-chat counterpart to Groups
- [The Scriptorium](mount-points.md) — where document stores are made and managed
- [The Scenario Builder](scenario-builder.md) — asking the Host to draft a scene
- [The Wardrobe](wardrobe.md) — wardrobe tiers and shared garments
- [Chat State](chat-state.md) — the state levels, including the Group level
- [Memory Recall Relevance](memory-recall-relevance.md) — how Groups shape what a character remembers
