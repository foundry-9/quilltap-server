---
url: /files
---

# Uploading Files

> **[Open this page in Quilltap](/files)**

There are several doors by which a file may enter Quilltap, and it is as well to know which door leads to which room. This page gives the tour.

## Onto the General Shelves

The [Files](files.md) page holds everything that belongs to no project.

1. Open **Library** and choose **Files**.
2. Step into the folder that is to receive the file (or stay at the top).
3. Press **Upload here** and choose one file or several.

Each file is shelved in the folder you were looking at. Should a file of that name already be there, the newcomer takes its place — the shelves hold one file to a name — so do mind what you call things.

The same **Upload here** button stands on every document store in the [Scriptorium](mount-points.md), and does the same thing there.

## Into a Project

Open the project from **Library → Projects** and use the Files card on its page. A project's files are kept in the project's own document store, where the characters of that project can reach them.

## Into a Chat

Attach a file to a message from the Salon's composer: **Attach file** (the paperclip) takes a file from your computer, and pasting or dropping a picture works as well.

An attachment is shelved as it is sent: in the chat's project store when the chat belongs to a project, and on the general shelves, under `chat/`, when it does not. It is therefore a file like any other afterwards, and may be found, moved or deleted from the browser.

To attach something that is *already* on a shelf, press **Attach file from library** beside the composer and choose where to look: **General**, your photo gallery, a project, or any document store. The Librarian announces the file in the chat with the document attached.

**A word on pictures.** An image attached to a chat is quietly shown to a
describing model shortly after it lands (see [Chat Settings — The Staff Behind the Scenes](chat-settings-ai-services.md#image-description-settings)),
and the description is filed in three places: on the file's own record, on
every shelf in the [Scriptorium](scriptorium.md) where those same bytes appear,
and in the search index — so *"the photograph of the kettle on the windowsill"*
finds the picture later even though a picture holds no words. Until 4.9.0 only
the first of the three was reached for any bitmap the house converted to WebP
on its way in, which was rather a lot of them; converted uploads made before
that release are repaired on first start.

**A word on company.** When several characters share a room, an attachment is
put before *each* of them in turn, and not merely before whoever happens to
speak first. Until 4.9.0 the file was unrolled for the opening reply and then,
with the quiet finality of a butler clearing a plate, taken away again — so the
second character to speak, and every character on every later turn, was left
holding your typed words and an empty gesture toward a document nobody would
show them. The attachment clip in the transcript said otherwise, which is the
sort of thing that makes a perfectly honest companion look forgetful, and a
less scrupulous one look inventive. The file is now re-read from the shelf for
each character who has not yet been shown it — once apiece, not once a turn,
since even the most engrossing transcript wears out its welcome on the fourth
reading — and this holds for pictures exactly as it does for prose.

**A word on manuscripts.** A file you attach is shelved in the chat's project
store (or, in a chat with no project, in Quilltap Uploads), and the company may
go and fetch it again with the document tools — `doc_read_file`, `doc_grep`,
and the house search alike. Markdown, plain text, JSON, PDF and Word documents
all have their words lifted out the moment they arrive, so a character told
*"it's `CHANGELOG.md`, in the project"* finds precisely that. Until 4.11.0 the
house filed every upload as an unread parcel: the clip in the transcript was
honest, the shelf was honest, and yet a character sent to look found the door
locked and the catalogue silent on the matter. Uploads shelved before that
release are read and indexed once, on the first start after it.

## Onto a Character

Portraits and other character pictures are uploaded from the character's own page in [Aurora](characters.md), and are kept in the character's vault.

## What Happens on the Way In

- **Pictures are converted.** A bitmap (PNG, JPEG, GIF and their relations) is converted to WebP as it is shelved, so a file sent in as `portrait.png` is to be found as `portrait.webp`. It is the same picture, in a smaller trunk.
- **Words are lifted out.** Markdown, plain text, JSON, PDF and Word documents have their text extracted on arrival, so that search — and the company's document tools — can read them.
- **Pictures are described.** An image is shown to a describing model, and the description is filed with it and indexed, so that a picture may be found by what it shows.
- **Everything is indexed.** New arrivals are queued for embedding, which is what lets [search](search.md) find a document by its meaning and not merely by its name.

Any kind of file may be shelved. One that Quilltap cannot read is simply kept, and offered for download when asked for.

## What Opens in the Browser, and What Downloads

Stored files open in the browser only when they are images (PNG, JPEG, GIF, WebP, AVIF), PDFs or plain text. Every other stored file — HTML, SVG, XML, scripts and their kin — is downloaded rather than opened, which is a precaution and not a slight.

## Troubleshooting

### The upload was refused

The browser's toast gives the store's reason alongside the file's name. A store that is disabled, or partway through a conversion, accepts nothing until it is itself again.

### The file is not where I left it

It is in the folder you were looking at when you pressed **Upload here**. **Search this store…** looks through every folder at once. And if it was a picture, look for it under a `.webp` name.

### A character cannot see the file

A file on the general shelves is put before the company by attaching it to the chat. A file the characters of a project should reach on their own belongs in that project's store; move it there from its ⋮ menu. See [Using Files with AI](files-with-ai.md).

### A very large file is slow

Large files take time to extract and to index after they land. The file is on the shelf and usable while that goes on; only search lags behind.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/files")`

## Related Topics

- [Files](files.md) — the general shelves
- [Organizing Files](file-organization.md) — folders, moves and copies
- [Searching and Previewing Files](file-search-preview.md) — finding a file and looking at it
- [Using Files with AI](files-with-ai.md) — what the company can do with files
- [The Scriptorium](mount-points.md) — every document store
