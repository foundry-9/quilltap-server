---
url: /files
---

# Uploading Files

> **[Open this page in Quilltap](/files)**

You can add files to Quilltap in several places. Which one you use decides where the file ends up and who can use it. This page lists each way in, what Quilltap does with a file on arrival, and what to check if an upload does not work.

## Upload to Quilltap Uploads

The [Files](files.md) page holds everything that belongs to no project.

1. Open **Library** and choose **Files**.
2. Open the folder that should receive the file, or stay at the top.
3. Click **Upload here** and choose one or more files.

Each file is saved in the folder you were looking at, under the folder's exact name; a name with dots in it, such as `Hmm..` or `v1..v2`, is kept as typed. If a file with the same name is already there, the new file replaces it. Everything that used the old file, such as a message in a chat or a character's portrait, then shows the new one. The file keeps its tags, but not its description: that described the old file. If the new file cannot be saved, the old one stays as it was. A folder holds only one file per name, so rename the new file first if you want to keep both.

If the store already holds a file with exactly the same contents, anywhere in the store and under any name, Quilltap does not upload it again. A message names the path where it already is. A picture is usually converted to WebP when it is stored, so uploading the same original picture twice can still save two copies; this check only catches a file whose bytes match what is stored.

The same **Upload here** button is at the bottom of every document store in the [Scriptorium](mount-points.md), and works the same way.

## Upload to a Project

1. Open **Library** and choose **Projects**, then open the project.
2. Open the **Files** card, go into the folder you want, and click **Upload here**.

A project's files are saved in the project's own document store, where characters in that project's chats can reach them. See [Project Files](project-files.md).

## Attach a File in a Chat

In the Salon (the chat screen), the composer has a column of buttons. Two of them add files:

- **Attach file** (the paperclip) uploads a file from your computer. You can also paste or drop a picture into the composer.
- **Attach file from library** picks a file Quilltap already holds. Choose where to look: **Quilltap Uploads**, your photo gallery, a project, a group, or any document store, then click the file. The photo gallery is your persona's photo album when you play a character in the chat (it is titled with that character's name), and **My Photos** otherwise. It is the same picture browser as the My Photos page, with search and **Load more**. Quilltap posts a note in the chat and attaches the file.

A file you attach is also stored as a normal file:

- In a chat that belongs to a project, it is saved in that project's store.
- In a chat with no project, it is saved in Quilltap Uploads, in the `chat/` folder.

You can find, move or delete it afterward from the file browser.

The limit for one attached file is 10 MB. There is no restriction on file type. Whether the model can use the file depends on its type. See [Using Files with AI](files-with-ai.md).

### If the File Already Exists in a Project

When you attach a file to a project chat and the project already holds one with the same name or the same contents, a **File Already Exists** dialog appears. Choose one:

- **Replace** puts the new file in the place of the old one. Every chat that uses the old file then shows the new one, including messages you sent earlier. The old file's description is removed, and a new picture is described again. If the new file cannot be saved, the old one stays as it was.
- **Keep Both** uploads the new file under a changed name, such as `file (1).pdf`.
- **Skip Upload** cancels and keeps the old file.

A few files cannot be replaced this way, and a message then says so: a file in a folder on disk or a [hard link](file-organization.md) when the new file is of another type, and any file whose document store is frozen or being converted. For another type, choose **Keep Both** instead. If the old file is a hard link in a folder on disk, all its addresses show the new file, and their descriptions are removed too. That includes a hard link outside Quilltap, such as one in a backup that is made of hard links: the backup then holds the new file as well. If one of the addresses is in a document store that is frozen or being converted, the file is not replaced, and the message names that store.

If the upload that follows gets stuck, click **Cancel** to give it up and close the dialog.

### Several Characters in One Chat

When a chat has several characters, Quilltap shows the attachment to each character in turn, once per character.

## Upload for a Character

Portraits and other character pictures are uploaded from the character's own page in Aurora: with **Upload here** in the **Photo Album** on the **Photos** card, or with **Upload…** in the avatar's menu, which then opens the avatar picker. They are saved in the album, the `photos/` folder of the character's vault (its private document store). See [A Character's Photo Album](character-gallery.md).

