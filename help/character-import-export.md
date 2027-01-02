---
url: /aurora
---

# Importing and Exporting Characters

> **[Open this page in Quilltap](/aurora)**

Quilltap can move characters in and out as files. You can back up a character, copy one to another Quilltap instance, share one with a friend, or bring in a character card made for SillyTavern (another popular roleplay chat program). There are two ways to export a character and two ways to import one, and they do different jobs, so this page starts with a summary of which to use.

## Which method should I use?

| You want to... | Use this |
|---|---|
| Back up or move a character with everything: memories, wardrobe, photos, mail | **Export Data** in Settings (a `.qtap` file) |
| Give a character to someone who uses SillyTavern | The download button on the character (a `.json` file), or **Export SillyTavern JSON** or **Export SillyTavern PNG card** in the character page's **⋯** menu |
| Bring in a SillyTavern card (`.png`, `.charx` or `.json`) | **Import from SillyTavern** on the Characters page |
| Bring in a `.qtap` file from Quilltap | **Import Data** in Settings |
| Build a character from notes, a wiki page or a story | **Summon From Lore**; see [AI Character Import](ai-character-import.md) |

A `.qtap` file is Quilltap's own export format. It keeps everything. A SillyTavern file keeps only the basic fields, because SillyTavern has no place for the rest.

## Export a full backup (.qtap)

Use this when you want nothing left behind. A `.qtap` export of a character includes:

- The character's fields, prompts, scenarios and tags.
- The wardrobe items and their pictures.
- Plugin data stored for the character.
- The character's whole vault (the document store that belongs to them): avatar and alternate portraits, the photo album, the `Mail/` folder, conversation summaries and every other document in it.
- The character's memories, if you tick the memories option.

To export:

