---
url: /photos
---

# Your Photo Gallery (My Photos)

> **[Open this page in Quilltap](/photos)**

**My Photos** is a page where you keep and search the pictures you want to hold on to. Saving a picture from a chat to an album keeps it where you can find it later. You can then find it again by describing it, view where else it is used, download it, or remove it.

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

Search works the same way in every album. **Remove from this album** removes the picture from whichever album you are looking at. A character's album here is the same one shown in the **Photos** card on the character's page, so a photo removed in one place disappears from both.

## Browsing

The page shows a grid of thumbnails with a count at the top, such as "12 photos". More photos load as you scroll. If a batch fails to load, the page says so and offers **Try again**. When you reach the end of a long gallery the page says so.

A thumbnail with a small number on it means the same image is used in that many places: this album, other albums that kept it, and chat attachments that still point at the same file. A red **Uncensored** badge in the top-left corner means an uncensored image provider drew the picture. Hover over it for details (see [The Concierge](the-concierge.md)).

Click a thumbnail to open the detail card. It shows:

- the picture,
- **Original prompt**: the text used to generate it, when known,
- the caption you gave it, if any,
- **Tags**,
- **Linked in** a number of places, listing every album or document store that holds the same picture, by store name and path, and
- **Identity**: technical identifiers, useful if you are tracing a file.

The buttons along the bottom are:

- **Remove from this album**
- **Download**: saves the picture as a file (a save dialog in the desktop app, your browser's normal download otherwise)
- **Copy**: places the picture on your clipboard so you can paste it elsewhere
- **Share…**: sends the picture to another app through your system's share menu. It appears only where your system can share files; see [Sharing a File or Picture](sharing.md)
- **Close**

## Searching

Type a phrase in the search box ("Search by prompt, caption, scene, or tag…") and click **Search**. Quilltap searches by meaning, not by exact words. It compares your phrase with each photo's generation prompt, a snapshot of the scene when it was saved, your caption and tags, and returns the best matches. A search for "sunroom" can find a picture that was described as "a glass-walled conservatory". A line above the grid says how many matches were found, or that there were none.

Search only returns results that match well. A phrase that resembles nothing in your photos gives "No matches for" your phrase instead of a list of poor guesses. To go back to the full list, click **Clear**.

Search needs an embedding profile (the setting that lets Quilltap compare meanings). See [Embedding Profiles](embedding-profiles.md). Pictures saved a moment ago may take a short while to become searchable, because the text has to be indexed first.

## Removing a picture

1. Click the thumbnail to open the detail card.
2. Click **Remove from this album**.
3. Click **Remove from album** in the confirmation.

The link is removed from this album. If this album was the last place that used the image file, the file is deleted. If another album, a chat attachment or anything else still uses it, the file stays and only this album's link goes.

## If something goes wrong

**My Photos is empty.** Nothing has been saved yet. Save an image from a chat as described above. Pictures kept by characters are in their own albums, not in My Photos. Use the album list to look at them.

**Search finds nothing.** Try a different wording, or describe the scene rather than a name. If it never finds anything, check that you have an embedding profile set up, and give newly saved pictures a little time to be indexed.

**A picture I saved is not under My Photos.** You may have chosen a character's album in the save dialog. Use the album list on this page to switch to that character.

**I removed a picture and it is still in a chat.** Removing it from an album does not touch the chat's own copy.

**A thumbnail shows a broken image.** The file may have been deleted from the store it lived in. Remove the entry from the album.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/photos")`

## Related Pages

- [A Character's Photo Album](character-gallery.md) — albums that belong to characters
- [The Chat Gallery](chat-gallery.md) — every picture in one conversation
- [The Photo Album tools](keep-image-tools.md) — how characters keep and re-attach images
- [Embedding Profiles](embedding-profiles.md) — what makes search by meaning work
- [The Scriptorium](mount-points.md) — the document stores that hold albums
