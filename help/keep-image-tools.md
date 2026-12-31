---
url: /salon/:id
---

# Photo Album Tools

> **[Open this page in Quilltap](/salon)**

Four tools let a character work with pictures in a chat: `describe_image` reads what a picture shows, `keep_image` files a picture in the character's photo album, `list_images` searches the album, and `show_image` shows a kept picture to everyone in the chat. (`show_image` was called `attach_image` before version 4.16; it does the same thing.) (A tool is an action a model can ask Quilltap to run for it. You do not call these yourself.)

By default, a picture a character generates is temporary. Quilltap tidies up superseded generated pictures in chats that have been idle for a while (30 days by default; see [Data Retention](data-retention.md)). A character who wants to keep a picture, find it later, or bring it up again in conversation uses the album.

## Which tool does what

Only one of the four lets a character know what a picture contains:

| Tool | What it does | Shows the character the picture? |
|---|---|---|
| `describe_image` | Returns a written description of any picture | Yes, this is the only one |
| `keep_image` | Files a picture in the character's album | No |
| `list_images` | Searches or lists the album | No, it lists captions and prompts |
| `show_image` | Shows a kept picture to everyone in the chat | No |

A character who wants to know what a picture shows should use `describe_image` and nothing else.

## How the album works

A character's album is the `photos/` folder in the character's own vault (the document store that also holds their wardrobe and other files). When a character keeps a picture, Quilltap links the existing image file into that folder without copying it, and writes a small Markdown note beside it. The note holds the prompt that made the picture, a snapshot of the scene at that moment, the caption, and any tags.

That note is what makes the picture searchable. A model that cannot see images can still reason about a kept picture by reading the note.

Because the album holds a link to the file, the file stays as long as any link to it exists. Chat cleanup does not remove a picture that is in an album.

## describe_image

Parameters:

- `uuid`, the ID of the picture. The picture does not need to be in the character's album.
- `look`, optional. Set to `true` to have the picture actually looked at instead of being told the prompt that made it. See "Looking at a generated picture" below.

Any of these IDs works for `uuid`:

- the ID in a Librarian announcement of an uploaded picture,
- the ID returned by `generate_image`,
- the ID in a Lantern or Aurora announcement (see [The Lantern](lantern.md)),
- an album ID from `list_images`.

The answer comes from the first of these that exists:

1. **The prompt that made the picture.** For pictures Quilltap generated (backgrounds, avatars, `generate_image` pictures) the prompt is the most accurate description, and it costs nothing. If the file also has a stored description, that is added and marked "On file".
2. **A description saved at upload.** Pictures you upload to a chat are described when they arrive by the image description profile. A stored description is free to reuse.
3. **A fresh look.** If neither exists, Quilltap sends the picture to the image description profile and saves the result, so the next request is free.

Step 3 needs an image description profile (a vision-capable model that can read pictures). Set one under **Settings**, **Images** group, **Image Description** card. Without one, the tool reports that it could not describe the picture.

A character whose own model can see images, and who was handed the picture with a message, does not strictly need this tool. It is still useful when the character wants the details written out.

### Looking at a generated picture

The prompt says what was asked for, not what the image model drew. Image models drift from their prompts: a different ring, an extra figure, a different garment, misspelled lettering. When the question is what a generated picture really shows ("Is she wearing the right ring?", "Does the card have writing on it?"), the character can call `describe_image` with `look: true`.

With `look: true`:

- If the picture already has a stored description, that is used and no vision call is made. This covers a description from an earlier look, one saved at upload, and a caption you wrote yourself. The only exception is an old placeholder label such as "Story background for: …" or "… — wardrobe portrait"; a label is not a description, so it is looked past.
- Otherwise Quilltap sends the picture to the image description profile. This costs one vision call.
- The answer gives what was seen and, separately, the prompt that made the picture, marked "Requested". The two are never merged, so the character can compare them.
- When the picture had no stored description, the result is saved as its description, so looking again is free. An existing description, including a placeholder label, is never overwritten; a picture with a label is looked at again each time.

Without `look`, the tool works as described above and costs nothing for a generated picture. Models are told about `look` in the tool's own description and decide for themselves when to use it.

## keep_image

Files a picture in the calling character's album.

