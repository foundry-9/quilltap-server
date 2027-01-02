---
url: /aurora
---

# A Character's Photo Album

> **[Open this page in Quilltap](/aurora)**

Every character has a photo album: a collection of pictures that belong to them. It holds portraits you have uploaded, images the character kept during a chat, and portraits you promoted from the ones Quilltap generated for them. You can use it to choose a character's avatar (the picture that represents them throughout Quilltap), to keep images you like, and to clear out ones you do not.

Below the album are two more sections: **Avatar Rolls**, which holds the portraits Quilltap generated automatically, and **Wardrobe Pictures**, which holds pictures of the character's clothes.

## Where to find it

1. Open the **Characters** page and click a character.
2. Open the **Appearance** section.
3. Find the **Photos** card. Its **Photo Album** heading says how many photos the album holds. Click the heading to open the album.

The same album also appears on the **My Photos** page, where you can choose a character's album from the album list. See [Your Photo Gallery](photo-gallery.md).

## Where the pictures are stored

The album is the `photos/` folder in the character's vault (the document store that belongs to them, which also holds their wardrobe and memories). You can see it in the Scriptorium (Quilltap's document store browser). One image can sit in several places at once, such as your own gallery, a chat and two characters' albums, and Quilltap still keeps only one copy of the file. A picture a character keeps during a chat also gets a small Markdown note beside it with the generation prompt, a snapshot of the scene, tags and any caption.

If the character has no vault yet, the album says so. Save any change to the character once and Quilltap creates the vault.

## What you can do in the album

The album is a file browser over the `photos/` folder. **List** and **Pictures** switch between rows and tiles. Folders inside `photos/` are listed above the pictures: click one to go into it, and use the path across the top to go back. Click a picture to open an enlarged view, where the arrows step through the pictures in the same folder.

