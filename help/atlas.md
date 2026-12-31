---
url: /salon
---

# The Atlas

> **[Open this page in Quilltap](/salon)**

The Atlas is a reference list of the named things in your story world that are not characters: a car, a lighthouse, a house, a device in the cellar. Models forget these details between turns, and image models invent them again each time, so a silver roadster can turn into a green coupe from one background to the next. In the Atlas you write each thing down once, as an entry. When someone mentions the thing, Quilltap looks the entry up and gives the character the details. This is similar to a "lorebook" in other chat apps.

The Atlas has no tools for characters, and nothing in it speaks. It is only looked up. When a character takes a turn, the entries that apply are passed to them in the same private note that carries their memories and Knowledge files. That note is built by [the Commonplace Book](memory-recall-relevance.md), which is the part of Quilltap that handles a character's long-term memory.

## Where to find it

- **From the menu:** open **Objects** and choose **Atlas**. In the workspace it opens as a tab titled "Atlas". In a Salon chat it opens with the chat's project selected, or Quilltap General if the chat has no project. Anywhere else it opens on Quilltap General.
- **On a project's page in Prospero:** the card titled **The Atlas** shows how many entries the project has and browses them. See [Project Atlas](project-atlas.md).
- **On a character's page in Aurora:** open the **Appearance** section. The card titled **The Atlas** there has an **Open atlas** button for that character's private entries.

There is no Atlas button on a chat's participant cards, because a thing belongs to the world and not to one character.

## The four shelves

Every entry is filed on one of four shelves. You choose the shelf from the dropdown at the top of the Atlas. The Wardrobe and the Inventory use the same four.

| Shelf | Who is told about it |
|---|---|
| A character's vault (the document store Quilltap keeps for that character) | That character only |
| A group | Every member of the group |
| A project | Every character in a chat of that project |
| Quilltap General | Every character in every chat |

If two shelves hold an entry with the same name, the nearer one wins for each character, in this order: the character's own vault, their groups, the project, then Quilltap General. For example, the project's "Convertible" entry is what most characters know. A character who spent years working on the car can have a fuller "Convertible" entry in their own vault, and they are told that one instead.

## What an entry contains

Click **+ New Entry** to create one. The editor has these fields:

- **Name.** What the thing is properly called. Two live entries on the same shelf cannot have the same name (capitals do not count). Quilltap refuses the second one.
- **Aliases.** Every other word the thing goes by, such as "lander", "car" or "dinghy". Type a word and press Enter or a comma to add it. Press Backspace in the empty box to remove the last one, or click the small ✕ on a word. Plurals are not guessed. If characters say "the cars", add "cars" yourself.
- **Graphic prompt.** What the thing looks like, in a sentence or two. It is used as a reference for image models and for a character asked to describe the thing. A counter warns you when it passes 200 characters, because image models work best with short descriptions. It never stops you saving a longer one.
- **Knowledge.** Everything else, in Markdown: history, quirks, who owns it, what is hidden under the floor. It uses the same editor as the rest of Quilltap.
- **Always on.** Off by default. When ticked, the entry is passed to every character who can reach it on every turn, whether or not anyone names it. Use it for the few facts a character must never lose track of, such as the rules of the setting or the state of the world. See the **Always-on entries** section below. The entry's row in the Atlas shows "Always on" before its appearance.
- **Glyph.** An optional **Emoji**, and an **SVG** drawing shown in its place, for small spaces. See "An entry's glyph" below.
- **Folder** and **Pictures**, described below.

Below the name and aliases, the editor can show a notice in two cases. The first is when another entry within reach also answers to one of your words. The nearer shelf wins that word. The second is when a word is a character's name or alias. People always take priority over things, so a word that a character answers to never brings up an entry. Rename one of them if you meant otherwise.

## Drafting an entry with Brahma

Writing an entry by hand works when the details are in your head. When they are spread across chapters, character backstories and old conversations, you can have Brahma (the character-less model chat, also called the Console) write a draft. Next to **+ New Entry** at the foot of the Atlas is **New Entry from Lore…**.

