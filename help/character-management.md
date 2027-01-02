---
url: /aurora
---

# Managing Characters

> **[Open this page in Quilltap](/aurora)**

This page covers the things you do with a character once they exist and need looking after: restoring the built-in guides, giving a character help tools, archiving and restoring a character, deleting one, choosing who plays opposite them, and marking non-player characters.

## Restore the Built-in Characters

Quilltap comes with two characters, Lorian and Riya. They are guides who can search Quilltap's help pages, read your settings and take you to the right screen. If you edited them badly, deleted them, or they came out empty, you can restore them.

1. Click **Characters** at the top of the rail.
2. Click **Reset Built-in Characters**.
3. Read the confirmation, then click **Reset Built-ins**.

What this does:

- It deletes the existing Lorian and Riya, if they exist, then imports fresh copies of the first-run versions. It finds them by name, so any character of yours named Lorian or Riya is replaced too.
- The new copies take over the same internal IDs, so existing chats with them keep working.
- It replaces everything on those two characters: their text, wardrobe and your edits. Their chats and pictures stay where they are. They also keep their Groups, their places on project rosters, and their role as another character's conversation partner.
- It deletes the memories they had gathered. The Commonplace Book (a character's long-term memory) starts again from the memories that ship with the new copies.

Use it when:

- Lorian or Riya show only a letter where a portrait should be, or have an empty personality, no system prompt or no wardrobe.
- You want the current first-run editions. An instance that was created earlier keeps the earlier editions, and any changes you made to them, until you reset.

Each reset leaves behind the old copy's vault (its folder of files) in the Scriptorium (Quilltap's document library), renamed in the form "Lorian Version … Store". See "What Deleting Leaves Behind" below. These retired stores can be deleted.

## Give a Character Help Tools

Help tools let a character look things up in Quilltap itself. When they are on, the character can call three tools:

- `help_search` searches the Quilltap help pages.
- `help_settings` reads your instance configuration, such as connection profiles, themes and templates, so the character can see your setup.
- `help_navigate` opens a Quilltap screen for you.

None of these changes anything. API keys, passphrases and other secrets are never shown through `help_settings`.

To turn them on for a character:

1. Open the character's page and click **Chat Defaults**.
2. In the **Tools in a new chat** card, find **Help tools**.
3. Choose **Enabled**. The change saves at once.

The menu has three choices:

| Choice | Meaning |
|---|---|
| **Inherit** | Follows the built-in default, which is off. The menu says "currently disabled". |
| **Enabled** | Help tools are on for this character. |
| **Disabled** | Help tools are explicitly off. |

Lorian and Riya have help tools enabled. Every other character has them off unless you turn them on.

A tool is something a model can call to do something besides write text. Only some models can call tools. A character needs a connection profile whose model supports tool use to be a help character. See [Help Chat](help-chat.md) for how help characters are used.

## Archive a Character

Archiving is a middle step between keeping a character active and deleting them. It is for characters whose story is paused. Archiving packs the character's heavier belongings into one sealed file and takes the character out of play, without deleting anything anyone said.

### What Archiving Changes

**Packed into the bundle and cleared away:**

- Their memories. Their Commonplace Book goes silent.
- Their mail, the whole mail folder.
- Every photo except the avatar.
- Their conversation summaries.

**Kept exactly as they are:**

- Every character field. You can still read all of it on their page.
- Their avatar, so old chats keep their face.
- Their wardrobe.
- Every chat they took part in. Their seats in those chats are set to absent; a seat they had already left stays left.
- Every picture an old chat shows them with, including disguise portraits.
- What other characters remember about them. Archiving silences the character, not other people's memories of them.

### While a Character Is Archived

An archived character:

- shows an **Archived** badge,
- takes no turns in any chat, receives no mail and answers no @-queries,
- cannot be added to new groups or project rosters, though existing memberships stay,
- cannot be exported, because the bundle is their export,
- gains no new memories. Adding one by hand is refused with a message saying the character is archived; restore the character first,
- cannot be edited. Their page is read-only,
- and takes no new files. See below.