1. Open [Settings, Import / Export](/settings?section=import-export). The card is in the **Data & Maintenance** group.
2. Click **Export Data**.
3. On the first step, choose **Characters**. An export carries one kind of thing at a time.
4. Choose **Export All**, or choose **Select Specific**, search for the characters you want and tick them.
5. On the next step, tick **Include associated memories** if you want the Commonplace Book (a character's long-term memory) to travel too. The step also shows how many memories will be included.
6. If vaults are included, the same step tells you how many vaults, documents and photographs are being packed and roughly how large the file will be. Photographs are usually most of the size.
7. Click **Export**. The file downloads as `quilltap-characters-` followed by the date, ending in `.qtap`.

Archived characters (characters you have put away from the Characters page) cannot be exported until you click **Rehydrate** on their page.

## Export for SillyTavern

This is a quick, single-character download in a format SillyTavern reads. There are two kinds:

- **JSON card.** A `.json` file. Click the download icon on the character's card on the **Characters** page, or open the character and choose **⋯** (More actions) then **Export SillyTavern JSON**.
- **PNG card.** The character's avatar as a `.png` image with the card data hidden inside it. This is the usual way SillyTavern cards are shared. Open the character and choose **⋯** then **Export SillyTavern PNG card**. If the avatar is in another image format, it is converted to PNG. If the character has no avatar, a plain colored square is used.

The file downloads at once. There are no options to choose.

What the card contains: name, title, description, personality, scenario, first message, example dialogues, the default system prompt, tags, talkativeness, the first alias as the card's nickname, and the character's lorebook (described below). If the character has more than one scenario, they are joined into one scenario text, each under its own heading. Memories, wardrobe and photos are not included.

The JSON file is a version 2 card, the format SillyTavern itself exports. The PNG card holds both a version 2 and a version 3 card, as SillyTavern writes them, so older and newer programs can both read it.

If the character was originally imported from SillyTavern, Quilltap keeps the original card data and writes your current values over it. Extra SillyTavern fields, such as alternate greetings and creator notes, survive the round trip.

## The lorebook in an exported card

A SillyTavern card can carry a lorebook (a list of places and things that SillyTavern adds to the conversation). Quilltap writes the card's lorebook from the character's own Atlas entries, the ones on the character's own shelf. The Atlas is Quilltap's list of named places and things; see [The Atlas](atlas.md). Entries on a project's, a group's or Quilltap General's shelf are not included, because other characters share them.

- If the character's own shelf has no Atlas entries, the card keeps the lorebook it was imported with, unchanged, or has none.
- Otherwise each Atlas entry becomes a lorebook entry. Its name becomes the title and a key, its aliases become the other keys, and its knowledge becomes the text. An archived entry goes out turned off, and an **Always on** entry goes out as "constant".
- The Atlas wins over the lorebook the card was imported with. A lorebook entry with the same name as an Atlas entry is written from the Atlas entry, so your edits are what go out. If you rename an entry that came from the card's lorebook, the card carries it once, under the new name. A lorebook entry with no Atlas entry of that name is kept as it was. For example, if you brought in only some of a card's lorebook, the rest still goes out unchanged.
- To leave an entry out of the card's lorebook, archive it rather than deleting it: an archived entry goes out turned off. Deleting an entry that the imported lorebook also had brings back the original lorebook entry.
- An entry that came from a SillyTavern lorebook keeps the settings it came with, such as insertion order, position and secondary keys.

## Import a .qtap file

1. Open **Settings**, find the **Import / Export** card and click **Import Data**.
2. Drag a `.qtap` file onto the dialog, or click it to browse. (Older exports ending in `.json` are accepted too.)
3. Review the preview. It shows the export type, when it was made, the Quilltap version that made it, and every item in the file with a checkbox. Items that already exist in your Quilltap are marked **Exists**. Untick anything you do not want.
4. On the options step, choose a **Conflict Strategy** for items that already exist:
   - **Skip existing entities (default)** keeps what you have and does not import the duplicate.
   - **Overwrite existing entities** replaces yours with the imported version.
   - **Import as duplicates** creates a second copy with new IDs.
5. If the file contains memories, tick **Import associated memories** to bring them in. With **Skip** or **Overwrite**, only the memories the character does not already have are added, and a memory you have edited stays as you edited it. If the character is archived, its memories are left out and a warning says so. With **Import as duplicates**, the copy gets all of them. See [Import & Export Data](system-import-export.md) for how Quilltap recognizes a memory.
6. Click **Import**.

The vault arrives whole, so the avatar, photos, mail and wardrobe are in place immediately. With **Skip**, if a vault of the same character was left behind when you deleted it, that one is not changed, and the imported character gets a new one. Nothing needs to be uploaded again. Files exported by older versions of Quilltap carry no vault. They still import, but the character arrives without photographs, mail or an avatar.

If you choose **Overwrite existing entities**, the vault in the file takes the place of the character's current vault, and files you added since the export are gone. The current vault is replaced only after everything in the new one has been saved. If something cannot be saved, or the vault changes or is being scanned or converted during the import, the vault keeps all its files and settings, and a warning in the results names it. The rest of the character may still have been replaced, so read the warnings, then import the file again. If the warning says that a record is damaged or incomplete in the file, importing the same file again gives the same result; export the character again and import the new file. If Quilltap itself stops during the import, the old vault is still whole, but the character may be connected to a new vault without the old files. Importing the file again repairs that. The same is true of any document store in a `.qtap` file.

## Import a SillyTavern card

1. On the **Characters** page, click **Import from SillyTavern**.
2. Choose a `.png`, `.charx` or `.json` file. A SillyTavern card is often a PNG image with the character data hidden inside it. A `.charx` file is a zipped card used by RisuAI and newer SillyTavern versions.
3. Click **Import**. The new character appears in your list.

What comes across:

| SillyTavern field | In Quilltap |
|---|---|
| Name, title, description, personality | The same fields |
| First message, example dialogues | The same fields |
| Scenario | One scenario titled **Default** |
| System prompt | One system prompt named **Default**, set as the default prompt |
| Tags | Tags of the same name, created if you do not have them yet |
| Talkativeness | Talkativeness |
| Nickname (version 3 cards) | An alias |
| The card image (PNG), or the main icon (CharX) | The character's avatar |

If the card has no scenario or no system prompt, Quilltap does not create an empty one. Quilltap also keeps a copy of the original card data, which is what lets extra SillyTavern fields survive if you export the character again.

What does not come across as Quilltap fields: alternate greetings, creator notes and post-history instructions. They are kept in the stored card data and go back out if you export the character, but Quilltap does not use them. An embedded lorebook is kept the same way, and you can bring its entries into the character's Atlas (Quilltap's list of named places and things) with **Bring In the Card's Lorebook**. See the **A character card's lorebook** section of [The Atlas](atlas.md). A CharX file's other pictures (expressions, backgrounds) are not imported. SillyTavern has no equivalent of a manifesto either, so that field starts empty.