1. In **Name the thing**, type the thing's name or a short description, for example "the Convertible" or "the brass contraption in the cellar".
2. **Search the document stores and records** is ticked at first. Brahma then reads your document stores and searches your characters, memories and conversations. It can only read; it changes nothing. Untick it and Brahma uses only what you write here and its general knowledge.
3. **Further details (optional)** is for facts Brahma should take as given, where to look, what to leave out, or how long the entry should be.
4. **Model** picks the model. It defaults to the project's Brahma model for a project's Atlas, otherwise the model set in the Console's settings (see [The Brahma Console](brahma-console.md)), otherwise your default profile, or, if your default profile has tool use off, the first profile that allows it in your Settings list order. Brahma does not work without tools, so profiles with **Allow tool use** unticked are not listed, whether or not searching is on.
5. Click **Draft the entry**. Brahma's searches appear as it makes them.

Before it starts, Brahma is given what a first search already found: documents that mention your subject, and conversations that discuss it. It then opens the few that matter and stops once it has enough.

The result is a draft with a name, the other names it goes by (it is told which names the shelf already uses and avoids them), a graphic prompt if the sources say what the thing looks like, and what is known. Use the **Revise** box to ask for changes, such as "shorter, and look for what happened to it after the war". You can do this as often as you like.

Nothing is saved until you choose. **Open in the editor** moves the draft into the normal new-entry editor, on the shelf and folder you were browsing. Edit it, then click **Save**. Add a picture after saving. If the model's answer cannot be read, Quilltap keeps the whole text as the entry's knowledge, under the name you gave, and tells you so. A draft calls a model and may cost money, and a search run can take a while.

## How characters are told about an entry

Quilltap listens for an entry's name and its aliases as whole words, in any capitalization. "car" matches "the car" and "Car!" but not "cars" or "carpet". Then:

- **Always-on entries are passed every turn.** See the next section.

- **Named things are passed to the character.** On each turn, a character who can reach an entry, and who has heard it named in the last six lines of conversation, is given its name, aliases, appearance and knowledge. Six lines later the entry drops out until it is mentioned again. Nothing is remembered about having been told. It is looked up fresh each turn.
- **The scenario counts once.** A thing named in the chat's scenario is passed to each character on their first turn under that scenario, and again on their first turn after the scenario is revised. After that, it is passed only when someone names it.
- **Meaning can bring up an entry too.** The Commonplace Book also searches the Atlas by meaning. If the conversation turns to smuggling routes and the Convertible's entry mentions a false floor, that entry can be fetched although nobody said "Convertible". This is the same search that fetches a character's `Knowledge/` files, held to a stricter standard of similarity. It follows the same shelf rules: an entry the character cannot reach, an archived entry, or one hidden behind a nearer entry of the same name is never fetched. A short entry arrives whole. For a long entry, only the passage that matched is sent.
- **There is one shared allowance.** Atlas entries and Knowledge files draw on a single, limited share of the character's context window (the amount of text a model can read at once): 2 percent of the window, and never less than 800 tokens. Always-on entries are served first. Things named come next, in the order they were said, up to eight entries. An entry that is too long for what remains is cut at a word and ended with an ellipsis. Whatever is left is shared between Knowledge files and entries found by meaning, best match first. A very long entry is better split into several shorter ones.

## Chips and the Concepts Named list

- **Chips.** The first mention of each thing in a chat, often in the Host's scenario card, shows a chip with a dashed underline. A person's chip has a dotted underline. Hover over it, or tab to it, to see the entry: its picture, aliases, appearance, knowledge and the shelf it came from. Click to pin it open. Later mentions get no second chip. If you edit the entry, the chip's card updates at once.
- **Folded cards.** The Host's scenario card is usually folded to one line. The chips for whatever is first named in it are shown beside the folded line, each labeled with the entry's own name. If the scenario said "the lander", the chip still reads "Convertible" if that is the entry's name.
- **Concepts Named.** Once a chat has mentioned anything from the Atlas, or a character who is not in the room (see [Absent Acquaintances](salon-host-introductions.md)), the right-hand [Chat Sidebar](chat-participants.md) gets a **Concepts Named** drawer. It lists each one in order of first mention, with its picture and the word it was called if that differed. Hover for the card. Click to scroll the chat to the first mention, unfolding the scenario card if the mention is there. A chat that has named nothing has no such drawer.

## Pictures that mention things

When [the Lantern](lantern.md) paints a [story background](story-backgrounds.md), Quilltap collects the things named in the scene, the scene's state, the recent conversation and the scenario. It gives their appearances to the model that writes the painter's instructions, as a reference and not an order: "if this thing is in the picture, it looks like this". A Convertible named only in the scenario is therefore not drawn in every room. When the scene is at the kerb, it is silver and 1930s every time. A background draws on everything that the characters present can reach between them.