**An archived character's document store takes nothing new.** Every character has a private document store, called a vault. While the character is archived, you cannot save a picture to their album, upload or write a file in their vault, make a folder there, or move or copy a file into it. This is true from a chat, from the Scriptorium (the page that lists document stores) and from the `quilltap` command line. Quilltap refuses with a message that says the store belongs to an archived character, and nothing is saved. In the Scriptorium the vault has an **Archived** badge, and a chat's **Save Image** dialog does not offer the character's album. You can still open the files that are there, copy them to another store, move them out or delete them: use the ⋮ menu of a file or folder in the Scriptorium. One file has to stay: `properties.json`, which holds the character's settings. Quilltap cannot rehydrate the character without it, so you cannot move or delete it until the character is back. To add something, click **Rehydrate** on the character's page first.

The Characters page hides archived characters. Click **Show Archived** to see them at the end of the list, each marked "Resting in the archive."

### How to Archive

1. Open the character's page.
2. Click **⋯** in the header and choose **Archive…**.
3. Read the dialog, which lists what is packed and what stays. Click **Archive**, or **Leave Them Be** to cancel.

If something that belongs in the bundle is damaged and cannot be packed, such as a memory, Quilltap refuses to archive the character and the message says what. Nothing is deleted, and the character stays active.

The bundle is saved as a file named `character-archive.qtap` inside the `files/` folder of your Quilltap data directory. It is an ordinary file record, so it also shows on the Files page.

### Wake a Character With Rehydrate

1. Open the archived character's page.
2. Click **Rehydrate**.

Quilltap unpacks the bundle and puts back every memory, letter and photo in its original place, with the same identifiers. Each memory keeps its dates and its link to the chat and project it came from. Nothing that is still in the vault is duplicated. The character's seats in their chats return as they were before the archive (active, silent or absent), and their memories are indexed again in the background, which can take a little while. A dialog then asks whether to keep the bundle as a spare copy (**Keep It**) or throw it away (**Discard the Bundle**). Keeping it costs only disk space. You can discard it later from the Files page, except while the character is still archived, because then it is the only copy.

**Files you moved out stay where you put them.** If you moved a file from the archived character's vault to another document store, rehydrating does not bring it back, and the file keeps any change you made to it. When the rehydration is done, a message says which files these are and the store they are in now. The message names up to ten files for each store and counts the rest. A portrait that you moved out is still the character's portrait. If you want a file back in the vault, move it there after you rehydrate. There are exceptions, and the message names these too:

- A file that you deleted from the vault, or moved out and then deleted, comes back from the bundle. If it was a picture that no longer serves as a portrait anywhere, it comes back without being named.
- A file that you moved to a store that keeps its files in a folder on your disk comes back as well. You then have two copies.
- A folder that you moved out comes back empty. Its files stay where you put them.

If rehydration is interrupted, the character simply stays archived with the bundle intact. Click **Rehydrate** again and it picks up where it left off.

If a message says that a file in another document store has the place of a file in the archive, nothing was rehydrated. To keep that file, copy it under another name. Then delete the one the message names and click **Rehydrate** again.

A character whose vault has lost its `properties.json` file cannot be rehydrated. You can delete the character, or restore it from a [backup](system-backup-restore.md). Quilltap does not let you delete or move that file while the character is archived, so this only affects a vault that was damaged earlier.

Before Quilltap 5.1, a rehydrated character's memories lost the chat, project and character they were linked to, and were dated to the day of the rehydration. Quilltap now puts these back by itself, in the background, from the archive bundle. It can only do so if you have not deleted the bundle. A memory whose text or summary you have edited since keeps the date of your edit as its updated date.

