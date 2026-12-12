---
url: *
---

# Sharing a File or Picture

> **[Open this page in Quilltap](/)**

Share sends a document or a picture straight to another app through your operating system's share menu: AirDrop, Mail, Messages, Notes and whatever else your system offers. It saves you from downloading the file first and then attaching it somewhere by hand.

Share works only where your system can do it. Where it cannot, Quilltap hides the Share control, and you use **Download** or **Copy** instead. Nothing else changes.

## Where Share works

| How you run Quilltap | Share |
|---|---|
| The desktop app on macOS, version 4.2.8 or later | Yes |
| The desktop app on Windows or Linux | No |
| Safari on a Mac, iPhone or iPad | Yes, on a secure address |
| Chrome or Edge on Windows, Chrome on Android | Yes, on a secure address, for the file types the browser accepts |
| Chrome on macOS, Firefox on a computer, any browser on Linux | No |

A browser offers sharing only on a secure address. That means an address that starts with `https://`, or `localhost` on the same computer Quilltap runs on. If you reach Quilltap from another device with a plain `http://` address, Share does not appear.

## Sharing a picture

Open the picture in its enlarged view. The toolbar has a Share button: a box with an arrow rising out of it. Its tooltip reads **Share…**. Click it, then pick where to send the picture from the menu that opens.

The enlarged views that have it:

- a picture opened from a chat message, a chat's story background or an avatar in the Salon (Quilltap's chat screen)
- the chat gallery
- a character's photo gallery in Aurora (Quilltap's characters screen)
- **My Photos**, where the button is labeled **Share…** at the bottom of the picture's details
- pictures on Wardrobe, Inventory and Atlas items
- pictures attached in the Brahma Console

In the desktop app on macOS you can also right-click any picture and choose **Share…**. This works for pictures that have no button of their own, such as thumbnails, avatars and pictures in the middle of a message.

To share a diagram a character drew, open it in the diagram viewer and click **Share PNG**. The picture is made at twice the drawing's natural size. Tick **Transparent** first to share it with no background.

## Sharing a document

In the Scriptorium (Quilltap's document stores), on the **Files** page and in a project's files, each file has a **⋮** menu. Choose **Share…**, which sits just after **Download**. Folders cannot be shared, and you share one file at a time.

You can also share a file you have open:

- In the read-only viewer, click **Share…** next to **Download**.
- In Document Mode (the document pane beside a chat), click the Share button in the document's header.

When you are editing a text document, Share sends the text as it is on your screen, including changes that have not been saved yet. For a file you can only view, such as an image, a PDF or a Word document, Share sends the stored file.

## What gets shared

Share hands over the file itself, under its own name. It is the same file **Download** gives you. Quilltap does not upload it anywhere. The app you pick in the share menu receives it.

In the desktop app, Quilltap first saves a temporary copy of the file on your computer for the share menu to use. These copies are removed when the app starts and when it quits.

Some browsers refuse to share certain kinds of file. If a browser will not share a text document as a file (a Markdown file, for example), Quilltap shares the document's text instead. If a browser will not share a file of some other kind at all, Share is hidden for that file.

## If something goes wrong

### There is no Share button

Your system cannot share from Quilltap the way you are running it. Check the table under "Where Share works". The usual causes are:

- You are using the desktop app on Windows or Linux, or a desktop app older than 4.2.8.
- You are using a browser that has no share feature, such as Chrome on macOS or Firefox.
- You opened Quilltap with a plain `http://` address from another device.
- The browser does not accept that kind of file.

Use **Download** instead, then send the file from wherever it was saved.

### A message asks you to press Share again

This can happen in a browser with a large file. A browser accepts a share only for a moment after your click, and fetching a large file can take longer than that. Quilltap keeps the prepared file for one minute. Click Share again and the share menu opens at once.

### A message says the file could not be shared

The file could not be fetched, or the system refused it. Try once more. If it fails again, use **Download**.

### Right-clicking a picture shows no Share

**Share…** in the right-click menu is part of the desktop app on macOS only. In a browser, right-clicking shows the browser's own menu, which Quilltap does not control.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/")`

## Related Pages

- [Searching and Previewing Files](file-search-preview.md) — opening and downloading files
- [Chat Gallery](chat-gallery.md) — every picture in one conversation
- [Your Photo Gallery (My Photos)](photo-gallery.md) — the pictures you have kept
- [Diagrams](diagrams.md) — the diagram viewer and **Copy PNG**
- [Conversation Records and Search](scriptorium.md) — conversation records, search and Document Mode