When a character or you call `generate_image`, a prompt that names an entry is handed to that model with the entry's appearance. A placeholder such as `{{Convertible}}` that is not a character's name but is an entry's name is read as that entry. If the prompt-writing model is unavailable, the appearance is added to the end of the prompt. A prompt that names nothing goes out exactly as written.

In the plain image dialog there is no prompt-writing model, so a thing you name there appears because you wrote it, and its appearance is added to your prompt.

Avatars, wardrobe and Inventory pictures, and an entry's own picture never use the Atlas.

## Pictures of an entry

Each entry has a small gallery. In the editor, **Upload…** adds a picture. JPEG, PNG, GIF, WebP, AVIF and SVG files up to 10 MB are accepted. **Generate** draws one from the graphic prompt, which calls a paid image model, and [the Concierge](the-concierge.md) can retry on another image profile if the provider refuses. **Delete** asks before removing a picture permanently. Choose which picture is current. The current one appears on the entry's row, in the editor, full screen and in the chip's card. These pictures are for you. They are never given to an image model as a reference.

To see a picture full screen, click the thumbnail on the entry's row, or click any picture in the editor's Pictures section, where the arrows move through the gallery. Three buttons appear in the corner:

- **Save to a document store** (the bookmark icon) files a copy in the `photos/` folder of a store you choose: a character's vault, a project's files, any document store you keep, or Quilltap General (offered first). You can add a caption. If you leave it blank, the entry's name is used. If that store already holds the same picture, you are told when it was filed instead of getting a duplicate.
- **Download** saves the file to your computer.
- **Copy** copies the image to the clipboard.

None of these change the entry's own gallery.

## An entry's glyph

A glyph is a small mark for an entry in places with no room for a picture. The entry's picture still comes first: the entry's row shows its current picture, and shows the glyph only when the entry has no picture (and the Atlas icon when it has neither). The **Concepts Named** list in the chat sidebar shows the glyph when there is one, and the chip's card shows it beside the name.

In the **Emoji** field you can type a colon and part of an emoji's name, such as `:mask`, and pick from the list that opens (arrow keys and Enter or Tab, or click), or type the full name with a closing colon, such as `:performing_arts:`, to insert it at once. Any short text up to 16 characters is also accepted.

An SVG is a small drawing stored as text. Paste its code into the **SVG** box, or choose **Choose file…** to load a `.svg` file from your computer; the file is read in your browser and nothing is uploaded. It can be at most 16 KB, and the meter under the preview shows how much you are using. When it saves, Quilltap removes anything that could run or load from elsewhere: scripts, styles, embedded web content, event handlers and links to outside files. An SVG drawn in one color using `currentColor` (or with no color set) takes the color of the text around it, so it suits light and dark themes; one with its own colors keeps them. **Clear** removes the SVG. The emoji is kept when you add an SVG and is still used wherever only text can appear.

The glyph is for you only. It is not told to characters and no tool reads or changes it. A character who opens the entry's file with its document tools sees `[an SVG glyph, not shown]` in place of the SVG, and if it saves the file back, the SVG is kept. It is stored in the entry's file as `emoji` and `svg` in the frontmatter, written only when set.

## Always-on entries

An entry with **Always on** ticked is passed to a character on every turn, not only when it is named. It still follows the shelf rules: only characters who can reach the shelf are told, an archived entry is told to no one, and a nearer entry of the same name hides it.

Always-on entries come first in the shared allowance described above, before the entries that were named. They are not limited to eight, but every one of them uses up part of the allowance, and an entry too long for what remains is cut short. If you have many always-on entries, or long ones, there is little room left for the things that are named, and for the character's Knowledge files. Keep always-on entries few and short. An entry that is always on is never sent twice in one turn, even if it is also named or found by meaning.

To turn it on or off, open the entry, tick or untick **Always on**, and click **Save**.

## Filing, moving and archiving

The Atlas browser works like the Inventory browser:

- **Folders:** make, rename, delete and file into folders.
- **Select** several entries at once.
- **Duplicate**, **Move to folder…** and **Copy to folder…**.
- **Move to another atlas…** and **Copy to another atlas…**. Pictures travel along. A move keeps the entry's identity. A shelf that already has a live entry of that name refuses the entry. If the same entry is moved somewhere else at the same moment, only one move goes through, and the other is refused with nothing changed. A move is also refused, with nothing changed, if the entry is edited while it is being moved. Move it again to take the edit along.
- **Archive.** An archived entry is passed to no one and shows no chip. Tick **Show archived** to see archived entries, and use **Restore** to bring one back.
- **Delete.**