## What Quilltap Does with a File on Arrival

- **Pictures are converted.** PNG, JPEG, GIF, HEIC, TIFF and AVIF images are converted to WebP (quality 85) when saved, so `portrait.png` becomes `portrait.webp`. The conversion is lossy: the stored copy is not byte-for-byte the original. WebP files that are already compressed with loss are left alone. Large lossless WebP files (512 KB or more) are re-compressed. SVG and BMP files are kept as they are. A photograph from a phone or camera is stored the right way up, and an animated GIF stays animated. (Photographs stored sideways by versions before 5.0 are not corrected. Upload them again.)
- **Text is extracted.** Markdown, plain text, JSON, PDF and Word documents have their text extracted when saved. This lets search and the character document tools read them.
- **Pictures get descriptions.** An image attached to a chat is described in the background shortly after it uploads, by the model you chose under **Image Description** (open **Settings** and go to the **Images** group), or by any connection profile that can read images if you chose none. This happens whichever model the chat uses, and it is one call to a paid model. The description is saved on the file, on every copy of the file in the Scriptorium that has no description yet, and in the search index, so you can find the picture later by what it shows. If the chat's own model cannot see images, the same description is what that model receives in place of the picture. A description you typed is never replaced. You can read and edit the description with **Edit description…**. See [Searching and Previewing Files](file-search-preview.md). An `.svg` file of up to 1 MB that is ordinary text is different: every model receives its code as text, and its description is saved on the file but not added to the search index. See the SVG Files section of [Diagrams](diagrams.md).
- **Files are indexed.** New files are queued for embedding (a numeric fingerprint of the text's meaning). That is how [search](search.md) can find a document by meaning and not only by name. This runs in the background and can take a while for big files.

Quilltap stores any kind of file. If it cannot read a file, it keeps it and offers it for download.

## Which Files Open in the Browser

When you open a stored file directly, the browser displays only images (PNG, JPEG, GIF, WebP, AVIF), PDFs and plain text. Every other type, such as HTML, SVG, XML and scripts, downloads instead. This is a safety measure.

## If Something Goes Wrong

### The upload was refused

The error message names the file and gives the reason. A store that is frozen accepts no uploads until you unfreeze it in the Scriptorium, and a store in the middle of a conversion accepts none until it finishes.

### The attachment is too large

Chat attachments are limited to 10 MB. Split the file, or upload it to a document store with **Upload here** and let characters read it with the document tools.

### I cannot find the file I uploaded

It is in the folder you were looking at when you clicked **Upload here**. **Search this store…** looks in all folders. If the file was a picture, look for a `.webp` name.

### A character cannot see the file

A file in Quilltap Uploads is shown to characters only by attaching it to the chat. A file that characters in a project should reach on their own belongs in that project's store. Move it there from its **⋮** menu. See [Using Files with AI](files-with-ai.md).

### A very large file is slow to become searchable

Text extraction and indexing take time after the upload finishes. The file is already saved and usable. Only search lags behind.

### The picture description is missing or wrong

A missing description usually means no vision-capable model was available, or the describing model refused or timed out. Open **Settings**, go to the **Images** group and check the **Image Description** card, which must name a connection profile that accepts images (see [Chat Settings: AI Services](chat-settings-ai-services.md)). A picture uploaded straight to the Files page or another store is not described automatically. It gets a description when you attach it to a chat, or when you write one yourself with **Edit description…**. A picture Quilltap generated keeps an empty description when you attach it from a store, because the prompt that made it is used instead.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/files")`

## Related Pages

- [Files](files.md) — Quilltap Uploads
- [Organizing Files](file-organization.md) — folders, moves and copies
- [Searching and Previewing Files](file-search-preview.md) — finding a file and viewing it
- [Using Files with AI](files-with-ai.md) — what characters can do with files
- [The Scriptorium](mount-points.md) — every document store
- [Project Files](project-files.md) — files that belong to a project
