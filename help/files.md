---
url: /files
---

# Files

> **[Open this page in Quilltap](/files)**

The **Files** page holds every file that does not belong to a project: chat attachments from chats with no project, pasted pictures, reports, and anything a restore or import brought in. You use it to find, organize, download or delete those files, and to hand one to a project. It is also where Quilltap lists stray files it finds in its data folder.

To open it, open **Library** and choose **Files**.

## What the Files Page Is

The page shows one document store called **Quilltap Uploads**. A document store (a "store" for short) is a place where Quilltap keeps files and folders so that you and your characters can find them. The Files page is a front door to that store. The same store also appears in the Scriptorium (the screen that lists all your document stores), so everything you can do there you can do here. See [The Scriptorium](mount-points.md) for stores in general.

Files that belong to a project are not here. They are kept in that project's own store and browsed from the project's page. See [Projects](projects.md).

## Folders Quilltap Creates

Quilltap files things into this store by itself, each in a folder named for where it came from.

| Folder | What goes in it |
|---|---|
| `chat/` | Attachments sent in chats that belong to no project |
| `images/` | Pictures pasted or dropped outside a project |
| `uploads/` | Files from importers and other uploads outside a project |
| `photos/` | The general photo gallery (see [My Photos](photo-gallery.md)) |
| `diagnostics/` | System capabilities reports (see [The Almanack](the-almanack.md)) |
| `restored/` and `imported/` | Project-less files that came back with a backup restore or a file import |
| `recovered/` | Stray files you chose to keep (see "Stray Files" below), and older files Quilltap moved in when it updated to 4.17 (see below) |

Quilltap keeps using these names. If you rename or delete one, Quilltap makes it again the next time something needs it. You can add your own folders beside them and move files around freely.

## Browsing the Page

The page uses the same file browser as every other document store.

- The **breadcrumb** across the top shows where you are. Click a folder to go in, or a crumb to go back out.
- **Search this store…** lists every file whose path matches what you type, from all folders at once. It matches names and paths, not what is written inside files. See [Searching and Previewing Files](file-search-preview.md).
- **List** shows one row per file. **Pictures** shows large tiles, with each image showing itself.
- Click a file's name to open it in a read-only viewer.
- **New folder** creates a folder where you are standing.
- **Upload here** adds files to the folder you are looking at. See [Uploading Files](file-uploads.md).
- **Select** puts a checkbox on every file so you can move, copy or delete several at once. See [Organizing Files](file-organization.md).

## The Menu on Each File and Folder

Every file and folder has a **⋮** menu.

