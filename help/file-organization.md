---
url: /files
---

# Organizing Files

> **[Open this page in Quilltap](/files)**

This page shows how to keep the [Files](files.md) page tidy: making folders, moving and copying files, renaming, linking and deleting. Everything here works the same in any document store in the [Scriptorium](mount-points.md), because the Files page is one of those stores and uses the same file browser.

Some buttons only appear when the store allows the action. A store that is frozen, or in the middle of a conversion (a document store being switched between storage kinds), lets you open and download files but not rename, move, copy, link or delete them.

## Folders Quilltap Creates

Quilltap Uploads comes with folders Quilltap fills itself: `chat/`, `images/`, `uploads/`, `photos/`, `diagnostics/`, `restored/`, `imported/` and `recovered/`. The [Files](files.md) page says what goes in each. If you rename or delete one, Quilltap makes it again when something next needs it. Add your own folders next to them as you like.

## Make a Folder

1. Open the folder that should contain the new one, or stay at the top.
2. Click **New folder**. (The button is hidden while the search box has text in it.)
3. Type a name and press Enter.

An empty folder stays where you put it. You can move and rename it like any other. Folder names ignore capitals, so `Notes` and `notes` are the same folder. There are two exceptions. Accented letters are not ignored in a store kept in the database, so `Café` and `CAFÉ` are two folders there. A store that uses a folder on your computer follows your computer: most Linux disks keep `Notes` and `notes` apart, and then they are two folders. Deleting, moving or copying one never touches the other. While `Notes` has files, though, you cannot move, copy or rename another folder to `notes`: Quilltap says that the destination already exists.

You can also make a folder from inside a **Move to…** or **Copy to…** dialog using **New folder…**, when the folder you want does not exist yet.

## Move Around

- Click a folder's row to open it.
- Click a crumb in the breadcrumb to go back to that level.
- Type in **Search this store…** to list matching files from every folder, each with its folder shown under its name.

## Move or Copy a File or Folder

1. Open the item's **⋮** menu.
2. Choose **Move to…** or **Copy to…**.
3. In the dialog, choose a store, then a folder in it.
4. Confirm.

- To tidy within Quilltap Uploads, leave the store as it is and choose a folder.
- To give a file to a project, choose the project's store. That is how a general file becomes a project file.
- Moving a folder within its store carries everything inside it.
- Copying a folder copies every file Quilltap lists in it. In a store that reads a folder on your computer, the folder can also hold files the store does not index, and symbolic links. Those are not copied, and a message names them (hidden files, such as `.DS_Store`, are not named). Check for that message before you delete the original.
- Moving a folder to another store is refused if it holds files the store does not index, or symbolic links. Move or remove those on your computer first.
- In a store that reads a folder on your computer, you may have made symbolic links (entries that only point to another file or folder). When you move a folder within the store, the links inside it still open the same files afterwards. Links elsewhere that point into the moved folder are not updated. If the folder is itself a link, deleting it removes only the link, and it cannot be moved to another store.
- A copy never replaces an existing file, and neither does a move. If the destination already has a file of that name, the action fails. Rename one of the files and try again.

A moved file keeps its description and its place in the search index, so nothing is re-embedded. If you have it open in a chat and you rename it or move it within the same store, the chat follows it to the new location.

Two cases are different:

- **A move between a store that reads a folder and a database-backed store** copies the file across and then removes the original. The file is stored afresh in the new store, so it is indexed again there. A picture's description goes with it into a database-backed store. A store that reads a folder has nowhere to keep a description, so Quilltap refuses to move a file that has one there; copy it instead. Quilltap removes the original only after the copy is safely in place, and only if nobody changed it in the meantime (see "The move says the file was changed" below).
- **An image moved or copied from a store that reads a folder into a database-backed store** is stored the way an uploaded image is: PNG, JPEG, GIF, TIFF, HEIC and AVIF pictures become WebP, and the file name ends in `.webp`. A large lossless WebP (512 KB or more) is re-compressed and keeps its name.

A copy is always a separate file. Editing the copy never changes the original. To have one file at two addresses, use a hard link (below).

## Work on Several Files at Once

1. Click **Select**. A checkbox appears on every file.
2. Tick the files you want.
3. Use **Move…**, **Copy…** or **Delete** in the bar that appears. Click **Cancel** to leave selection mode.

The buttons stay greyed out until at least one file is ticked.

## Hard Links

A hard link gives one file a second address without making a second copy. Edit it at either address and the change shows at both. Use this when a file really belongs in two places.

1. Open the file's **⋮** menu.
2. Choose **Hard link to…**.
3. Choose the other store and folder.

The menu entry appears only where a link can be made. Between database-backed stores, a link works to any other store. Folder-based stores (stores that mirror a directory on disk) can only link within the same store. A link never crosses between the two kinds.

A linked file shows a **Hard-linked** badge. Choose **Where else this appears…** to list every address. Choose **Unlink from its twins** to turn one address back into a separate file with its own copy of the contents. That also helps when a save is refused because the other address is in a store that takes no changes. Two files that merely contain identical text are not linked. The full explanation is in [The Scriptorium](mount-points.md).

## Rename

1. Open the **⋮** menu and choose **Rename**.
2. Edit the name in place.
3. Press Enter to keep it, or Escape to cancel.

## Delete

Choose **Delete** from the **⋮** menu. A confirmation asks first. Deleting a folder deletes everything inside it, and the confirmation says so. Deleting is permanent and there is no trash. Keep a backup if the files matter. See [Backup and Restore](system-backup-restore.md).

If the file is in use, for example as a character's portrait or as an attachment on a chat message, Quilltap asks a second time and lists each use. The same happens when you delete a folder and any file inside it is in use. Nothing is deleted until you confirm. If you do, the files are removed from those uses too.

If a file is hard-linked, deleting one address leaves the file at its other addresses. Only the address you deleted goes away.

## Advice for Keeping Order

- Name folders for what is in them. `Research` still means something in a year, and `Misc` does not.
- Keep the folder tree shallow. Three levels find most things faster than seven.
- Use search. It matches the whole path, so a well-named folder also helps you find files.
- Put a file that only one project needs into that project's store, where its characters can reach it.

## Common Questions

### Move to… says the file already exists

The destination folder already has a file of that name. Rename the file you are moving, or the one at the destination. You can also see this when a file took the name while yours was being moved or copied. That file is kept, and yours is still where it was.

### The move says the file was changed

Someone or something saved the file, or changed its description, while Quilltap was moving it between a store that reads a folder and a database-backed store. The newer version is still where it was. Quilltap takes its own copy back out of the other store, unless somebody edited that copy too. Open the file to check that it is what you want, then move it again.

When you move a whole folder, the message also names the files that had already been moved. They are in the other store, and the rest are still in the original folder. If you move the folder again, choose another destination or move the remaining files yourself, because the folder now exists there.

### I cannot move a file out of a store

A store that is frozen, or that is being converted, allows nothing to be moved out or put in, so its menu offers only entries like **Open** and **Download**. Open the Scriptorium (**Library**, then **The Scriptorium**) to edit the store and untick **Frozen**, or wait for the conversion to finish.

### There is no Hard link to… entry

No store can take a link of that file. For a folder-based store, links work only inside that one store.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/files")`

## Related Pages

- [Files](files.md) — Quilltap Uploads
- [Uploading Files](file-uploads.md) — every way a file gets in
- [Searching and Previewing Files](file-search-preview.md) — finding a file and viewing it
- [The Scriptorium](mount-points.md) — every document store and its file browser
- [Projects](projects.md) — files that belong to a project