If the character was archived before Quilltap 4.17, rehydrating also updates the pictures of their clothing, objects, Atlas entries and disguises to the way 4.17 identifies stored files. A picture whose image file is gone stays as it was and shows nothing. If this update fails, the character is still rehydrated and the result lists a warning. Choose the missing pictures again on each item.

### Archives and Your Passphrase

The bundle is encrypted with your instance passphrase, or with Quilltap's internal key if you have not set one.

- Changing your passphrase re-encrypts every archive. The passphrase card tells you how many there are before it starts, and if it is interrupted it lists which bundles still use the old passphrase. See [Database Protection](database-protection.md).
- A bundle that was sealed under an older passphrase opens only with that older passphrase. Quilltap says so plainly when you try.
- **Delete All Data** and a replace-mode restore can leave the archive bundles in place if you leave their checkbox ticked. A bundle left that way is a loose file. You can import it, but you can no longer rehydrate it, because the character's record is gone. See [Delete All Data](system-delete-data.md).

From the command line, `quilltap characters export <name>` writes an archived character's bundle out as a plain `.qtap` file. See [CLI Documentation](cli-docs.md).

## Delete a Character

Deleting is permanent and cannot be undone. If you only want a character out of the way, consider archiving them, or hiding them with a tag. See [Organizing Characters](character-organization.md). If you may want them again, export them first with **⋯** then **Export SillyTavern JSON**, which downloads a JSON file. For everything, including memories and photos, use a `.qtap` export instead; see [Importing and Exporting Characters](character-import-export.md).

To delete a character:

1. Click the trash icon on their card on the Characters page, or open their page and click **⋯** then **Delete…**.
2. Wait for the dialog to list what the character has. It shows:
   - **Exclusive chats**: chats in which this is the only AI-controlled character. A chat with another AI-controlled character is not exclusive. A character you play (some apps call this a persona) does not count, so a chat between only the two of you is exclusive.
   - **Exclusive images**: images that belong only to this character and its exclusive chats. The dialog counts two kinds: the character's own portraits, and images that were generated in an exclusive chat or uploaded into its message box. An image is not counted if another character uses it, if a chat you keep attaches it or shows it as a background or portrait, if a project uses it as a background, or if it is your own profile picture. Only attachments count for messages: a picture that a message in a kept chat shows through a link in its text, without attaching it, is not protected.
   - The number of memories.
3. Tick **Delete exclusive chats** or **Delete exclusive images** if you want those to go too. Both boxes start unticked, so by default only the character and their memories are deleted, and the chats and images are kept. Images that were made in the exclusive chats are deleted only if you tick both boxes. With only the images box ticked, just the character's own portraits go.
4. Click the red button. Its label names everything that will be deleted, and changes as you tick the boxes:
   - **Delete character** when no box is ticked.
   - **Delete character and 3 chats** when only the chats box is ticked.
   - **Delete character and 12 images** when only the images box is ticked.
   - **Delete character, 3 chats and 12 images** when both are ticked.

**Cancel** is selected when the dialog opens, so pressing Enter cancels. Memories are always deleted with the character; the dialog's text says so, and the button does not count them. If the dialog says "Failed to load preview", the button reads **Delete character** and removes only the character. Every chat and image is kept, because the dialog could not show you what was there.

**Delete exclusive images** never deletes a file that you only attached to a chat. A picture or document picked with **Attach file from library** stays where it is, in your files, a photo album or a document store. So does a picture from one of those places that you chose as the character's portrait. A portrait counts as the character's own only if it is where Quilltap itself stores portraits, in the `images` folder of the character's vault: portraits made in chats, and the picture that came with an imported or built-in character. Images in a project's document store and uploaded documents such as PDFs also stay. An avatar that was made while the character wore a disguise is kept. So are older portraits in the character's vault that the character is not wearing now and that were not made in one of the deleted chats. A picture that a document only mentions by its address is not protected.

