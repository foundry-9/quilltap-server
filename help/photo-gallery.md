---
url: /photos
---

# Your Photo Gallery (My Photos)

> **[Open this page in Quilltap](/photos)**

**My Photos** is a page where you keep and search the pictures you want to hold on to. Saving a picture from a chat to an album keeps it where you can find it later. You can then find it again by describing it, see where else it is used, organize it into folders, download it, or delete it.

To open it, open **Library** and choose **My Photos**.

## Saving a picture to an album

You can save any image in a chat: one a character generated, an avatar, a file you uploaded, or a story background.

1. In the Salon (Quilltap's chat screen), find the image in a message and click the bookmark button on the message's toolbar. The tooltip reads "Save image to a photo album". When you have the enlarged view open, its bookmark button does the same job.
2. The **Save image to album** dialog opens. Use the album list to choose where the picture goes. Albums are grouped as **Character**, **Project**, **Document Store** and **Quilltap General**. The character you play (some apps call this a persona) appears with "(you)" after the name.
3. Optionally type a note in the caption box ("A short note to remember this image by"). It can be up to 200 characters, and it becomes searchable.
4. Click **Save image**.

Saving does not copy the image. The album and the original share one file, so it costs no extra disk space, and the original stays where it was. If the album already holds that picture, the dialog tells you and gives the date it was filed.

A second route covers pictures that have no message, such as backgrounds Quilltap painted quietly or the cast's standing portraits. The **Gallery** in the chat sidebar's **Organize** drawer lists every picture in that conversation and offers the same save dialog. See [The Chat Gallery](chat-gallery.md).

Characters can also keep images in their own albums using the `keep_image` tool. See [The Photo Album tools](keep-image-tools.md).

## What My Photos shows

My Photos gathers every picture filed in:

- Quilltap General (the shared store for everything that is not tied to a project or character),
- Quilltap Uploads (the store that holds files you uploaded yourself),
- your project albums, and
- your other document stores.

It does not include characters' albums. A character's album holds the photographs they kept and any portraits you promoted from their Avatar Rolls, and stays in the character's vault (the document store Quilltap keeps for that character). See [A Character's Photo Album](character-gallery.md).

## Choosing an album

Below the page title is an album list. It starts on **My Photos**. You can instead choose a single album from the groups **Characters**, **Projects**, **Document stores** or **Quilltap General**, and the page shows only that album.

A single album is the `photos/` folder of one store, so it can have folders of its own. They are listed above the pictures. Click one to go into it, and use the path across the top to go back. **New folder** makes a folder, and **Upload here** adds pictures from your computer to the folder you are in. A character's album here is the same one shown in the **Photos** card on the character's page, so a change in one place shows in both.

In a store that is a folder on your disk, `photos` can be a symbolic link to another folder in the same store. The album then shows the pictures in that other folder, and new pictures are filed there. If you later convert the store to the database, which has no symbolic links, that folder is renamed to `photos`. The exception is a link to one of the folders that a project's, a group's or Quilltap General's store keeps under a fixed name (`Atlas`, `Wardrobe`, `Inventory`, `Disguises`, `Mail`, `Scenarios`, `Tools` or `Themes`), or to a folder inside one. That folder keeps its name, so what is in it stays where Quilltap reads it, and the pictures stay in it. If Quilltap cannot read where the link leads, for example because the drive is not connected, saving a picture to the store or converting it fails with an error. Try again once the folder can be read.

## Browsing

The page shows the pictures as tiles. **List** and **Pictures** above them switch between rows and tiles, and Quilltap remembers your choice for all picture views. A count line says how many pictures there are.

On **My Photos**, pictures load in batches. Click **Load more** at the bottom to see the next batch. If a batch fails to load, the button reads **Try again**.

A red **Uncensored** badge in the top-left corner of a tile means an uncensored image provider drew the picture. Hover over it for details (see [The Concierge](the-concierge.md)).

## The detail card

On **My Photos**, click a picture to open its detail card. The card shows:

