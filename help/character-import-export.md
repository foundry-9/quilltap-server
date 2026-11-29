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
| Give a character to someone who uses SillyTavern | The download button on the character, or **Export…** on the character's page (a SillyTavern `.json` file) |
| Bring in a SillyTavern card (`.png` or `.json`) | **Import from SillyTavern** on the Characters page |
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

This is a quick, single-character download in the format SillyTavern reads.

1. Open the **Characters** page and click the download icon on the character's card, or open the character and choose **⋯** (More actions) then **Export…**.
2. A `.json` file named after the character downloads at once. There are no options to choose.

What the file contains: name, title, description, personality, scenario, first message, example dialogues and the default system prompt. If the character has more than one scenario, they are joined into one scenario text, each under its own heading. Memories, wardrobe, photos, the avatar and tags are not included.

If the character was originally imported from SillyTavern, Quilltap keeps the original card data and writes your current values over it, so extra SillyTavern fields survive the round trip.

## Import a .qtap file

1. Open **Settings**, find the **Import / Export** card and click **Import Data**.
2. Drag a `.qtap` file onto the dialog, or click it to browse. (Older exports ending in `.json` are accepted too.)
3. Review the preview. It shows the export type, when it was made, the Quilltap version that made it, and every item in the file with a checkbox. Items that already exist in your Quilltap are marked **Exists**. Untick anything you do not want.
4. On the options step, choose a **Conflict Strategy** for items that already exist:
   - **Skip existing entities (default)** keeps what you have and does not import the duplicate.
   - **Overwrite existing entities** replaces yours with the imported version.
   - **Import as duplicates** creates a second copy with new IDs.
5. If the file contains memories, tick **Import associated memories** to bring them in.
6. Click **Import**.

The vault arrives whole, so the avatar, photos, mail and wardrobe are in place immediately. Nothing needs to be uploaded again. Files exported by older versions of Quilltap carry no vault. They still import, but the character arrives without photographs, mail or an avatar.

## Import a SillyTavern card

1. On the **Characters** page, click **Import from SillyTavern**.
2. Choose a `.png` or `.json` file. A SillyTavern card is often a PNG image with the character data hidden inside it.
3. Click **Import**. The new character appears in your list.

What comes across:

| SillyTavern field | In Quilltap |
|---|---|
| Name, title, description, personality | The same fields |
| First message, example dialogues | The same fields |
| Scenario | One scenario titled **Default** |
| System prompt | One system prompt named **Default**, set as the default prompt |
| The card image (PNG only) | The character's avatar |

If the card has no scenario or no system prompt, Quilltap does not create an empty one. Quilltap also keeps a copy of the original card data, which is what lets extra SillyTavern fields survive if you export the character again.

What does not come across: tags, memories, wardrobe and relationships. SillyTavern has no equivalent of a manifesto either, so that field starts empty.

Quilltap reads the version 2 card format, and also files that hold the character fields directly. A card in another format may be refused.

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
