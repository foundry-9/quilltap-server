---
url: /aurora
---

# A Character's Photo Album

> **[Open this page in Quilltap](/aurora)**

Every character has a photo album: a collection of pictures that belong to them. It holds portraits you have uploaded, images the character kept during a chat, and portraits you promoted from the ones Quilltap generated for them. You can use it to choose a character's avatar (the picture that represents them throughout Quilltap), to keep images you like, and to clear out ones you do not.

Below the album are two read-only shelves: **Avatar Rolls**, which holds the portraits Quilltap generated automatically, and **Wardrobe Pictures**, which holds pictures of the character's clothes.

## Where to find it

1. Open the **Characters** page and click a character.
2. Open the **Appearance** section.
3. Find the **Photos** card. The line at the top of the card says how many photos the album holds.

The same album also appears on the **My Photos** page, where you can choose a character's album from the album list. See [Your Photo Gallery](photo-gallery.md).

## Where the pictures are stored

The album is the `photos/` folder in the character's vault (the document store that belongs to them, which also holds their wardrobe and memories). You can see it in the Scriptorium (Quilltap's document store browser). One image can sit in several places at once, such as your own gallery, a chat and two characters' albums, and Quilltap still keeps only one copy of the file. A picture a character keeps during a chat also gets a small Markdown note beside it with the generation prompt, a snapshot of the scene, tags and any caption.

## What you can do in the album

Hover over a thumbnail to see its buttons. Click the thumbnail itself to open an enlarged view.

- **Upload**: click **Upload** at the top of the card and choose an image file from your computer. It is added to the album.
- **Set as avatar**: click the silhouette button on a thumbnail. That picture becomes the character's avatar everywhere: in the Salon (Quilltap's chat screen), the chat list, announcements and the rest of Quilltap. The current avatar carries an **Avatar** badge.
- **Clear Avatar**: click **Clear Avatar** at the top of the card (it appears only when an avatar is set) to remove the avatar without choosing another.
- **Download**: click the download arrow on a thumbnail, or the **Download** button in the enlarged view. In the desktop app you get a normal save dialog; in a browser the file goes where your browser normally saves downloads. The enlarged view also has a **Copy** button that puts the picture on your clipboard.
- **Delete**: click the trash button on a thumbnail, then click **Delete photo** in the confirmation. The photo is removed from this album. If nothing else in Quilltap uses that image (another album, a chat attachment, your own gallery), the image file is deleted as well. If something else still uses it, the file stays and only this album's copy goes.
- **Zoom**: use the magnifier buttons (**Smaller thumbnails** and **Larger thumbnails**) to change the thumbnail size. The current size in pixels is shown between them.
- **Uncensored badge**: a red **Uncensored** badge on a picture means an uncensored image provider drew it (see [The Concierge](the-concierge.md)). Hover over the badge to see how it came to be drawn that way.

An empty album says "No photos in (name)'s album yet".

## How pictures get into the album

1. **You upload them**, with the **Upload** button on the card.
2. **The character keeps them during a chat.** A character whose tools include `keep_image` can file an image they generated or were shown into their own album. See [The Photo Album tools](keep-image-tools.md).
3. **You save them from a chat.** In the Salon, click the bookmark button on an image and choose the character's album in the **Save image to album** dialog.
4. **You promote an avatar roll.** See the next section.
5. **You click Preview in the Wardrobe's outfit builder** (outside a chat). The portrait goes into the album and also appears in Avatar Rolls. See [The Wardrobe](wardrobe.md).

Existing portraits are included as well. A portrait you set when you created the character, or one that came with an imported SillyTavern card, appears in the album.

## Avatar Rolls

**Avatar Rolls** is a collapsible section below the album. Click its heading to open it. The number beside the heading is how many pictures it holds. If Quilltap has not drawn anything for this character yet, the section does not appear.

These are portraits Quilltap generated on its own, not pictures anyone chose to keep. Quilltap draws one portrait for each combination of outfit, image provider and model. When a character changes clothes during a chat, Quilltap draws them once in that outfit and saves the picture. The next time they wear it, Quilltap reuses the saved picture instead of paying for a new one. See [Wardrobe Images](wardrobe-images.md) for how portraits are made.

Each roll has these buttons:

- **Set as avatar**: makes this picture the character's avatar. It is also copied into the album if it is not there already.
- **Keep in the photo album**: the bookmark button. It adds the picture to the album. If it is already there, the bookmark is filled in and the button does nothing.
- **Download**: saves the picture.
- **Delete**: the trash button, then **Delete image** in the confirmation. The tooltip and the confirmation say how many conversations are showing this picture. Any chat that was showing it stops pointing at it. If you had kept a copy in the album, that copy stays. The next time the character wears that outfit, Quilltap draws a new portrait.
- **Enlarged view**: click the picture to see its generation prompt (the text sent to the image model), **Copy**, **Download** and **Save to my gallery**, which files it in your own **My Photos** collection instead of the character's album. Where your system can share files, the enlarged view also has a Share button; see [Sharing a File or Picture](sharing.md).

Rolls do not appear in the album unless you keep them. If an avatar roll delete is refused, the picture stays in the grid and an error is shown, so you are never told something was removed when it was not.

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

**I deleted a photo and it is still somewhere else.** Deleting only removes this album's copy. If the same image is in another album, a chat or your gallery, those copies remain. Delete them there too if you want the image gone.

**I deleted an avatar roll and the character has no portrait in a chat.** The chat's picture is redrawn the next time the character wears that outfit.

**The Photos card does not show a picture I kept in a chat.** Only characters with the right tools can keep images, and the picture must have been saved to this character's album, not to another one. Check the album named in the **Save image to album** dialog.

**Upload fails.** Make sure the file is a valid image that is not empty.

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
