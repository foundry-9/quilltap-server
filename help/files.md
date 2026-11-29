---
url: /files
---

# Files: The General Shelves

> **[Open this page in Quilltap](/files)**

Every establishment of consequence keeps a room for the things that belong to no particular department, and Quilltap is no exception. The **Files** page is that room: the general shelves, where everything filed outside of any project comes to rest. Open **Library** and choose **Files** to pay it a visit.

## What Lives Here

The general shelves are a document store like any other in the [Scriptorium](mount-points.md) — its proper name is **Quilltap Uploads**, and you will find it listed there among its colleagues. The Files page is simply the front door to it. Quilltap files things here on its own initiative, each in a folder that says where it came from:

| Folder | What is in it |
|---|---|
| `chat/` | Attachments sent in chats that belong to no project |
| `images/` | Pictures pasted or dropped somewhere outside a project |
| `uploads/` | Files handed over by the wizards and importers |
| `photos/` | The general photo gallery (see [My Photos](photo-gallery.md)) |
| `diagnostics/` | Capabilities reports |
| `restored/` and `imported/` | Project-less files a restore or an import brought along |
| `recovered/` | Strays you chose to keep (see [Strays](#strays-in-the-files-directory), below) |

You are at liberty to add folders of your own and to rearrange the furniture as you please.

Files that *do* belong to a project are kept in that project's own store, and are browsed from the project's page.

## Browsing

The page is the Scriptorium's own folder browser, so everything described under [Browsing a Store](mount-points.md#browsing-a-store) holds here to the letter:

- A **breadcrumb** across the top; click a folder to step in and a crumb to step back out.
- **Search this store…** lists every file whose path matches, wherever it is shelved.
- **List** shows one slim row per file; **Pictures** lays the folder out as large tiles, each image showing its own face.
- Click a file's name to look at it, read-only, in a viewer suited to its kind.
- **New folder** makes one where you stand, and **Upload here** files whatever you choose into the folder you are looking at.
- **Select** puts a checkbox on every file, so several may be moved, copied or deleted at a stroke.

For the particulars, see [Organizing Files](file-organization.md), [Uploading Files](file-uploads.md) and [Searching and Previewing Files](file-search-preview.md).

## The ⋮ Menu

Every file and folder carries a ⋮ menu. On a file it offers **Open**, **Download**, **Rename**, **Move to…**, **Copy to…**, **Hard link to…**, **Edit description…** (for an image, PDF or Word document) and **Delete**. On a folder: **Rename**, **Move to…**, **Copy to…** and **Delete** — and deleting a folder deletes what is inside it, after a confirmation that says so in as many words.

A deletion is permanent. There is no cellar from which a deleted file may be retrieved, so do be sure.

## Handing a File to a Project

A general file that has outgrown its lodgings is moved, not promoted. Open its ⋮ menu, choose **Move to…** (or **Copy to…**, should you wish to keep one here as well), pick the project's store from the list, and choose a folder within it. The same menu will carry a file to any other document store that can take it.

## Putting a General File Before the Company

In the Salon, press **Attach file from library** beside the composer, then choose **General**. The same shelves appear; choose a file, and the Librarian announces it in the chat with the document attached, so that every character present may read it. See [Using Files with AI](files-with-ai.md) for what the company can do with a file once it is in front of them.

## Strays in the Files Directory

Quilltap keeps a watch on the `files/` directory inside your [data directory](data-directory.md). Nothing it files for itself lives there any longer, but a file dropped into that directory by hand does not go unnoticed: it is entered in the books as a stray — a file on the premises that belongs to no shelf at all. The same inventory is taken afresh each time Quilltap starts.

When there are strays, a notice appears at the head of the Files page saying how many, and offering two courses:

- **File them** — each stray that exists nowhere else is copied onto the general shelves, under `recovered/`, and the loose original is cleared away. From there it is a file like any other.
- **Discard them** — the strays are deleted, after a confirmation that tells you how many exist nowhere else and will therefore be gone for good.

Whichever you choose, two courtesies are observed. A stray that is merely a copy of something already on file is cleared away in either case, there being no sense in keeping the understudy when the principal is in the building. And a stray that something still depends upon — a character's portrait, say — is never removed at all.

On a network share where filesystem events are unreliable, set the environment variable `QUILLTAP_WATCHER_POLLING=1` and the watcher will make a polite round of the directory every couple of seconds instead. It falls back to those rounds of its own accord when a filesystem declines to report changes at all.

## Troubleshooting

### A file I uploaded is not where I expected

Uploads go into the folder you were looking at when you pressed **Upload here**. Try **Search this store…**, which looks through every folder at once.

### A picture arrived as a `.webp`

Quite so. Bitmaps are converted to WebP on their way in, which keeps the shelves from groaning. The picture is the same picture.

### The page says the general shelves have not been built

The store is raised the first time Quilltap starts. Restart Quilltap; should the shelves remain stubbornly absent, the logs will have something to say about it.

### A file will not open in the viewer

Images, PDFs, Markdown, plain text and Word documents have viewers. Anything else offers its particulars and a **Download** button, which is no reflection on the file.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/files")`

## Related Pages

- [The Scriptorium](mount-points.md) — every document store, the general shelves among them
- [Organizing Files](file-organization.md) — folders, moves and copies
- [Uploading Files](file-uploads.md) — every way a file gets in
- [Searching and Previewing Files](file-search-preview.md) — finding a file and looking at it
- [Using Files with AI](files-with-ai.md) — what the company can do with files
- [Projects](projects.md) — files that belong to a project
- [Data Directory](data-directory.md) — where Quilltap keeps everything
