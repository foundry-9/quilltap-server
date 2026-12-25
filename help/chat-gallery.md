---
url: /salon/:id
---

# Chat Gallery

> **[Open this page in Quilltap](/salon)**

The chat gallery shows every picture in one conversation in a single grid: backgrounds, avatars, pictures you uploaded, pictures characters generated, and more. Use it to find a picture without scrolling through the transcript, to save one to a photo album, to download it, or to delete it.

## Opening it

1. Open the chat in the Salon.
2. Open the chat sidebar and expand the **Organize** drawer.
3. Press **Gallery**. The button shows the number of pictures, for example **Gallery (12)**.

The window is titled **Chat Photos**. The button is always there, because the characters' own portraits count as pictures in the chat. The number updates by itself when a new background or avatar finishes, so you do not need to reload.

## What is in it

Every picture in the conversation falls into one of seven kinds:

- **Backgrounds**: every story background made for this chat, not only the one currently showing.
- **Avatars**: portraits repainted during the chat when a character changed outfit or circumstances. All of them appear, and the one currently worn is marked. If the same outfit was already painted for another chat, that picture is reused and still appears here.
- **Portraits**: each character's standing portrait. These belong to the characters, and the gallery only shows them.
- **Generated**: pictures made in this chat, either by a character using `generate_image` or by you through the Generate Image dialog. From the dialog, only the pictures you kept with **Attach Chosen** are filed with the chat.
- **Attached**: pictures you uploaded, files you added from the library, and plates the Librarian fetched from a document store.
- **Kept**: pictures a character brought back out of a photo album.
- **Inline**: pictures placed in a message's text with a Markdown image link, rather than attached to a message.

Chips across the top narrow the grid to one kind, with the count beside each. A kind with nothing in it has no chip. If every picture is the same kind, the chips are hidden. Use the small buttons at the top of the window to make thumbnails smaller or larger.

## Badges

- **current** marks the background now showing and the avatar a character is now wearing.
- **Uncensored** (red) marks a picture that an uncensored image profile painted. Hover it to see how it came to be painted there. See [The Concierge](the-concierge.md).

## The enlarged view

Click a thumbnail to open the picture full size. The toolbar has **Save to a photo album**, **Download**, and **Copy to clipboard**. Where your system can share files, it also has a Share button; see [Sharing a File or Picture](sharing.md). The arrow keys move to the next or previous picture. **Escape** closes the view.

Under the picture is a line saying what kind of picture it is, whose it is when that is known, when it was made, and whether it is the current one. When the picture is attached to a message, a **Jump to message** link takes you to that place in the transcript.

## Saving a picture to an album

Hover over a thumbnail and press the bookmark (**Save to a photo album**), or use the same button in the enlarged view. The dialog is the same one the message toolbar's bookmark opens. It lists the albums you can save to, has a caption field, and refuses to save the same picture to the same album twice. See [Message Actions](chat-message-actions.md).

The gallery's bookmark works on every picture in the conversation, including ones with no message, such as a background or a standing portrait.

## Downloading a picture

Hover over a thumbnail and press the download arrow (**Download image**), or use **Download** in the enlarged view. In the desktop app you get a save dialog. In a browser, the browser's usual download handling applies. Large pictures are streamed straight to disk.

**Copy to clipboard** in the enlarged view copies the image so you can paste it elsewhere.

## Deleting a picture

A bin appears (**Delete image**) only on pictures this chat owns:

- pictures you uploaded to the chat,
- pictures generated in the chat,
- backgrounds that are no longer the current one,
- avatars that are no longer the one being worn.

There is no bin on the current background or the avatar a character is wearing, because removing it would leave the chat showing nothing. There is no bin on standing portraits (they belong to the character), kept pictures (they belong to an album), or plates from a document store (they belong to that store).

The bin also appears in the enlarged view (**Delete image permanently**) under the same rules. Pressing it asks **Permanently delete this photo? This cannot be undone.** If you confirm, the picture is removed from the chat. If any other album, your **My Photos** gallery, or anything else still links to the same file, the file stays there. If this chat was the last link, the file is removed from disk. If the picture was attached to a message in this chat, a short note replaces it in the transcript.

If the picture is also in use outside this chat, for example attached to a message in another chat or set as a character's portrait, Quilltap asks a second time and lists those uses. Click **Cancel** to keep it. If you confirm, it is removed from those uses as well.

## If something goes wrong

**The gallery is missing a picture.**
Only pictures this conversation can reach are listed. A picture in another chat or only in an album does not appear unless a character brought it into this chat.

**A picture says "Image Not Loaded".**
The picture could not be fetched this time, for example because the server was restarting. Nothing has been deleted. Press **Try again**, or close the gallery and open it again.

**A picture says "Image Deleted".**
The server says the picture's file is gone. **Remove** clears what is left of it. If something still uses the picture, such as a character's portrait or a message, Quilltap lists each use and asks before it removes the picture from them.

**There is no bin on a picture.**
See the list above. It is only offered for pictures the chat owns and that are not current.

**I saved a picture and it said it was already there.**
That album already holds the picture. Choose another album, or leave it.

## In-Chat Navigation

To direct the conversation to the gallery, navigate to the chat itself and open the **Organize** drawer in the sidebar:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Message Actions](chat-message-actions.md) — saving a picture from a message
- [Photo Album Tools](keep-image-tools.md) — how characters keep and re-show pictures
- [Story Backgrounds](story-backgrounds.md) — where backgrounds come from
- [The Lantern](lantern.md) — announcements of new pictures in the chat
- [The Concierge](the-concierge.md) — the Uncensored badge
- [Photo Gallery](photo-gallery.md) — your own photos across Quilltap
