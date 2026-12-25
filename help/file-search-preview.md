---
url: /files
---

# Searching and Previewing Files

> **[Open this page in Quilltap](/files)**

This page explains how to find a file on the [Files](files.md) page and how to look at it once you have found it. Everything here also applies to any document store in the [Scriptorium](mount-points.md), which uses the same file browser.

## Find a File by Name

### Search This Store

Type in **Search this store…** at the top of the browser. The folders disappear and the list shows every file whose path contains what you typed, from all folders at once, with each file's folder shown under its name. Clear the box to bring the folders back.

The search looks at the whole path, so a folder name counts as much as a file name. Typing `diagnostics` finds everything in the `diagnostics/` folder. It does not look inside files.

### Browse the Folders

- Click a folder's row to open it.
- Click a crumb in the breadcrumb to go back to that level.

### Switch Between List and Pictures

Two buttons next to the search box change the view.

- **List** shows one row per file, with its name, size and date.
- **Pictures** shows a wall of large tiles. Images show themselves. Documents and folders show a plain icon. Each tile has the file name and date along the bottom.

**Pictures** is useful when you remember what an image looks like but not what it is called, such as `2026-10-09T18-26-57.webp`. Your choice is remembered by this browser and applies to every file browser, including the **Attach file from library** picker in the Salon.

## Find a File by What It Says

The search box in the file browser matches names and paths only. To find a document by what is written in it, or a picture by what it shows, use Quilltap's [search](search.md). It searches the text taken from each document and the description saved with each picture.

## View a File

Click a file's name, or choose **Open** from its **⋮** menu. The file opens in a read-only viewer that fits its type.

| Type of file | What you see |
|---|---|
| Images | The picture. An `.svg` larger than 1 MB, or one that is not text, also shows as a picture |
| PDFs | The document, page by page |
| Markdown | Formatted text: headings, emphasis, lists, tables and links |
| Diagram files (`.mmd`, `.mermaid`, `.dot`, `.gv`, `.svg`) | The diagram, drawn in the **Clean** style, with **View source** to see its code. See [Diagrams](diagrams.md) |
| Plain text, JSON and code | The text as text |
| Word documents (`.docx`) | A reading copy. Headings, emphasis, lists, tables and links are kept. Fine typography is not |
| Anything else | The file's details and a **Download** button |

You cannot change a file in the viewer. To edit a text document, open it in Document Mode (the side-by-side editor in the Salon, also available from **Library** then **Open Document…**), or ask a character to edit it with the [document tools](document-editing-tools.md).

In a Markdown file, a link to a web page or an email address opens in a new tab, so the viewer stays open.

Mathematical notation in Markdown files is displayed as formulas. See [Mathematical Notation](math-notation.md).

Diagram blocks (`mermaid`, `dot`, `graphviz` and `svg`) in Markdown files are drawn as pictures, in the **Clean** style, with the same buttons and full-window viewer as in the Salon. So is an image link to a diagram file at a `qtap://` address or a web address, such as `![Flow](qtap://Notes/flow.mmd)`, and an image link to a diagram file in the same store by a relative path, such as `![Flow](../diagrams/flow.mmd)`. See [Diagrams](diagrams.md).

To save a copy, choose **Download** from the file's **⋮** menu, or click **Download** in the viewer.

To send the file to another app instead, choose **Share…** in the same two places. It appears only where your system can share files; see [Sharing a File or Picture](sharing.md).

## Descriptions

Images, PDFs, Word documents and other binary files in a database-backed store (including Quilltap Uploads) have a **description**. This is the text that search uses to find the file. For a picture, the description is written by a vision-capable model when you attach the picture to a chat, and is also what a model that cannot see images receives in place of the picture. See [Uploading Files](file-uploads.md). A picture uploaded straight to a store has no description until you attach it to a chat or write one yourself. A picture Quilltap generated is different: attaching it from a store uses the prompt that made it, without asking a model, and leaves the description empty.

To read or change a description, open the file's **⋮** menu and choose **Edit description…**. A window titled **Describe** and the file's name opens, with a box labeled **Description or transcript (searchable)**. Edit the text and click **Save** (it stays greyed out until you change something). Because search finds the file by its description, a correction improves every later search.

## Files Stored in More Than One Place

A file that is hard-linked into other places shows a **Hard-linked** badge. Its **⋮** menu then also offers **Where else this appears…**, which lists every address. See [Organizing Files](file-organization.md).

## Common Questions

### The search finds nothing

The search box matches names and paths, not contents. Try a shorter piece of the name. To search inside documents, use [search](search.md). If you uploaded a `.png`, remember Quilltap stored it as a `.webp`.

### A file shows only a Download button

There is no viewer for that type. The file is safe. Download it and open it in a program that understands it.

### A Word document looks plainer than the original

The viewer shows a reading copy that keeps structure but not page layout. Download the file to see the original.

### A picture's description is wrong or missing

Choose **Edit description…** and write a better one. A missing description usually means the picture was never attached to a chat, or no vision-capable model was available when it was. It is also normal for a picture Quilltap generated, because the prompt that made it is used instead. Otherwise, open **Settings**, go to the **Images** group and check the **Image Description** card (see [Chat Settings: AI Services](chat-settings-ai-services.md)).

### Edit description… is missing

It appears only for images, PDFs, Word documents and other binary files in database-backed stores, and only when the store lets you make changes. Text and Markdown files do not offer it.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/files")`

## Related Pages

- [Files](files.md) — Quilltap Uploads
- [Organizing Files](file-organization.md) — folders, moves and copies
- [Uploading Files](file-uploads.md) — every way a file gets in
- [Search](search.md) — finding documents by what they say
- [The Scriptorium](mount-points.md) — every document store and its file browser
- [Mathematical Notation](math-notation.md) — formulas in Markdown files