On a file it can offer **Open**, **Rename**, **Move to…**, **Copy to…**, **Hard link to…**, **Edit description…**, **Download** and **Delete**. Where your system can share files, **Share…** appears after **Download**; see [Sharing a File or Picture](sharing.md). Files that are hard-linked also offer **Where else this appears…** and **Unlink from its twins**. **Edit description…** appears only for images (`.svg` drawings included), PDFs, Word documents and other binary files. A custom tool definition (a `.tool.json` file in the store's `tools/` folder) also offers **Open in Pascal's Workbench**.

On a folder it offers **Rename**, **Move to…**, **Copy to…** and **Delete**.

Deleting is permanent. There is no trash. Deleting a folder deletes every file inside it, and the confirmation message says so before anything happens.

When you delete a file that is still in use, for example a picture that is a character's portrait or an attachment on a chat message, Quilltap asks a second time and lists each use. An attachment counts however it got there: uploaded with a message, or picked with **Attach file from library**. Click **Cancel** to keep the file. If Quilltap cannot check what uses the file, it shows an error and deletes nothing. If you confirm, the file is removed from each of those uses as well, and a message that carried it gets a note saying its attachment was deleted. If the file cannot be deleted, for example because the disk does not allow it, Quilltap shows an error and everything that uses the file keeps it. A file hard-linked into another place stays there. The same question comes up when you open a picture in a chat at full size and press **Delete image**, if the picture was attached from the library and not uploaded to that chat: deleting it there deletes the original from its store or album, and the question says so. Deleting a folder works the same way: if any file inside it is in use, Quilltap lists the uses and asks a second time before it deletes anything.

## Moving a File to a Project

To give a project a file from Quilltap Uploads:

1. Open the file's **⋮** menu.
2. Choose **Move to…**, or **Copy to…** if you want to keep a copy here too.
3. In the dialog, choose the project's store, then a folder inside it.
4. Confirm.

Characters in a project's chats can reach files in that project's store without being handed them. They do not automatically reach files in Quilltap Uploads. See [Using Files with AI](files-with-ai.md).

## Showing a File From Quilltap Uploads to Characters in a Chat

1. In the Salon (the chat screen), click **Attach file from library** in the composer's button column (the tooltip says the same).
2. Choose **Quilltap Uploads** (its subtitle reads "Files not assigned to any project").
3. Pick the file.

The Librarian (the part of Quilltap that reports document activity) posts a note in the chat and attaches the file, so the characters present can read it.

## Stray Files

Quilltap no longer stores anything loose in the `files/` folder inside your [data directory](data-directory.md). That folder holds only thumbnails, the bundles of archived characters, and some leftovers from older versions. Any other file in it is a stray: a file that belongs to no store, such as one you dropped in by hand. A chat terminal used to start in this folder, so a file you made in a terminal before Quilltap 4.19 may be listed as a stray. Move it somewhere else before you choose **Discard them** if you want to keep it. A terminal now starts in the `terminals/` folder instead, which is not checked for strays.

Quilltap looks for strays when you open the Files page. It reads the folder itself each time, so a file you add or remove there shows up the next time the page loads. Thumbnails, archived-character bundles, the old folder of a project that has no document store of its own, and the folder of any document store you keep on disk inside `files/` are never counted.

When strays exist, a notice at the top of the Files page says how many there are and how big they are. It offers two choices:

- **File them** copies each stray that exists nowhere else into this store under `recovered/`, then removes the loose original.
- **Discard them** deletes the strays after a confirmation whose button reads **Discard files**. The confirmation tells you how many exist nowhere else and will be gone for good.

Either way, a stray that is an exact copy of a file a store already holds is removed. Two identical strays count as one file and its copy. A picture is only a copy when the store holds the very same file. Quilltap saves pictures as WebP, so an original PNG or JPEG is not a match for the WebP copy in a store, and it counts as a stray that exists nowhere else.

If a program saves a stray again while Quilltap is filing or discarding the strays, Quilltap leaves the newer file where it is and says that a stray file was not settled. It lists the file again the next time you open the page. If you chose **File them**, the earlier version may already be under `recovered/`.

The notice does not appear until Quilltap has finished moving older files into stores when it starts (see the next section). After **Delete All Data**, it does not appear again until you restart Quilltap. Until then, some loose files may still be the only copy of a picture something uses, so Quilltap does not offer to file or discard anything yet.

### Older files moved in by the 4.17 update

Before Quilltap 4.17, some uploads and generated pictures were kept as loose files in the `files/` folder instead of in a store. The first time Quilltap 4.17 starts, it copies each of those files into a store: the file's project store if it belonged to a project and that store can take uploads, and otherwise this store under `recovered/`. If the store already holds the same file, Quilltap uses that one instead of making a copy. Portraits, chat attachments, story backgrounds and item pictures that used one of those files now use the copy, so they keep showing the same picture. Loose files that you dropped into the folder yourself, and that nothing uses, are left for you to file or discard as strays.

Quilltap 4.4 moved some older files into safety-net folders inside `files/_general` (`_uploads_archive`, `story-backgrounds_archive` and `_generated_archive`) without copying them into a store. When Quilltap still has a record of such a file, it now copies the file from the safety-net folder into a store in the same way, so a portrait or attachment that had gone missing shows again. If one of these files cannot be copied, Quilltap shows a warning when it starts and tries again the next time. Once every such file has been copied, Quilltap does not look again, so a file you delete from the store after it was copied stays deleted.

The loose original stays in the `files/` folder, and the Files page lists it as a stray (see "Stray Files" above). For most files the store's copy is identical, so Quilltap counts the original as a copy and removes it whichever choice you make. A picture is different: the store saved it as WebP, so its original is not a match for the store's copy, and it counts as a stray that exists nowhere else. **File them** would keep a second copy of that picture under `recovered/`, so **Discard them** is usually the better choice. If you want to keep an original image file, copy it out of the folder before you discard the strays.

If you delete one of these copies while something still uses it, Quilltap lists those uses and asks again before it deletes, as with any other file.

## Common Questions

### Where did my uploaded file go?

It is in the folder you were looking at when you clicked **Upload here**. Use **Search this store…** to look in every folder at once. If the file was a picture, search for a `.webp` name.

### Why did my PNG become a WebP?

Quilltap converts bitmap images (PNG, JPEG, GIF, HEIC, TIFF and AVIF) to WebP when it stores them. This saves space. The conversion is lossy (quality 85), so the stored picture is not byte-for-byte the original, though it looks the same at normal sizes. The file name ends in `.webp`. SVG and BMP files are kept as they are, and most WebP files are left alone. A large lossless WebP (512 KB or more) is re-compressed. An animated GIF becomes an animated WebP.

### The page says Quilltap Uploads has not been built

Quilltap looks for the store each time it starts, and creates it if it is missing. Restart Quilltap. If the message stays, check the logs.

### A file will not open in the viewer

The viewer handles images, PDFs, Markdown, plain text and Word documents (`.docx`). For anything else, the viewer shows the file's details and a **Download** button. The file is fine.

### I deleted something by mistake

It cannot be recovered from inside Quilltap. If you keep backups, restore from one. See [Backup and Restore](system-backup-restore.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/files")`

## Related Pages

- [The Scriptorium](mount-points.md) — every document store, including this one
- [Organizing Files](file-organization.md) — folders, moves, copies and links
- [Uploading Files](file-uploads.md) — every way a file gets in
- [Searching and Previewing Files](file-search-preview.md) — finding a file and viewing it
- [Using Files with AI](files-with-ai.md) — what characters can do with files
- [Projects](projects.md) — files that belong to a project
- [Data Directory](data-directory.md) — where Quilltap keeps everything