If the dialog says that the pictures could not be accounted for, Quilltap could not read something it needs to tell which images are used elsewhere, for example a damaged list of portraits. The dialog gives the reason and does not offer to delete images. If the reason is a project whose settings are missing, restart Quilltap: it repairs such a project when it starts. You can still delete the character and its chats. If Quilltap finds this out only after you click the red button, it deletes nothing and shows the reason. Untick **Delete exclusive images** and click the button again.

After the character is gone, Quilltap checks once more before it deletes the images. If an image has been moved or put to use somewhere else in the meantime, or cannot be checked or deleted, it is kept. The message that confirms the deletion then says how many images were kept.

If Quilltap says that the character could not be deleted, the character is still there, and so are their Groups and project rosters. This happens when a memory, or one of the chats you asked to delete with them, could not be deleted. Some of the exclusive chats may already be gone. Try again, and Quilltap deletes the character and the rest of the chats. Images from chats that were already gone are not deleted by the second try.

### What a Deleted Character Is Removed From

- The Groups they were in. Each Group's member count goes down to match. See [Groups](groups.md).
- The character roster of every project. See [Project Characters](project-characters.md).
- Other characters' **Conversation partner** setting. A character that named the deleted one goes back to **No default partner**.

If one of these cannot be changed at that moment, for example because a project's settings are damaged, the character is still deleted and that entry stays.

### What Deleting Leaves Behind

- Chats that you keep still show what the character said.
- Other characters' memories of the deleted character stay.
- Text in other characters that mentions the deleted one is not changed. Edit it yourself if it matters.
- The character's vault stays in the Scriptorium. Quilltap renames it to the form "Name Version … Store" (with a timestamp in place of the dots) so that a new character with the same name can have the plain name. Delete it in the Scriptorium if you want it gone. See [Scriptorium](mount-points.md).

## Choose Who Sits Opposite a Character

Quilltap has no fixed "partnership" between characters. It has two features that cover the same ground.

### The Default Conversation Partner

An AI-controlled character can name the character you usually play opposite them. A conversation partner must be a character you play.

1. Open the character's page and click **Chat Defaults**.
2. In the **Conversation partner** card, choose a character, or **No default partner**.

It saves at once. When you start a new chat with this character alone, the New Chat dialog adds the partner to the cast and ticks them under **Chat as…**, so you play the partner. You can untick them and tick someone else for any chat. Changing the partner does not affect chats that already exist. See the **Choosing who you play** section of [Chats](chats.md).

Some points to know:

- Only characters you play can be partners. A character is yours to play when **You play this character** is on in **Abilities**, or when their connection profile is **User Acts As Character**. If you have none, the card links to the New Character form.
- A character you play has no partner, and the menu is disabled.

### Several Characters at Once

For a scene with several AI-played characters, start a chat with more than one character, or add participants to a chat in progress. Each speaks from their own prompt and memories, and they address each other as readily as they address you. See [Multi-Character Chats](chat-multi-character.md) and [Chat Participants](chat-participants.md).

Characters work well together when they have different viewpoints and voices and a reason to be in the same scene, such as a serious detective and a joking sidekick. Characters with a shared history bring it with them if you record it in their text.

## Record Relationships Between Characters

Quilltap has no relationship screen and does not link one character's text to another character. You record a relationship in plain words in the character's Dossier, on the **Details** section:

- Put what others can see in **Identity** or **Description**. Example: "She works closely with Detective Chen at the precinct."
- Put what the character feels in **Personality**. Example: "You are devoted to Catherine and quietly resent your brother Daniel."

The model reads this text each turn. When a relationship changes, edit the text. For example, change "best friends with James" to "was best friends with James until they fell out." The characters also form their own memories of each other in chats. For standing instructions that apply to every member of a set of characters, see [Groups](groups.md).

## Play a Character Yourself