If you copy an entry's file inside the same store in the Scriptorium, both files have the same ID, and Quilltap uses the one whose name matches (then the one with the later `updatedAt` date, then the first by path); editing and archiving change only that one. Deleting the entry or moving it to another atlas is refused until you delete the other file or give it an `id` of its own.

Entries are listed alphabetically, ignoring capitals and a leading "The", so "The Covenant" is filed under C. You can search by name, alias or appearance in the search box.

## Importing a SillyTavern lorebook

If you have a lorebook from SillyTavern (it calls them World Info), you can bring its entries into the Atlas instead of typing them in again. Quilltap reads SillyTavern's World Info `.json` files, and also a character card saved as `.json` that carries a lorebook.

1. Open the Atlas and pick the shelf the entries should go on. If you have opened a folder, the lorebook's folder is made inside it.
2. Click **Import Lorebook…** at the foot of the Atlas.
3. Click **Choose file…** and pick the `.json` file.
4. Quilltap shows what it found before anything is saved: how many entries the book has, how many will be filed, which ones are left out and why, and what SillyTavern behavior does not carry over (described in the next section).
5. Check the folder name. It starts as the lorebook's name, so the entries stay together and are easy to find or delete. Clear the box to file them at the top level instead.
6. Click **Import**, then **Done**.

Each SillyTavern entry becomes one Atlas entry:

- The entry's title (SillyTavern's "Title/Memo") becomes the **Name**. An entry without a title is named after its first key.
- The keys become **Aliases**, up to 50.
- The entry's text becomes the **Knowledge**. The **Graphic prompt** is left empty for you to fill in.
- An always-on ("constant") entry stays always on. See the **Always-on entries** section above.
- An entry that is turned off in SillyTavern is filed archived. Tick **Show archived** to see it, and use **Restore** to turn it on.

An entry is left out if it has no text, or if it has neither a title nor a plain key. An entry whose name is already on the shelf is also left out, so importing the same lorebook twice does not make copies. If one lorebook uses the same title twice, the second entry gets a number, as in "The Old Mill (2)".

## What changes when a lorebook moves to the Atlas

Lorebook entries often contain the placeholders `{{char}}` and `{{user}}`. Quilltap keeps them in the entry as written and replaces them only when the entry is given to a character: `{{char}}` becomes the character's name (for an entry on a character's own shelf, that character; for a shared entry, whichever character is being told), and `{{user}}` becomes your name. When you export the entries or the character's card, the placeholders go back out unchanged.

The Atlas decides what a character is told differently from SillyTavern, so some lorebook settings have no effect after import. Quilltap keeps every original setting in the entry's file, so they go back out if you export the entries again. They just do nothing in Quilltap:

- **Secondary keys** and their AND/NOT logic are ignored. The entry comes up when any of its keys or its name is said.
- **Regular-expression keys** (keys written as `/pattern/flags`) are dropped, because aliases are plain words.
- **Insertion order, position, depth, probability, inclusion groups, recursion and timed effects** have no Atlas equivalent. The Atlas passes named entries first, in the order they were mentioned, then entries found by meaning, best match first.
- **Matching is always whole-word and ignores capitals.** A SillyTavern key that matched part of a word, or only one capitalization, behaves differently.

## A character card's lorebook

A SillyTavern character card can carry its own lorebook. When you import such a character, Quilltap keeps the card's lorebook with the character but does not file it right away. To bring it into the Atlas:

1. Open the Atlas on that character's shelf. On the character's page in Aurora, open the **Appearance** section and click **Open atlas** on **The Atlas** card. Or open the Atlas from the menu and pick the character in the dropdown.
2. Click **Bring In the Card's Lorebook** at the foot of the Atlas. The number in brackets is how many of its entries are not yet on the shelf. The button is hidden when the character's card had no lorebook, or when every entry is already filed.
3. Check the folder name, and click **Import**.

The entries go on the character's own shelf, so only that character is told about them. When you export the character as a SillyTavern card, the card's lorebook is written from the entries on this shelf, so edits you make here go out with the card. See the **The lorebook in an exported card** section of [Importing and Exporting Characters](character-import-export.md). Move them to a project or to Quilltap General afterwards with **Move to another atlas…** if others should know them too. The same import rules and changes described in the two sections above apply.