- the picture, with the date it was saved,
- **Original prompt**: the text used to generate it, when known,
- **Caption**: the note you gave it, if any,
- **Tags**,
- **Linked in** a number of places: every album or document store that holds the same picture, by name (or by the character who kept it) and path, marked **Album** or **Vault** (a character's vault), and
- **Identity**: technical identifiers, useful if you are tracing a file.

The arrow buttons at the top step to the previous or next picture. The buttons along the bottom are:

- **Delete**: the same as **Delete** in the picture's **⋮** menu (see "Deleting a picture" below). It is missing when the picture's store does not allow deleting.
- **Download**: saves the picture as a file (a save dialog in the desktop app, your browser's normal download otherwise)
- **Copy**: places the picture on your clipboard so you can paste it elsewhere
- **Share…**: sends the picture to another app through your system's share menu. It appears only where your system can share files; see [Sharing a File or Picture](sharing.md)
- **Close**

In a single album, clicking a picture opens the enlarged view instead. Use its arrows (or the Left and Right arrow keys) to step through the pictures in the same folder. It lists the characters whose albums hold the picture, offers **Save to photo album** for another character, and has **Download**, **Copy** and, where your system can share files, **Share…**.

## The ⋮ menu on a picture

Every picture has a **⋮** menu with the same choices as a file on the Files page. Which ones appear depends on the store the picture is in. A picture in a frozen store cannot be renamed, moved or deleted. The choices are:

- **Open**: the detail card (on My Photos) or the enlarged view (in a single album).
- **Rename**, **Move to…**, **Copy to…** and **Hard link to…**: change the file's name or put it in another store or folder. A hard link puts the same picture in a second place without a second copy.
- **Where else this appears…**: every album and store that holds the same picture.
- **Edit description…**: the description Quilltap and characters see for the picture. For a picture that was saved to an album, this is also its caption. See "Changing a caption" below.
- **Download**, **Share…** and **Delete**.

**Select** lets you tick several pictures to move, copy or delete at once.

## Changing a caption

Choose **Edit description…** in the picture's **⋮** menu, here or on the Files page, and save the new text. For a picture that was saved to an album (with **Save image to album**, to My Photos, or by a character), the new caption then appears:

- on the picture's detail card,
- in the character's list of kept pictures, if the album belongs to a character, and
- in search, once the new text has been indexed.

A caption may have several lines. The detail card shows all of it, as one paragraph. Save an empty description to remove it. The change applies to this copy only. If the same picture is also in another album, that copy keeps its own caption.

A caption cannot be changed while the picture's store is frozen or being converted.

## Searching

Type a phrase in the search box ("Search by prompt, caption, scene, or tag…"). The results appear as you type. On **My Photos**, Quilltap searches by meaning, not by exact words. It compares your phrase with each photo's generation prompt, a snapshot of the scene when it was saved, your caption and tags, and returns the best matches. A search for "sunroom" can find a picture that was described as "a glass-walled conservatory". The count line says how many pictures matched. Clear the box to go back to the full list.

Search only returns results that match well, so a phrase that resembles nothing in your photos finds nothing rather than poor guesses.

Search by meaning needs an embedding profile (the setting that lets Quilltap compare meanings). See [Embedding Profiles](embedding-profiles.md). Pictures saved a moment ago may take a short while to become searchable, because the text has to be indexed first. In a single album the search box ("Search this album…") matches file names instead.

## Deleting a picture

1. Open the picture's **⋮** menu and choose **Delete**, or click **Delete** on its detail card.
2. Click **Delete file** in the confirmation.

The picture is removed from the album you see it in. If the same picture is also somewhere else (another album, a chat, a store), that other place keeps it.

If the picture is in use, for example as a character's portrait, as a character's avatar in a chat, or as an attachment on a chat message, Quilltap asks a second time and lists each use. If you confirm, the picture is removed from each of them too. A message that carried it gets a note saying its attachment was deleted, and a character that used it as a portrait has no portrait until you choose another.

Deleting is permanent. Quilltap has no trash to recover from.

## If something goes wrong

**My Photos is empty.** Nothing has been saved yet. Save an image from a chat as described above. Pictures kept by characters are in their own albums, not in My Photos. Use the album list to look at them.

**A save says the store is frozen or is being converted.** Nothing was saved. Wait until the conversion has finished, or open the Scriptorium, edit the store and untick **Frozen**. Then save the picture again. The dialog does not list the album of a frozen store. You can still look at that album on the Photos page.

**I saved a picture to My Photos and it is not there.** The Quilltap Uploads store may be frozen, if an earlier version turned it off. Its pictures are still listed, but nothing new can be saved to it. Untick **Frozen** for it in the Scriptorium.

**Search finds nothing.** Try a different wording, or describe the scene rather than a name. If it never finds anything, check that you have an embedding profile set up, and give newly saved pictures a little time to be indexed.

**A picture I saved is not under My Photos.** You may have chosen a character's album in the save dialog. Use the album list on this page to switch to that character.

**Move to… or Delete is missing from the menu.** The picture's store is frozen or busy converting. Open the Scriptorium and check the store.

**The delete asked a second question.** The picture is in use. Read the list it shows. Click **Cancel** to keep the picture, or confirm to remove it from those uses as well.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/photos")`

## Related Pages

- [A Character's Photo Album](character-gallery.md) — albums that belong to characters
- [The Chat Gallery](chat-gallery.md) — every picture in one conversation
- [The Photo Album tools](keep-image-tools.md) — how characters keep and re-attach images
- [Embedding Profiles](embedding-profiles.md) — what makes search by meaning work
- [The Scriptorium](mount-points.md) — the document stores that hold albums