Quilltap reads every card format SillyTavern reads as a character card: version 3 and version 2 cards (as PNG, CharX or JSON), older version 1 JSON files that hold the fields directly, and Pygmalion-style JSON. It tells the formats apart by the file's contents, so a file with the wrong extension still works. A file that holds no card, such as a PNG with no card inside it, is refused with a message saying so.

After importing a card, open the character and read through the prompts. Prompts written for another program often need small changes to suit the model you use. Then start a chat and see how the character behaves. See [Character Editing](character-editing.md) for how to change fields.

## Back up characters regularly

Characters are among the things you will least want to lose. Some suggestions:

- Export all characters as a `.qtap` file now and then, and before a big round of edits to one character.
- Keep the file somewhere other than the computer Quilltap runs on, such as cloud storage.
- To restore, use **Import Data** and choose **Overwrite existing entities** if the character is still there but damaged.
- For a copy of your whole instance, use the backup tools described in [System Backup and Restore](system-backup-restore.md). That is the better choice when you want everything, not only characters.

## Sharing characters

Send the exported file to the other person. If they use Quilltap, send the `.qtap` file and they import it with **Import Data**. If they use SillyTavern, send the `.json` file from the character's page. Before sending a `.qtap` file, remember that it contains the character's memories (if you included them), photographs and mail. Leave out anything private.

## Editing an export by hand

A `.qtap` file is plain text with one JSON record on each line. The line with `"kind":"character"` holds the character's fields inside its `data` object. You can open the file in a text editor, change a field, save it and import it again.

Be careful with this:

- Every line must remain valid JSON, and each record must stay on its own line. If a line is broken, the import stops and names the line number.
- Do not edit IDs, and do not delete lines that other lines refer to.
- Photographs and other binary files are stored in the same file as encoded data. Leave those lines alone.

For small changes it is almost always easier to import the character and edit it on its own page.

## If something goes wrong

**The import says the file is not valid.** For a SillyTavern import, check that the file ends in `.png` or `.json` and that the PNG really is a character card. An ordinary picture has no character data in it. For **Import Data**, check that the file is a `.qtap` file and was not cut short by an interrupted download. Try exporting it again.

**A `.qtap` export is very large.** Photographs in the vaults make up most of the size. The size estimate on the options step tells you before you export. To make it smaller, export fewer characters at a time.

**The imported character has no avatar.** A SillyTavern JSON file has no image, and a PNG only helps if it was the card image. Open the character and set an avatar from the avatar menu in the page header.

**The character was imported twice.** Importing a SillyTavern card always creates a new character. Delete the extra one from the Characters page. For `.qtap` imports, use the default **Skip existing entities** strategy to avoid duplicates.

**Export is missing for one character.** Archived characters cannot be exported. Open the character's page and click **Rehydrate**.

**The imported prompts behave oddly.** Prompts from other programs may rely on features Quilltap handles differently. Read the character's prompts and edit them.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora")`

## Related Pages

- [AI Character Import](ai-character-import.md) — build a character from notes with Summon From Lore
- [Characters](characters.md) — how characters work
- [Character Creation](character-creation.md) — making a character by hand
- [Character Editing](character-editing.md) — changing a character's fields
- [Import & Export Data](system-import-export.md) — the full Import / Export tool in Settings
- [System Backup and Restore](system-backup-restore.md) — backing up the whole instance
- [The Atlas](atlas.md) — named places and things; bring in a card's lorebook
