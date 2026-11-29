---
url: /files
---

# Searching and Previewing Files

> **[Open this page in Quilltap](/files)**

The whole point of putting a thing on a shelf is to be able to take it down again. This page concerns finding a file on the [Files](files.md) page and having a look at it once found. It holds equally for any document store in the [Scriptorium](mount-points.md#browsing-a-store), which uses the same browser.

## Finding a File

### Search This Store

Type in **Search this store…** at the head of the browser. The folders politely stand aside, and every file whose path matches is listed — from every folder at once — with the folder it lives in written beneath its name. Clear the box to have the folders back.

The search looks at the whole path, so the name of a folder is as good a clue as the name of a file: `diagnostics` finds everything shelved under `diagnostics/`.

### Walking the Shelves

- Click a folder's row to step into it.
- Click a crumb in the **breadcrumb** to step back out to that level.

### List or Pictures

Two buttons beside the search box choose the view:

- **List** is the ledger: one slim row per file, with its name, size and date.
- **Pictures** lays the folder out as a wall of large tiles. Every image shows itself; documents and folders wear a plain emblem; each file's name and date run across the foot of its tile.

Pictures is the view for hunting a likeness you remember better by its face than by `2026-10-09T18-26-57.webp`. Whichever you choose is remembered by this browser and applies to every store's file browser, the Salon's **Attach file from library** picker included.

### Finding a Document by What It Says

The browser's search box matches names and paths. To find a document by its *contents* — or a picture by what it shows — use Quilltap's [search](search.md), which reads the text lifted from each document and the description filed with each picture.

## Looking at a File

Click a file's name (or choose **Open** from its ⋮ menu) and it opens, read-only, in a viewer suited to its kind:

| Kind of file | What you see |
|---|---|
| Images | The picture itself |
| PDFs | The document, page by page |
| Markdown | Rendered: headings, emphasis, lists, tables and links |
| Plain text, JSON, code | The text, as text |
| Word documents (`.docx`) | A reading copy — headings, emphasis, lists, tables and links survive the journey, though finer typography does not |
| Anything else | Its particulars, and a **Download** button |

Nothing in the viewer can alter the file. To change a text document, open it in Document Mode from the Salon, or ask a character to do so with the [document tools](document-editing-tools.md).

**Download** is on every file's ⋮ menu and in the viewer.

## Descriptions

Images, PDFs and Word documents on the general shelves carry a **description**: the searchable account of what the file holds. For a picture it is usually written by the describing model when the picture arrives; for a document it is the text lifted out of it.

Choose **Edit description…** from the file's ⋮ menu to read it or to put it right. The description is what search finds the file by, so a correction there is a correction to every future search.

## Where Else a File Appears

A file that has been [hard-linked](mount-points.md#hard-links-between-shelves) is marked **Hard-linked**, and its ⋮ menu gains **Where else this appears…**, which lists every address the file answers to.

## Troubleshooting

### The search finds nothing

The box matches names and paths, not contents. Try a shorter fragment of the name, or use Quilltap's [search](search.md) to look inside documents. Remember that a picture sent in as a `.png` is shelved as a `.webp`.

### A file opens as a Download button and nothing more

There is no viewer for that kind of file. It is safely on the shelf; download it to open it in whatever program understands it.

### A Word document looks plainer than it did

The reading copy keeps structure, not typesetting. The file itself is untouched — download it for the original in full dress.

### A picture's description is wrong, or missing

Open **Edit description…** and write a better one. A missing description generally means the describing model was not available when the picture arrived; see [Chat Settings — The Staff Behind the Scenes](chat-settings-ai-services.md#image-description-settings).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/files")`

## Related Topics

- [Files](files.md) — the general shelves
- [Organizing Files](file-organization.md) — folders, moves and copies
- [Uploading Files](file-uploads.md) — every way a file gets in
- [Search](search.md) — finding documents by what they say
- [The Scriptorium](mount-points.md) — every document store, and the browser in full