- `uuid` is the ID of the picture. It is returned when a character generates one, and it appears in announcements.
- `caption` is optional: a short phrase to remember the picture by, such as "the night we built the sunroom".
- `tags` is optional: free-form labels such as `["covenant", "sunroom"]`. These are only for finding the picture later. They are not Quilltap's global tags.

The result is the path where the picture now lives. If the character has already kept the picture, the tool refuses and gives the existing path. To change the caption or tags, delete the existing copy first with `doc_delete_file`, then keep the picture again. Use the picture's original ID, because the album ID of a deleted copy may no longer work. If the album held the only copy, deleting it can delete the picture itself.

## list_images

Lists pictures in the character's album.

- `query` is a phrase. Quilltap ranks album pictures by how well they match the prompt, scene, caption, and tags. Searching by phrase needs an embedding profile (the setting that lets Quilltap search by meaning). If the search fails, the tool falls back to a plain listing.
- `tags` limits results to pictures with any of those tags.
- `saved_by` limits results to pictures saved by one character, by name or ID.
- `limit` and `offset` page through results. The default is 20 per page, and the most you can ask for is 100.

A character normally sees only their own album. If **Shared Vaults** is on for the chat and this character has **System transparency** turned on, the other characters' albums are listed too. This is the same rule the document tools follow: it is the reading character's setting that counts, not the other characters'. See [Shared Character Vaults](shared-character-vaults.md).

## show_image

Shows a picture the character has already kept, attached to their next reply. Pass the album ID from `list_images` or `keep_image`, or the original picture ID.

This does not let the character see the picture, and it does not save one. It shows it to the room. A character can show only pictures in their own album. To show a picture that is not there yet, including another character's kept picture, they must first keep their own copy with `keep_image`.

A chat or project that had `attach_image` switched off keeps `show_image` switched off.

## Where the IDs come from

Whenever a picture is announced in the chat (a new background, a new avatar, a `generate_image` result, or an upload), the announcement names the picture's ID. The character can read it and pass it to `describe_image` or `keep_image`. Announcements for backgrounds and avatars only appear if announcements are turned on; see [The Lantern](lantern.md).

## Turning the tools on or off

The four tools form their own group, **Photo Albums**, in the chat's tool settings. Open the chat sidebar, open the **Chat** drawer, and press **Tools…** to switch the group, or any one tool in it, on or off for that chat. See [Configuring Chat Tools](tools-settings.md).

The `doc_` tools that read and delete files in the vault (such as `doc_delete_file`) are a separate group, **Document Editing**.

## Keeping pictures yourself

You can also file pictures by hand. Use the bookmark on a message's picture, or on a picture in the chat gallery, to save it to an album. See [Message Actions](chat-message-actions.md) and [Chat Gallery](chat-gallery.md).

## If something goes wrong

**The tool says no character context.**
The album tools act on behalf of a character, so they need a character to be speaking. They do nothing without one.

**The tool says no vault is linked to the character.**
The character needs a document vault. New characters get one automatically. For an older character, open the character and save any change once.

**describe_image could not describe the picture.**
No stored description or prompt exists (or `look: true` was asked for) and the image description profile could not read it. Check the **Image Description** card in the **Images** group of Settings.

**keep_image says the picture is already kept.**
Delete the old copy with `doc_delete_file` and keep it again with the new caption.

**keep_image says that the place where the picture is kept cannot be changed right now.**
The picture was not kept, because the character's vault is frozen or being converted. The character is not told which. Open the Scriptorium and untick **Frozen** for the vault, or wait until the conversion has finished, and have the character keep the picture again.

**show_image says there is no kept picture for that ID.**
The picture is not in this character's album. Call `keep_image` first. If the character only wants to know what it shows, use `describe_image`.

**list_images does not find a picture I know is there.**
Search by words that appear in the caption, the tags, or the original prompt. Try with no `query` to list everything.

## In-Chat Navigation

To navigate to the settings where tools can be configured:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [The Lantern](lantern.md) — announcements that give characters a picture's ID
- [Chat Gallery](chat-gallery.md) — every picture in a conversation, and saving them to albums
- [Message Actions](chat-message-actions.md) — saving a picture from a message
- [Character Gallery](character-gallery.md) — a character's own pictures
- [Shared Character Vaults](shared-character-vaults.md) — when characters can see each other's albums
- [Configuring Chat Tools](tools-settings.md) — turning tool groups on and off
