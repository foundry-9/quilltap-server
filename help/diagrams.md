---
url: /aurora/:id?section=abilities
---

# Diagrams

> **[Open this page in Quilltap](/aurora)**

A character can draw a diagram in the middle of a conversation: a flowchart, a family tree, a map of who knows whom, a floor plan. The Salon (Quilltap's chat screen) shows it as a picture instead of a block of code. The same drawing also appears when the diagram is in a Markdown document you read in the Scriptorium or in Document Mode, and in help pages. A diagram can also be a file of its own in a document store, which a character can create and edit like any other document. This page explains how to let a character draw, what kinds of drawing are possible, how diagram files work, and how to enlarge, copy or save a drawing.

## Let a Character Draw

A character can draw only if you allow it. Quilltap tells a character how to draw diagrams only when this setting is on, and says nothing about it otherwise.

1. Open **Aurora** (your characters) and open the character.
2. Go to the **Abilities** section and find the **Tools & talents** card.
3. Tick **Draws diagrams**.
4. Under **Drawing style**, choose **Hand-drawn** or **Clean**.

Settings save as soon as you change them. The change applies from the character's next turn, even in the middle of a chat.

- **Hand-drawn** (the default) looks sketched in ink, a little wobbly, with hand lettering.
- **Clean** has ruled lines and tidy type, exactly as the drawing program laid them out.

**Drawing style** is greyed out while **Draws diagrams** is off, and it keeps its setting. Switching the ability off and on again loses nothing.

The setting only gives permission. It does not make a character draw often. If you want a character that draws at every chance, say so in its prompt, for example "You often sketch diagrams to explain things".

## The Three Kinds of Diagram

A character draws by writing a fenced code block in one of three languages. When the message is finished, the Salon replaces the block with the picture.

### Flowcharts, Sequences and Timelines (`mermaid`)

Use a `mermaid` block for orderly diagrams: flowcharts, sequence diagrams, timelines, mind maps, state machines, Gantt charts and more.

````
```mermaid
flowchart TD
  A[Fill the kettle] --> B[Crush the ginger and cardamom]
  B --> C[Boil with the spices]
  C --> D{Milk?}
  D -- Yes --> E[Simmer with milk]
  D -- No --> F[Steep off the heat]
```
````

### Networks of Connections (`dot` or `graphviz`)

Use a `dot` block, or `graphviz`, which means the same thing, for graphs of relationships: who knows whom, which faction owes which, the rooms of a house and the doors between them.

````
```dot
graph aerodrome {
  Riya -- Lorian;
  Riya -- "Duty Pilot";
  Lorian -- "Duty Pilot";
  "Duty Pilot" -- Tower;
}
```
````

### Freeform Drawings (`svg`)

Use an `svg` block for anything that is not really a diagram: a floor plan, a sketch of an object. The character draws it shape by shape, so it suits simple drawings better than complicated ones.

````
```svg
<svg viewBox="0 0 160 120" xmlns="http://www.w3.org/2000/svg">
  <ellipse cx="80" cy="92" rx="54" ry="10" fill="#e6e6e6"/>
  <rect x="40" y="52" width="70" height="30" rx="10" fill="#ffffff" stroke="#666"/>
</svg>
```
````

A freeform drawing ignores the drawing style. For safety, Quilltap strips anything that could run a script, load something from elsewhere or embed a picture. That includes scripts, style blocks, images and links to outside files. A drawing that depends on those will look incomplete.

Styles on the shapes of a freeform drawing can set colors, lines, lettering and similar details, but not where the drawing sits on the page or how large it is. Quilltap sizes every drawing to fit its frame.

## Diagram Files

A diagram does not have to live inside a message or a Markdown document. It can be a file of its own in a document store (a collection of files in the Scriptorium), so you can keep it, link to it and change it without rewriting the document around it.

A diagram file is a text file whose name says which kind of diagram it is:

| File name ends in | Kind of diagram |
|---|---|
| `.mmd` or `.mermaid` | Mermaid (flowcharts, sequences, timelines and the rest) |
| `.dot` or `.gv` | Graphviz (networks of connections) |
| `.svg` | A freeform drawing |

The file holds only the diagram's code, with no fence around it. For example, a file named `kettle.mmd` might contain:

```
flowchart TD
  A[Fill the kettle] --> B[Boil]
```

### Making and Changing Diagram Files

A character with the document tools can create a diagram file with `doc_write_file`, read it with `doc_read_file`, change part of it with `doc_str_replace` or `doc_insert_text`, search it with `doc_grep`, and copy, move or delete it like any other file. It can also open one beside the chat with `doc_open_document`, which creates the file when it does not exist yet. A character that has **Draws diagrams** turned on is told that diagram files exist. See [Document Editing Tools](document-editing-tools.md).

You can do the same yourself: upload a diagram file to a store, or open it in Document Mode and edit it.

The tools that work with Markdown front matter and headings (`doc_read_frontmatter`, `doc_update_frontmatter`, `doc_read_heading` and `doc_update_heading`) refuse diagram files, because a diagram has neither.

### Seeing a Diagram File

- **In the Scriptorium**, open the file from a store. The viewer draws it, with the usual buttons, including **View source**.
- **In Document Mode**, the drawing appears at the top of the pane and the code below it. Edit the code and the drawing catches up a moment after you stop typing. If a character changes the file while it is open, the code and the drawing both update.

Diagram files are always drawn in the **Clean** style.

### Linking to a Diagram File

In a message or a Markdown document, write an image link whose address is the diagram file, and the diagram is drawn where the link is:

```
![How the kettle boils](qtap://Kitchen%20Notes/diagrams/kettle.mmd)
```

The address can be a `qtap://` address of a file in one of your stores (see [Document Editing Tools](document-editing-tools.md) for how these addresses are written), or a web address (`https://…`) of a diagram file on the internet. Quilltap reads the file for you: a web address is fetched by the Quilltap server, never by your browser, and only from public internet addresses. A linked diagram can be at most 1 MB.

If the file cannot be read (the address is wrong, the file is gone, or the website does not answer), the link's text is shown instead of the drawing.

#### Linking by a Relative Path

In a Markdown document that is kept in a store, you can also link to a diagram file in the same store by its path from the document's own folder. You do not have to write the store's name, and the link keeps working if the store is renamed or the folder is copied somewhere else with its diagrams.

For a document at `plans/launch.md`:

| Link | File that is drawn |
|---|---|
| `![](flow.mmd)` or `![](./flow.mmd)` | `plans/flow.mmd`, beside the document |
| `![](parts/flow.mmd)` | `plans/parts/flow.mmd`, in a folder below it |
| `![](../diagrams/flow.svg)` | `diagrams/flow.svg`, one folder up and then into `diagrams` |

Write a space in a folder or file name as `%20`, as in `![](my%20diagrams/flow.mmd)`.

Relative links are drawn where Quilltap knows which document it is showing: in the Scriptorium (Quilltap's document stores) when you preview a Markdown file, and in Document Mode's **Read** view. They have these limits:

- The path must stay inside the document's store. A path with enough `../` to climb out of the store is not drawn. To show a diagram from another store, use its `qtap://` address.
- A relative link in a chat message is not drawn, because a message is not in any folder. Use a `qtap://` address there.
- A path that starts with `/` is not a relative path and is not drawn.
- A document that a character opened with the `project` scope does not draw relative links in Document Mode. Open the same file from its store instead.
- Only diagram files are shown this way. A relative link to a picture or another document is not.

If a relative link is not drawn, its text is shown in its place, or the path if the link has no text. Check the path against the table above, and check that the diagram file is still where the path says.

### Search and Memory

A diagram file is not split into pieces for search, and no embedding is made of it, because its code says little in words. So a character's semantic search does not find it, and the search bar's **Documents** search finds it only by its name. `doc_grep` still searches its text.

### SVG Files

Every `.svg` file of up to 1 MB that is ordinary text is kept as a diagram file, whether it is a diagram, an icon or an illustration. A larger `.svg`, or one that is not text, is kept as a picture and cannot be edited as text. A character that reads such a file gets the picture's record or description, with a note saying that it is not the SVG code. If the picture has neither, the character is told that the file exists, is kept as a picture and has no text to read. The character can replace the picture only with complete new SVG code of up to 1 MB.

This is true wherever the file comes in: when you upload it to a store in the Scriptorium, attach it to a chat or to a question in the Brahma Console, attach it to a message to Calliope (the theme editor's assistant), add it to a project's files, or import a **Files** export that contains it. The chat still shows it as a picture. Whoever you attach it for (a character, the Console's model or Calliope) receives its code as text, not as an image.

Quilltap 5.0.0 and 5.0.1 kept an `.svg` attached to a chat or a console, added to a project's files or imported from a **Files** export as a picture. To turn one of those into a diagram file, open its store in the Scriptorium and upload the same file to the same place again. If Quilltap has already described the picture, a new upload to the same place leaves it a picture, so upload the file under a new name instead. An `.svg` that a character saves with `doc_write_blob` is also kept as a picture, until the character edits it with `doc_str_replace` or another text tool.

When you upgrade to this version, Quilltap turns the `.svg` files already in your database-backed stores into diagram files by the same rule. Each keeps its name, its place and its description, and anything that showed it as a picture still does. An `.svg` kept in a photo album, or one Quilltap has described and indexed for search, is not turned into a diagram file: it stays a picture, with the note of who kept it and its tags.

An `.svg` that arrives later is turned into a diagram file by the same rule, when you restore a backup, import from a `.qtap` file, or bring back an archived character. Quilltap 5.0.0 did not do this for backups, document stores and characters. If you restored or imported an older `.svg` with that version and it is still a picture, upload the same file to the same place again. The upload replaces the picture with a diagram file, and anything that showed it still does. A drawing that is kept in a photo album is the exception: it stays a picture.

You can still edit the code of an `.svg` that is kept in a photo album, or replace the file. The drawing changes, and the album keeps its caption, its tags and the note of who saved it.

An `.svg` in a database-backed store can have a description, like any other picture. Choose **Edit description…** from the file's menu in the Scriptorium to write, change or clear it.

## Links and Pictures in Diagrams

Diagrams do not load pictures from the web. A Mermaid image shape that points to a web address is left out of the drawing, and the rest of the diagram is drawn as usual. A picture written into the diagram's code itself (a `data:` address) is still shown.

A link in a Mermaid diagram (written with `click … href`) to a web page or an email address opens in a new tab, so the page you are on stays open. Links of any other kind are removed, and the shape stays in the drawing without a link. Freeform `svg` drawings and Graphviz graphs keep no links to outside pages at all.

## Buttons on Each Diagram

Each diagram has a row of buttons along its top:

- **View source** shows the code under the drawing. The button then reads **Hide source**.
- **Enlarge** opens the drawing in a full-window viewer.
- **Copy source** copies the diagram's code.
- **Copy SVG** copies the drawing itself, ready to paste into anything that accepts SVG.
- **Download SVG** saves the drawing as a file.

## The Full-Window Viewer

Click the drawing, click **Enlarge**, or tab to the drawing and press Enter. The drawing opens large in front of a dimmed screen.

- **Zoom:** use the mouse wheel, or pinch on a trackpad or touchscreen, to zoom around the point under your fingers. The **+** and **−** buttons (or keys) zoom around the center. The number between them shows the zoom level.
- **Pan:** drag the drawing with the mouse or one finger.
- **Fit** shows the whole drawing as large as the window allows. The viewer opens this way, and while Fit is active the drawing follows the window if you resize it.
- **100%** shows the drawing at its natural size. The **0** key does the same, and a double-click on the drawing switches between Fit and 100%.
- **Copy PNG** puts a picture of the drawing on your clipboard at twice its natural size, which is sharp enough for a slide or document. It uses the diagram's own background color. Tick **Transparent** to copy with no background; a checkerboard shows what you will get. The choice is remembered until you leave the page. For a very large drawing, the copy is made as large as the browser allows, and you are told so.
- **Share PNG** sends the same picture to another app through your system's share menu, with the same **Transparent** choice. The button appears only where your system can share files; see [Sharing a File or Picture](sharing.md).
- **Close** with the Escape key, the **×**, or a click on the empty area around the drawing. You return to the same place in the conversation, even if a reply arrived while you were looking.

The copied picture matches what you see, in your theme's colors and lettering.

Diagrams follow your theme, light or dark, and change when you change it. A diagram wider than the message scrolls sideways inside its frame.

## Where Diagrams Are Drawn

A diagram block is drawn as a picture in these places:

- **The Salon**, in finished messages.
- **File previews** in the Scriptorium (the screen that lists your document stores) and in the store browser beside a chat, for Markdown (`.md`) files. See [Searching and Previewing Files](file-search-preview.md).
- **Document Mode's reading view.** Document Mode (the document editor beside a chat) edits a diagram block as code. Click the **Read** button (the eye) at the right end of the formatting bar to see the document formatted and read-only, with its diagrams drawn. See the **The document desk (Document Mode)** section of [Conversation Records and Search](scriptorium.md).
- **Help pages** in the Help window.

Every one of these has the same buttons and the same full-window viewer. A diagram that cannot be drawn shows its code under the same note as in the Salon.

Other places show a diagram block as code: the Brahma Console, the help chat, the theme editor's assistant, and the thinking a model shows before its reply.

Diagram files (`.mmd`, `.dot`, `.svg` and the rest) are drawn when you open them in the Scriptorium or in Document Mode, and wherever a message or a Markdown document links to one as an image. See **Diagram Files** above.

## Whose Drawing Style Applies

In the Salon, each diagram uses the style of whoever wrote the message.

- A character's message uses that character's **Drawing style**. This includes your own lines when you speak as a character you control.
- A message you post as no one in particular, and any message from the Staff, is drawn **Clean**.

Outside the Salon, in documents and help pages, diagrams are always drawn **Clean**, because a document has no author whose style could apply.

Anyone can post a diagram. The **Draws diagrams** setting only controls whether a character is told it can. If you paste a `mermaid` block into the Salon yourself, it renders as a drawing.

## While a Reply Is Still Arriving

A diagram is drawn only after the message is complete. While a reply is still streaming in (arriving word by word), the diagram appears as plain code. When the message finishes, the code turns into the picture.

## If a Diagram Does Not Draw

If a diagram contains an error, such as an open bracket or an arrow to nowhere, you see a note that says "The draughtsman's pen has blotted — the diagram below could not be drawn." Below it is the code exactly as written. Open **What the Mermaid engine said** (or Graphviz, or SVG) to see the engine's own error message. The rest of the message is not affected. Ask the character to fix the diagram and draw it again.

## Common Questions

### The character never draws

Check that **Draws diagrams** is ticked on that character's **Abilities** section. Then ask for a diagram directly, or add a line to its prompt that encourages drawing.

### The diagram looks like plain code

Check these causes:

- **The reply is still arriving.** In the Salon, a diagram is drawn when the message is finished.
- **You are in Document Mode's editor.** The editor always shows a diagram as code so you can change it. Click **Read** in the formatting bar to see it drawn.
- **It is somewhere diagrams are not drawn.** See the **Where Diagrams Are Drawn** section above.
- **The language name is wrong.** The first line of the block must name `mermaid`, `dot`, `graphviz` or `svg`.
- **The block is unclosed or is inside another block.** A block with no closing line of backticks, or one quoted inside a longer block (as the examples on this page are), stays code.

### A linked diagram file shows as its link text

Quilltap could not read the file. Check that the address is right, that the file still exists, and that the store it names is not an imported folder store that is still waiting to be unfrozen in the Scriptorium. A web address must be public, must answer, and must name a diagram file of no more than 1 MB. A `qtap://` address that uses `self` cannot be read here; name the store instead.

### A character's doc_read_heading or doc_update_frontmatter refuses a diagram file

That is expected. Diagram files have no headings or front matter. The character should use `doc_read_file`, `doc_str_replace` or `doc_insert_text`.

### An .svg file opens as a picture and cannot be edited

It is larger than 1 MB, it is not plain text, or it is kept in a photo album or was described by Quilltap, so Quilltap keeps it as a picture. A file that was restored or imported with Quilltap 5.0.0 can also still be a picture. See **SVG Files** above.

### Do diagrams count as images for Quick-Hide?

No. The **Salon Images** filter in Quick-Hide leaves diagrams alone, because they are drawn on the page and are not pictures. See [Quick-Hide](quick-hide.md).

### Are diagrams saved?

Yes. A diagram is stored as text in the message, so it travels with chat exports, backups and search like any other words.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora/:id?section=abilities")`

## Related Pages

- [Editing Characters](character-editing.md) — the Abilities section, where drawing is allowed
- [Searching and Previewing Files](file-search-preview.md) — file previews, which draw diagram files and the diagrams in Markdown files
- [Document Editing Tools](document-editing-tools.md) — how a character makes and changes diagram files
- [Conversation Records and Search](scriptorium.md) — Document Mode and its reading view
- [Mathematical Notation](math-notation.md) — the Salon's other formatting feature
- [Quick-Hide](quick-hide.md) — filters for what the Salon shows
- [Chats Overview](chats.md) — the Salon and how it works