- **Upload**: click **Upload here** and choose image files from your computer. They go into the folder you are in.
- **New folder**: makes a folder where you are, to sort the album. **Delete** in a folder's **⋮** menu deletes the folder and every file inside it, including files that are not pictures and so are not shown in the album. The confirmation says how many files that is.
- **Set as avatar**: open a picture's **⋮** menu and choose **Set as avatar**. That picture becomes the character's avatar everywhere: in the Salon (Quilltap's chat screen), the chat list, announcements and the rest of Quilltap. To remove the avatar without choosing another, use **Clear Avatar** in the avatar picker (see the next section).
- **Rename**, **Move to…**, **Copy to…**, **Hard link to…**, **Edit description…**, **Download** and **Share…** are in the same **⋮** menu and work as they do on the Files page. For a picture that was kept or saved to this album, the description is also its caption: when you change or clear it, the character sees the change the next time they list their pictures, and search uses the new text once it has been indexed. A caption may have several lines, and all of them are kept and searched. Copies of the picture in other albums keep their own captions.
- **Delete**: choose **Delete** in the **⋮** menu, then **Delete file** in the confirmation. The photo is removed from this album. If the same picture is also somewhere else (another album, a chat, your own gallery), that copy stays. If the photo is in use, for example as the character's portrait or as an attachment on a chat message, Quilltap asks a second time and lists each use. Confirming removes it from those uses too. Deleting is permanent.
- **Uncensored badge**: a red **Uncensored** badge on a picture means an uncensored image provider drew it (see [The Concierge](the-concierge.md)). Hover over the badge to see how it came to be drawn that way.

## Choosing the avatar from the character page

Click the character's avatar at the top of the page and choose **Choose from photos…**. The **Select Avatar** window opens. Above the pictures, choose where to look:

- **Photo Album**: this character's album.
- **Avatar Rolls**: the portraits Quilltap generated for this character (see below).
- **All photos**: everything in **My Photos**.

Click a picture to make it the avatar. The window closes. A picture chosen from **Avatar Rolls** is first kept in the album, and the album copy becomes the avatar. **Clear Avatar** at the bottom left removes the avatar. **Import Image** at the top adds a new picture by upload, web address or AI generation, and files it in this character's album so you can choose it.

**Upload…** in the same avatar menu uploads a picture into the album and then opens this window, so you can choose it.

## How pictures get into the album

1. **You upload them**, with **Upload here** in the album, or through the avatar menu.
2. **The character keeps them during a chat.** A character whose tools include `keep_image` can file an image they generated or were shown into their own album. See [The Photo Album tools](keep-image-tools.md).
3. **You save them from a chat.** In the Salon, click the bookmark button on an image and choose the character's album in the **Save image to album** dialog.
4. **You promote an avatar roll.** See the next section.
5. **You click Preview in the Wardrobe's outfit builder** (outside a chat). The portrait goes into the album and also appears in Avatar Rolls. See [The Wardrobe](wardrobe.md).

Existing portraits are included as well. A portrait you set when you created the character, or one that came with an imported SillyTavern card, appears in the album.

If the album already holds a different picture with the same name, both are kept. The new one gets a number, such as `cover (2).webp`.

## Avatar Rolls

**Avatar Rolls** is a collapsible section below the album. Click its heading to open it. The number beside the heading is how many pictures it holds. If Quilltap has not drawn anything for this character yet, the section does not appear.

These are portraits Quilltap generated on its own, not pictures anyone chose to keep. Quilltap draws one portrait for each combination of outfit, image provider and model. When a character changes clothes during a chat, Quilltap draws them once in that outfit and saves the picture. The next time they wear it, Quilltap reuses the saved picture instead of paying for a new one. See [Wardrobe Images](wardrobe-images.md) for how portraits are made.

Each roll can carry a short note: **Portrait** (it is the character's avatar), **In the album** (a copy is kept in the album) and **Shown in** a number of chats. Its **⋮** menu offers the album's choices, plus:

- **Set as avatar**: makes this picture the character's avatar. It is copied into the album first if it is not there already.
- **Keep in the photo album**: adds the picture to the album. It is not offered once the picture is there.
- **Delete**: then **Delete file** in the confirmation. The confirmation says how many conversations are showing this picture. Any chat that was showing it stops pointing at it. If you had kept a copy in the album, that copy stays. If the picture is in use in another way, such as the character's portrait, Quilltap asks a second time and lists each use. The next time the character wears that outfit, Quilltap draws a new portrait.

Click a roll to open the enlarged view, with **Download**, **Copy** and, where your system can share files, **Share…** (see [Sharing a File or Picture](sharing.md)).

Rolls do not appear in the album unless you keep them. If a delete is refused, the picture stays and an error is shown, so you are never told something was removed when it was not.

Older pictures of the same outfit are removed from a chat that nobody has spoken in for the time set under **Data Retention**, unless something still uses them. The newest picture of each outfit stays. To be sure that an older one stays too, choose **Keep in the photo album**. See [Data Retention](data-retention.md).

If you turn on Dynamic Backgrounds in Settings, Appearance, a character with three or more rolls gets a slowly changing collage of them behind their page. See [Dynamic Backgrounds](dynamic-backgrounds.md).

## Wardrobe Pictures

**Wardrobe Pictures** is another collapsible section, below Avatar Rolls. It shows the pictures Quilltap generated of wardrobe items (the garments themselves) that this character can use:

- the character's own wardrobe,
- the wardrobes of every group the character belongs to, and
- the **Quilltap General** wardrobe that everyone shares.

Project wardrobes are not included, because whether a character may use one depends on which chat they are in. Pictures you uploaded to an item yourself are not shown here. This shelf lists generated pictures only.

Each picture has a label across the bottom. The first line is the garment's name (with *(archived)* if it has been put away). The second line says which wardrobe holds it: **Own wardrobe**, **Group** followed by the group's name, or **Shared** followed by Quilltap General.

This shelf is for looking. You can download a picture or open the enlarged view (generation prompt, **Copy**, **Download**, **Save to my gallery**). To change which picture an item uses, or to delete one, open the item in the wardrobe. See [The Wardrobe](wardrobe.md).

## If something goes wrong

**The album is empty but the character has an avatar.** The avatar may be a generated picture that lives in Avatar Rolls and has not been kept. Open **Avatar Rolls** and click **Keep in the photo album**.

**I deleted a photo and it is still somewhere else.** Deleting removes the photo from this album and from any uses Quilltap listed. If the same image is also in another album or store, that copy remains. Use **Where else this appears…** in the **⋮** menu before deleting to see them.

**I deleted an avatar roll and the character has no portrait in a chat.** The chat's picture is redrawn the next time the character wears that outfit.

**The album says the character has no vault yet.** Change and save anything on the character's page once. Quilltap creates the vault, and the album appears.

**Set as avatar is missing from the menu.** It is offered only on pictures.

**The Photos card does not show a picture I kept in a chat.** Only characters with the right tools can keep images, and the picture must have been saved to this character's album, not to another one. Check the album named in the **Save image to album** dialog.

**Upload fails.** Make sure the file is a valid image that is not empty, and that the character's vault is not frozen in the Scriptorium.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora")`

## Related Pages

- [Your Photo Gallery](photo-gallery.md) — My Photos and the album selector
- [The Photo Album tools](keep-image-tools.md) — how characters keep and list images
- [The Chat Gallery](chat-gallery.md) — every image in one conversation
- [Wardrobe Images](wardrobe-images.md) — how wardrobe portraits are made
- [The Wardrobe](wardrobe.md) — clothing items and outfits
- [Characters](characters.md) — how characters work