## Exporting the Atlas as a SillyTavern lorebook

Click **Export Lorebook** at the foot of the Atlas to save the shelf you are looking at as a SillyTavern World Info `.json` file. If you have opened a folder, only that folder and the folders inside it are exported. Archived entries are left out.

Each entry's name becomes the title and a key, its aliases become the other keys, its knowledge becomes the text, and **Always on** becomes SillyTavern's "constant". An entry that came from a SillyTavern lorebook goes back out with the settings it came in with (its order, position, secondary keys and so on). The graphic prompt and pictures are not exported, because World Info has no place for them.

## Files and backups

- Entries are ordinary Markdown files in an `Atlas/` folder of the shelf's [document store](mount-points.md). The fields are in the frontmatter and the knowledge is the body. You can edit one in Document Mode, and the browser, the next turn and the chips all see the change at once. A file in `Atlas/` with no `id` in its frontmatter is treated as your own note and left alone. If you add `character_read: false` to an entry's frontmatter yourself, characters are not told its lore. The line stays when entries on that shelf are saved in the Atlas, and it follows the entry if you rename it. The same is true of `character_write: false` and `embed: false`. An entry that would get the same file name is saved with a number, such as `Lighthouse-1.md`.
- `Atlas/` in a character's vault is a private folder. It is hidden from the character's own document tools, as `Wardrobe/` and `Inventory/` are.
- A character's own Atlas entries are not kept when the character is archived.
- Entries are included in backups and `.qtap` exports as ordinary store documents.
- An entry imported from a SillyTavern lorebook keeps the original SillyTavern settings under `sillyTavern` in its frontmatter `metadata`.

## If something goes wrong

**A character does not seem to know about an entry.** Check that the thing was named in the last six lines, by its name or an alias, as a whole word. Check that the character can reach the shelf: a character's own entries are told only to that character, and a group shelf only to its members. Check that the entry is not archived, and that a nearer entry of the same name is not hiding it. Entries are not told on turns where nothing names them, unless the meaning-based search finds them.

**I cannot save: the name is taken.** Another live entry on this shelf has that name. Rename one, or edit the existing entry.

**A word brings up nothing.** If the word is a character's name or alias, the character takes priority. Rename one of them.

**The picture looks different from the entry's description.** Atlas appearances are references for the prompt-writing model, so image providers may still vary. Make the graphic prompt specific: colors, period, materials, condition.

**The draft from Brahma is poor.** Add detail in **Further details (optional)**, point it to where the facts are, or use **Revise**. Pick a stronger model in **Model**.

**A notice says the draft may be missing its ending.** The provider ended the draft without saying why, which usually means the connection closed partway. The draft is kept as it arrived. If it breaks off, run it again or use **Revise**. If it was a revision, **Show the previous draft** brings back the draft you had before. See [Connection Profiles](connection-profiles.md).

**The lorebook file is refused.** Quilltap reads SillyTavern World Info files and character cards saved as `.json`. A character card saved as a PNG is not read here: import the character in Aurora first, then use **Bring In the Card's Lorebook**. Lorebooks from other apps (NovelAI, Agnai, RisuAI) are not read.

**Imported entries never come up in chat.** An entry comes up when its name or an alias is said as a whole word. Add the words people actually say as aliases, or tick **Always on** for something every turn needs. An entry imported as archived was turned off in SillyTavern; restore it if you want it.

**Named entries stopped being passed after I made some entries always on.** Always-on entries use the shared allowance first. Untick **Always on** on the ones that only matter when they come up, or shorten them.

**Some entries were left out of an import.** The import window lists each one with the reason: no text, no name, or a name already on the shelf.

**The characters seem to ignore a long entry.** Entries share a limited allowance with Knowledge. Split a long entry into several shorter ones.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon")`

## Related Pages

- [Project Atlas](project-atlas.md) — a project's own entries
- [Absent Acquaintances](salon-host-introductions.md) — the same arrangement, for people who are not in the room
- [Story Backgrounds](story-backgrounds.md) — how the Lantern paints, and what it consults
- [The Inventory](inventory.md) — what a character carries, as opposed to what the world contains
- [The Wardrobe](wardrobe.md) — where a character's clothing is kept, including designing an outfit from a written brief
- [The Scriptorium](mount-points.md) — where the `Atlas/` folders live as files