You can take over any character. Open **Abilities** and, in the **Control** card, turn on **You play this character**. You then write that character's lines yourself, and they can be chosen as your stand-in in other characters' chats. You can also click the person icon on the character's card on the Characters page. Choosing **User Acts As Character** as the character's default connection profile does the same thing.

## Mark a Non-Player Character

A non-player character (NPC) is a supporting player. To mark one:

- Open **Abilities**, and in the **Control** card turn on **Non-player character**, or
- Open the character's page, click **⋯** and choose **Convert to NPC**.

The header then shows an **NPC** badge. NPCs are listed after regular characters on the Characters page, and they do not appear on the Home page's character shelf. Nothing else about how they chat changes. Choose **Convert to character** in the same menu to undo it.

### Create an NPC in the Middle of a Chat

You can make an NPC without leaving a chat. Quilltap does not invent one by itself, but you can add one in a few steps:

1. In the chat, open the Participants drawer and click **Add Character**.
2. In the **Add Character to Chat** dialog, click **Create New NPC** (labelled "Add an ad-hoc character").
3. Fill in **Name**, **Description** and **Connection Profile**. These three are required. **Physical Description**, **Scenario**, **System Prompt** and **Avatar** are optional. The description is used as both the description and the personality. For the avatar, JPEG, PNG, GIF, WebP, AVIF and SVG files up to 10 MB are accepted.
4. Click **Create NPC**. The new NPC is selected in the picker. Choose any other options and click **Add Character**.

This is a real character, not a temporary one. It is saved with the **NPC** badge and appears on the Characters page after your regular characters. Delete it from there if you do not want to keep it. You can also make one on the New Character form and mark it as an NPC. See [Chat Participants](chat-participants.md) and [Creating Characters](character-creation.md).

## Make a Variation of a Character

Quilltap has no Duplicate or Clone command. To make a variation, such as the same character in another era, create a new character and copy across the fields you want to keep.

## Common Questions

**I archived a character and now I cannot find them.** Click **Show Archived** on the Characters page.

**Archiving a character ended with an error.** Reload the character's page. If it shows the **Archived** badge, the character is archived and its bundle is safe. You can rehydrate it at any time. If there is no badge, nothing was packed away and you can archive the character again. When Quilltap cannot tell whether the archive was completed, it keeps the bundle, so an extra bundle file may stay in the `files/` folder. It does no harm.

**A save says that a store belongs to an archived character.** The file or picture was going to that character's vault, or it has a hard link there (the same file under a second address), which the save would also have changed. Nothing was saved. Click **Rehydrate** on the character's page and save again, or save somewhere else. If the message says that the file is hard-linked, there is another way: open the ⋮ menu of the file you are saving, in the Scriptorium, choose **Unlink from its twins** and save again. The vault then keeps the old text.

**The Rehydrate button does nothing, or says the bundle cannot be opened.** The bundle was sealed under a different passphrase than the one now in effect. Use the passphrase that was in effect when it was archived.

**I deleted a character by accident.** Deletion cannot be undone. If you have a backup, restore it. See [Backup and Restore](system-backup-restore.md). If you exported the character first, the export file holds their fields.

**I turned on help tools but the character cannot use them.** Check that their connection profile uses a model that supports tool use. See [Connection Profiles](connection-profiles.md).

**I do not want Lorian and Riya.** You can delete them like any other character. **Reset Built-in Characters** brings them back.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora")`

## Related Pages

- [Characters Overview](characters.md) — how characters work
- [Creating Characters](character-creation.md) — making a new character
- [Editing Characters](character-editing.md) — changing a character's fields
- [Organizing Characters](character-organization.md) — tags, favorites and quick-hide
- [Importing and Exporting Characters](character-import-export.md) — backup and sharing
- [Groups](groups.md) — sets of characters with shared instructions
- [Multi-Character Chats](chat-multi-character.md) — scenes with several characters
- [Chats](chats.md) — conversations with characters
