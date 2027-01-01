# Refactor 5.1 — Document acts shared by tools and routes

**Status:** In progress. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Spec S10 of the 5.1 backend refactor ([index](refactor-5-1.md), [runbook](refactor-5-1-runbook.md)); S1 to S17 are the specs that the index lists. Gives each document verb (open, write, edit, move, copy, delete, and the folder verbs) one function that the `doc_*` tools and the Document Mode routes both call; gives listing and searching one enumerator; makes "missing" a statement that was checked; and fixes twelve bugs.

Line numbers drift. This spec names things by file and symbol. Find each site by name before editing.

`DE` below stands for `lib/tools/handlers/doc-edit/`.

## 1. The problem

The document core (`lib/documents/core/`) owns the bytes: one read, one write, one move, one delete. That part holds. What has no owner is the **act**: resolve the path, ask the gates in the right order, look first, do it, follow or close the open panes, tell the chat, and say what happened. Each tool handler and each route puts that recipe together by hand. Siblings drift, and a fix reaches one of them.

### 1.1 What is written by hand today

Counted on HEAD with ripgrep over non-test files.

| Step | Where | Count | How counted |
|---|---|---|---|
| Document and folder tool handlers | `DE` | 22 (plus 4 picture tools), all dispatched from `DOC_EDIT_TOOLS` in `lib/tools/handlers/doc-edit-handler.ts` | `defineDocEditTool(validate` = 26 |
| Building a resolution context | `DE` | 17 calls (file-management 7, markdown 4, text 4, document-ui 2). The blob tools have a second resolver of their own (`resolveBlobMountPointForRead`, `resolveBlobMountPointForWrite`) | `build(Read\|Write)ResolutionContext(`, less the 2 definitions |
| Posting a Librarian note | `DE`; `server/routes/v1/chats/[id]/actions/documents.ts` | 18 and 4 | `await postLibrarian` |
| Following or closing open documents | `DE`, both Document Mode routes | 15 calls: 9 in `DE`, 6 in the routes | `openDocumentsBeforeMove(`, `sweepChatDocuments…(`, `beforeDocumentDelete(` |
| Raw disk calls in a handler | `DE` | 12 | `\bfs\.\w+\(` |
| Telling one failure from another by its English | `DE`; the core | 5 and 1 (`isWriteConflict` in `lib/documents/core/write.ts`) | `.includes(` on a message |
| The order of the gates | comments in `DE/shared.ts`, `DE/file-management-handlers.ts`, `DE/text-handlers.ts` | no code holds it | read |

At least six error classes reach these callers: `PathResolutionError`, `FileOpError`, `DatabaseStoreError`, `DocumentConflictError`, `DocumentMissingError`, `DocumentReadOnlyError`. The tool dispatcher knows three `FileOpError` codes, `operator-doc-http.ts` has two tables of its own, and `fileOpFailure` is a third mapping.

### 1.2 The same act, three ways

| Act | Tool | Document Mode route | Store browser route |
|---|---|---|---|
| Delete a file | `deleteDocument`; does not ask what uses the file | `deleteDocument`; does not ask | `deleteStoreFileAtPath`; refuses a file in use, or clears its uses |
| Create a folder | own database branch, `createFolder` for a folder store, own `fs.mkdir` | none | a hand copy of `folder-ops.createFolder` in `mount-points/[id]/folders/route.ts` |
| Delete a folder | `deleteDatabaseFolder`, or `deleteFolder` | none | `deleteFolder` for both kinds of store |
| Move a folder | `moveDatabaseFolder` and its own sweep, or `moveFolder`, which sweeps | none | `moveFolder` for both |
| A missing file with the drive away | "the store cannot be reached" | "File not found", 404 | "the store cannot be reached" |
| Path recorded for an open document | as typed | as sent | not applicable |

### 1.3 Listing and searching go round the core

`handleGrep` (389 lines) and `handleListFiles` (415 lines) each hold three branches: database rows, a walk of the disk, and uploads a folder store keeps in the database. A rule exists in one branch and not in another: `recursive`, the canonical form of a path, the folder boundary, `pattern`. Their empty `catch` blocks turn "I could not read this" into "there is nothing here". The core's gate (`__tests__/unit/lib/documents/core-chokepoint.test.ts`) bans only `fs.writeFile` and `fs.unlink`, so a read past the core passes.

### 1.4 Frontmatter has more states than its answer

`parseFrontmatter` (`lib/doc-edit/markdown-parser.ts`) answers `data: null` for "no block", "no closing line" and "a block that does not parse". 36 call lines in 23 files under `lib/` use it (`help-doc-sync.ts` and `library/markdown-document.ts` have functions of the same name and are not counted). `updateFrontmatterInContent` has six call lines besides its definition. It merges over `parsed.data || {}` and still cuts the old block off, so it deletes what it could not read.

### 1.5 The filed issues this explains

- A sibling tool or route left out of a rule: #137, #403, #1111, #1114, #1131, #1133, #1148, #1151.
- Listing and searching with their own rules: #1106, #1140.
- An error that names a tool the model does not have: #1124, #1133.

## 2. Goal

- One function per document verb, in `lib/services/document-acts/`. It resolves, gates in one fixed order, acts, follows or closes open panes, tells the chat, and answers a tagged outcome. Tools turn the outcome into text. Routes turn it into HTTP.
- One enumerator for a store's files. Listing prints what it yields and searching reads what it yields. It says what it could not read.
- One tagged answer to "what is at this path": found, missing, a folder, no text, unreachable, unreadable. "Missing" is said only when it was established.
- Frontmatter parsing with a tagged result, and an updater that refuses a block it cannot parse.
- A tool named in an error is on this turn's offer.
- An archived character's vault refuses new content at the one guard every store writer asks.
- Each rule above is held by a gate that fails on the next bypass.

## 3. Non-goals

- **Parsing a tool's arguments.** The dispatcher runs the raw input when the schema refuses it (`tool.validate(input) ?? input`). S12.P1 refuses such a call, and S12.P31 owns the one parse step. This spec's acts take parsed input only.
- **The path type, `lookAt`, the store interface, put/remove/move preconditions, and the one lock for disk changes:** S8. The core stands on S8's interface (S8.P29) before the acts are built on the core.
- **Who holds a store, what a file's own policy is, why it is closed, and open documents by link id:** S9. `policyAt` (S9.P14) answers for the file, and this spec's view answers for the character on top of it. S9.P21 finds open documents by link id before the acts are built, so the acts take over those calls and not the sweeps by path.
- **Running a room's turn in the server process, refusing document writes in the job child, and deleting the overlays, the replay rules and the write options that serve them** (`neverReplace`, `announced`, `mergeBase`, `deletedBy`, `renames`): S4 (S4.P17 to S4.P20). The acts have no job-child branch.
- **Failed reads that throw, and store pools that say what could not be read:** S1. The acts pass on what S1 reports. S1.P6 owns a history file that could not be read, and S1.P8 a disguise ledger that could not be read.
- **Whether a disabled or converting store takes an album save:** S8.P9.
- **Real names in an announcement's audience and roster:** S7.P7 (L117). The branded type for an outward name: S7.P29.
- **The 409 with the current value, the three kinds of API error, strict bodies, cache headers:** S5. This spec supplies the refusals, and S5.P8 the base they answer through.
- **Publishing a store change:** S6. **The Staff post door:** S7. **Which messages use a file, asked rightly and cheaply:** S6.P3 and S13.P4.
- **Replacing a file by upload, and `placeContent`:** S8. **What a character delete takes with it:** S11.
- **A limit on the number of entries `doc_list_files` returns, and column selects for listings:** S13.P26 and S13.P22.
- **The CLI's previews and its own store reads,** except the one output bug in L195: S16.
- **Keeping YAML comments when `doc_update_frontmatter` rewrites a block.** The block is written from its values, as today.
- **The picture tools' own acts** (`keep_image`, `show_image`, `list_images`, `describe_image`). They already go through the album doors. Only their error text changes here.
- **A file call that hangs on a folder store's drive.** Node cannot cancel it, so the act waits until the drive answers. It is left unhandled. S13.P10 limits outbound requests only. The gap is in the runbook's log and is filed as an issue when stage 20 starts.
- **Security findings.** Private findings: see `.claude/plans/`.

## 4. Known state

Read in the code on HEAD. "Run" means the pure function was called from a scratch script on 2026-12-28. No test suite was run and no store was opened for this spec.

- `replaceHeadingContent` on `## One\nold\n## Two\nkeep\n` with `new text` gives `## One\nnew text## Two\nkeep\n` (run). A heading on the last line, with no final newline, gives `## Endnew` (run).
- `updateFrontmatterInContent` on a block holding `title: Part one: a tale` and `owner: somebody`, with the update `{status: done}`, gives a block with only `status: done` (run). A line of prose between two `---` lines is deleted the same way (run). A block with no closing line is left in place and a new block is put before it, so nothing is lost (run).
- `parseHeadingTree` takes a YAML comment line inside front matter (`# Notes on this file`) for a heading (run). It also loses track of a code fence that contains a shorter fence (run).
- `deriveMountCapabilities` (`lib/mount-index/capabilities.ts`) knows nothing of archived characters. No writer below the routes asks, except the directory sync. `item-images-route.ts` asks by hand.
- `getFileAssociations` (`lib/files/get-file-associations.ts`) looks up characters by two unindexed columns, and reads chats only when the file has subjects.
- `lib/research/documents.ts` (domain) imports the read rule from `DE/shared.ts` (orchestration). That is a baseline entry in `architecture/baseline.json`, as is `lib/documents/operator-doc-http.ts` → `lib/api/responses.ts`.

### Items

"Traced" means read in the code and not yet run. Every item gets a failing test before its fix. If the test passes on HEAD, the item is struck and this table says so.

| Id | Severity | Title | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L186 (#1189) | high | Updating a section joins the next heading onto the end of the new text | `lib/doc-edit/markdown-parser.ts` `replaceHeadingContent` | run | S10.P1 |
| L187 (#1184) | high | Updating a document's properties deletes the existing ones when the YAML has one error | `lib/doc-edit/markdown-parser.ts` `updateFrontmatterInContent` | run | S10.P2 |
| L188 (#1598) | medium | Opening a document by tool records the path as typed, so one document can be open twice | `DE/document-ui-handlers.ts` `handleOpenDocument` | traced | S10.P4 |
| L189 (#1603) | medium | The listing tool ignores `recursive: false` in every database-backed store | `DE/text-handlers.ts` `handleListFiles`; `lib/mount-index/database-store.ts` `listDatabaseFiles` | traced | S10.P5 |
| L190 (#1604) | medium | The search tool matches its path as a raw case-sensitive prefix in a database store | `DE/text-handlers.ts` `handleGrep` | traced | S10.P5 |
| L191 (#1616) | medium | With a folder store's drive away, listing and searching say there is nothing there | `DE/text-handlers.ts` `walkAndSearch`, `collectFiles` | traced | S10.P6 |
| L192 (#1617) | medium | One unreadable subfolder silently ends a whole listing or search | the same two walks | traced | S10.P6 |
| L193 | medium | Document Mode's delete and the delete tools remove a file in use without asking about or clearing its uses | `lib/documents/core/delete.ts` `deleteDocument`; its callers `handleDeleteFile`, `handleDeleteBlob`, `deleteDocumentResponse` | traced | S10.P15 |
| L194 (#1630) | low | Errors tell a model to use the listing tool where that tool is withheld | `lib/doc-edit/path-resolver.ts` `resolveDocumentStorePath`; `DE/document-ui-handlers.ts` `handleOpenDocument` | traced | S10.P9 |
| L195 (#1639) | low | Reading a text file that is not UTF-8 returns damaged text without saying so | `lib/mount-index/read-file.ts` `readMountFile` | traced | S10.P7 |
| L196 (#1563) | low | A picture can be saved into an archived character's vault | `lib/photos/save-image-to-album.ts` `saveImageToAlbum`; `lib/photos/character-gallery-service.ts` `saveToCharacterGallery` | traced | S10.P8 |
| L197 (#1585) | low | A failed Writing Assistant save leaves an empty file that blocks the next try | `server/routes/v1/brahma-console/[id]/route.ts`, the `save-output` action | traced | S10.P3 |
| L311 (#1240) | low | The heading tools cannot find the first heading of a file saved with a byte order mark | `lib/doc-edit/markdown-parser.ts` `parseHeadingTree` | run | S10.P26 |
| L312 (#1241) | low | Search names a comment in a code block or in the front matter as the section a passage is under | `lib/mount-index/chunker.ts` `chunkDocument` | run | S10.P26 |
| L367 (#1293) | low | `list_mail` calls a letter with unreadable front matter "newly arrived" every time | `lib/post-office/instructions.ts` `formatLetterHeading` | run | S10.P27 |
| L368 (#1294) | low | A heading between a `---` divider on the first line and the next one is reported as not found, or an edit goes to a later section of the same name | `lib/doc-edit/markdown-parser.ts` `findHeadingSection` | run | S10.P27 |
| L369 (#1295) | medium | `doc_insert_text` at the end of a file runs the new text into the last line when the file has no final line end | `DE/text-handlers.ts` `handleInsertText` | run | S10.P27 |

L193's reach, corrected: Document Mode shows a picture in a viewer with no delete button, so the picture case is reached by `doc_delete_file` and `doc_delete_blob`. Document Mode reaches the bug with a text file that is attached to a message. For L190, the missing folder boundary (`Notes` also takes in `Notes-archive/`) is in the disk branch too.

### Further candidates

Each still needs a test, except the two that another spec's phase owns. A candidate whose test passes on HEAD is struck.

| Candidate | Site | State | Taken by |
|---|---|---|---|
| A YAML comment in front matter counts as a heading, so `doc_update_heading` can cut into the block | `parseHeadingTree` | run, not filed | S10.P1 |
| A longer code fence that contains a shorter one ends the fence early | `parseHeadingTree` | run, not filed | S10.P1 |
| Creating a history entry writes a blank and then the text, the shape of L197 | `lib/history/store.ts` `createHistoryDocument` | unverified | S10.P3 |
| A custom tool's filed document is made with `writeDocument`, not `createDocument` | `lib/pascal/file-effects.ts` | unverified | S10.P3 |
| `quilltap stores read --json` gives damaged text for a text file on disk that is not UTF-8 | `packages/quilltap/lib/docs-commands.js` `readRaw` | unverified | S10.P7 |
| A history document whose read failed for any reason is "treated as absent" | `lib/history/store.ts` `readHistoryDocument` | in the ledger as L027 | S1.P6 |
| Document Mode says "File not found" for a disabled store | `openDocumentFile` | unverified | S10.P12 |
| `doc_read_file` says `truncated: false` for a windowed text read; `offset` and `limit` do nothing for JSON | `handleReadFile` | unverified | S10.P12 |
| `doc_grep` counts hidden matches against `max_results` before it drops them | `handleGrep` | unverified | S10.P13 |
| `pattern` leaves folders out in a database store and not on disk | `handleListFiles` | unverified | S10.P13 |
| Listing or searching a store that is not reachable says "nothing found" | both | unverified | S10.P13 |
| The Librarian names the person for a change a character made, when the character cannot be read | `DE/shared.ts` `resolveActorOrigin` | unverified | S10.P15 |
| `doc_create_folder` announces a folder that was already there | `handleCreateFolder` | unverified | S10.P19 |
| Announcement audiences use a character's own name and not the outward one | `lib/services/announcer/audience.ts`, `character-voiced.ts` | in the ledger as L117 | S7.P7 |

## 5. Design

### 5.1 Where things live

| Module | Layer | Holds |
|---|---|---|
| `lib/doc-edit/markdown-parser.ts` | domain | `readFrontmatter`, `updateFrontmatterInContent`, headings |
| `lib/documents/core/look.ts` | domain | `lookAtDocument`, the tagged read |
| `lib/documents/core/enumerate.ts` | domain | `enumerateStore` |
| `lib/documents/access/` | domain | who may do what: `gates.ts`, `character-view.ts`, `reach.ts` (moved from `DE/shared.ts`) |
| `lib/services/document-acts/` | orchestration | the acts, one file per verb group, `refusals.ts`, `announce.ts` |
| `lib/tools/tool-hint.ts` | orchestration | `toolHint` |
| `DE/refusal-text.ts` | orchestration | refusal → what a model is told |
| `lib/api/document-act-response.ts` | api | refusal → HTTP |

`lib/documents` is domain and may not import the Librarian's writer, which is orchestration. That is why the acts are under `lib/services` and the gates are not. No new top-level entry is added to `architecture/layers.json`. Two baseline entries go: `lib/research/documents.ts` → `DE/shared.ts`, and `operator-doc-http.ts` → `lib/api/responses.ts`.

### 5.2 Sections and front matter

**Headings.** `replaceHeadingContent` puts the new text on lines of its own:

- If the heading line has no line end, one is added before the new text.
- If the new text is not empty, does not end in a line end, and something follows it, one is added.
- Added line ends are the file's own kind (`withLineEndsOf`).
- Empty text still clears the section.

`parseHeadingTree` starts after the front matter block. A code fence is closed only by a fence of the same character that is at least as long and has nothing after it, as CommonMark says.

**Front matter.**

```ts
export type FrontmatterRead =
  | { kind: 'none' }
  | { kind: 'unclosed' }                                  // an opening line, no closing one
  | { kind: 'unreadable'; problem: string; line: number | null; bodyStartLine: number; bodyStartOffset: number }
  | { kind: 'block'; data: Record<string, unknown>; bodyStartLine: number; bodyStartOffset: number };

export function readFrontmatter(content: string): FrontmatterRead;

export class FrontmatterUnreadableError extends Error { readonly problem: string; readonly line: number | null }

/** @throws FrontmatterUnreadableError when a block is there and cannot be parsed, or never ends. Nothing is changed. */
export function updateFrontmatterInContent(content: string, updates: Record<string, unknown>, replaceAll?: boolean): string;
```

- The updater refuses an `unreadable` block, with `replaceAll` too. What looks like a block may be prose between two rules, and a model that asked to replace "the properties" did not ask to delete it.
- The updater refuses an `unclosed` block in the same way. It is not "no block": it closes the file (D14), and a new block put in front of it would take its place. The sentence says that the block has no closing line.
- **What a block that does not parse means for a file's policy.** A block that does not parse but shows a line that reads as a closing policy key (`character_read`, `character_write` or `embed`, with a false value) closes the file, and the file carries a warning. So does a block that is opened and never ended, whatever the length of the file, or not ended within the first 64 KiB (D14). S9.P13 owns both rules. This parser only says `unreadable` or `unclosed`, so a caller never takes either for "no properties". Because the updater refuses the block, it cannot rewrite such a line away. No caller works out a policy of its own from the tag.
- `parseFrontmatter` stays as a thin wrapper until S10.P22, which deletes it.

A guard has another side. `parseLetter` (`lib/post-office/mailbox.ts`) reads a letter with a broken block as "not yet announced". Today `markAlerted` then overwrites the block. When the updater refuses, that letter would be announced on every turn. So `collectUnalertedMail` leaves out a letter whose block is `unreadable` or `unclosed` and logs a warning. The letter stays in the mailbox and can be read.

### 5.3 What is at a path

```ts
export type DocumentLook =
  | { status: 'found'; read: DocumentRead }                    // DocumentRead keeps source and notUtf8
  | { status: 'missing' }                                      // established: the store answered, and nothing is there
  | { status: 'folder' }
  | { status: 'no-text'; picture: PictureWithoutText }         // something is there, and it has no text to read
  | { status: 'unreachable'; storeName: string; message: string }
  | { status: 'unreadable'; code: string | null; message: string };

export function lookAtDocument(resolved: ResolvedPath): Promise<DocumentLook>;
```

It is built on S8's `lookAt`, which says what is at the place, and on the core's `readDocument` and `pictureWithoutText`, which say whether it has text. `lookAt` throws when the store's folder is away or a read fails, and `lookAtDocument` turns those two into `unreachable` and `unreadable`. The three functions, and what is left of `assertMissingNotUnreachable`, are private to the core, so no caller has to remember to ask the next question. `readDocumentForEdit` is built on `lookAtDocument` and answers the same tags, plus `not-editable` with a reason (`encoding` or `picture`).

A stored row that is damaged is not `unreadable`: S1's `InvalidRowError` goes through as a fault.

A `message` that names a place on disk never leaves the server. `unreadable.message` goes to the log, and callers say "could not be read".

### 5.4 Listing and searching

```ts
export interface StoreEntry {
  kind: 'file' | 'folder';
  relativePath: string;
  sizeBytes: number;
  modifiedAt: number;
}
export interface UnreadPlace {
  storeName: string;
  /** '' for the whole store. */
  at: string;
  reason: 'store-unreachable' | 'store-unreadable' | 'folder-unreadable' | 'file-unreadable' | 'links-in-a-circle';
}
export interface StoreEnumeration {
  entries: AsyncIterable<StoreEntry>;
  /** Complete once `entries` has been read to its end. */
  unread: readonly UnreadPlace[];
}
export function enumerateStore(
  store: DocMountPoint,
  opts: { under?: string; recursive?: boolean; pattern?: string; view: CharacterView },
): StoreEnumeration;
```

Its rules hold for both kinds of store:

- `under` is a canonical path. It matches the file at that path or what is inside that folder (`sameStorePath`, `isInsideStoreFolder`), never a prefix. A folder store follows it to the disk first (`diskPathOf`), as today.
- `recursive: false` gives the files and folders directly in `under`.
- `pattern` applies to every entry, folders included.
- The view is asked before an entry is yielded, and before a folder is entered. An `unread` place is asked about too: a place the caller may not know of is counted in the log and not named.
- A folder that cannot be read is noted, and the walk goes on with the next one. A store whose folder is away gives no entries and one `store-unreachable`.
- Uploads that a folder store keeps in the database are yielded like any other file. Which files those are stays private to the store interface (D10), so `heldUploadsFor` goes.
- A store that reach itself could not read (the `unread` of S1.P17) joins the same list as `store-unreadable`.
- It yields to the event loop every 200 entries.

The core never touches the disk itself and never asks what kind of store it has. The enumerator calls `list` of S8's store interface (S8.P27), one folder at a time, so that a folder which fails is one `unread` place and not the end of the walk. In a database store `list` stands on the text-less listing of S13.P22. Until S10.P13, the two handlers keep their own walks with the repairs of S10.P5 and S10.P6.

`doc_list_files` prints the entries. `doc_grep` reads each file entry through `lookAtDocument` and searches the text with one `searchText` function in place of the two copies in `handleGrep`. Both end with a line for what was not read ("Could not be read, so not searched: …") and carry `unread` in the structured result. If one store was named and it is unreachable, the call fails with the store's sentence.

### 5.5 Who may do what

The gates move from `DE/shared.ts` to `lib/documents/access/`: `assertCharacterMayRead`, `assertCharacterMayWrite`, `assertCharacterMayCreateAt`, `folderHoldsProtectedFile`, `leadsIntoDisguises`, the peer-vault and owner-file gates, `characterReadRuleFor`, `rowsOpenToCharacter`, `mayNameOpenDocument`, and the context builders. `managedFieldNoteFor` stays in `DE`: it is text for a model.

Four pieces of code each answer "may a character see this file" from the index row and then the disk: `characterReadRuleFor`, `policyLinkFor`, `documentHiddenFromCharacters` and the filter in `searchDocumentChunks`. S9.P14 takes the file's half out of them: `policyAt(store, place)` is the one answer to what a file's own policy is. The character's half becomes one function on top of it:

```ts
export interface CharacterView {
  /** Strict: a policy that could not be read is closed. */
  mayRead(at: PathsOfOneFile): Promise<boolean>;
  mayWrite(at: PathsOfOneFile): Promise<boolean>;
  /** For an enumeration: may this file or folder be named? */
  mayBeTold(at: PathsOfOneFile, kind: 'file' | 'folder'): Promise<boolean>;
}
export function characterViewOf(store: DocMountPoint, reader: DocumentReader): Promise<CharacterView>;
```

`DocumentReader` is the operator, one character, or "any character in the room" (what a Staff note is asked about). `PathsOfOneFile` is the path as typed and the two it leads to (S8's `asked`, `entry` and `target`). The view asks `policyAt` and nothing else for a file's policy. It reads neither the index row nor the disk. What it adds is who is asking: the operator, the peer vaults, the owner files and `Disguises/`.

### 5.6 The acts

```ts
export type DocActor =
  | { kind: 'character'; characterId: string; chatId: string; reach: DocumentReach }
  | { kind: 'operator'; chatId: string | null; reach: DocumentReach };

export interface DocAddress { scope: DocEditScope; mountPoint?: string; path: string }

export type DocActResult<T> =
  | { ok: true; value: T; note: LibrarianMessage | null }
  | { ok: false; refusal: DocRefusal };
```

A tool on an operator surface (the Brahma Console) is an `operator` actor. `DocumentReach` is what `buildReadResolutionContext` and the operator's `DocumentAccessContext` hold today, in one type.

| File | Acts |
|---|---|
| `delete.ts` | `deleteDoc(actor, address, { dissociate? })` |
| `move.ts` | `moveDoc(actor, from, toPath)`, `renameDoc(actor, address, newTitle)`, `copyDoc(actor, from, to)` |
| `write.ts` | `writeDoc(actor, address, content, { expectedMtime?, allowShrink?, createOnly? })`, `editDoc(actor, address, plan)` |
| `open.ts` | `openDoc(actor, address \| null, { create?, title?, mode })`, `closeDoc` |
| `folders.ts` | `makeFolder`, `deleteFolderAct`, `moveFolderAct` |
| `blobs.ts` | `writeBlobDoc`; a blob's delete is `deleteDoc` with `{ only: 'blob' }` |

`editDoc` takes a pure function from the text to `{ text, detail }` or a refusal. Replacing a passage, inserting text, a heading and front matter are four such plans over one read and one checked write.

**The fixed order.** Every act does these steps in this order. A comment held it before; now `lib/services/document-acts/pipeline.ts` does.

1. What the name alone decides: a text file, a diagram, an empty path.
2. Resolve the source. For a path to make something at, resolve it as such (`resolvePathToCreate`).
3. The gate on the source, then whether anything is there. Both give the same words for a closed file and a missing one.
4. What is wrong with the content.
5. Resolve the destination, then its gate, then whether it is free.
6. Look: is the file hidden from characters, now and at its new path; where is it open.
7. Do it, through the core.
8. Follow or close the open panes.
9. Tell the chat. A note that fails is logged and never fails the act.
10. Answer.

**The refusals.**

| Kind | Said when | HTTP on the document routes |
|---|---|---|
| `not-found` | nothing there, or closed to the caller | 404 |
| `not-writable` | a character may not put anything there | 403 |
| `read-only` | the file is read-only to the caller | 403 |
| `not-a-file`, `not-a-folder` | the wrong kind of thing | 400 |
| `not-text` | wrong type, not UTF-8, or kept as a picture (`reason`) | 400 |
| `bad-path`, `bad-content` | the call itself is wrong | 400 |
| `destination-taken` | something holds the new path | 409 |
| `changed` | the file changed since it was read; carries the current text | 409 `CHANGED_ELSEWHERE`, with the current text |
| `in-use` | portraits or messages use the file; carries the uses | 400 `FILE_HAS_ASSOCIATIONS`, as every other delete answers |
| `not-empty` | a folder that is not empty | 409 |
| `store-closed` | the store is disabled or being converted | 423 |
| `archived` | the vault belongs to an archived character | 409, as every other write to an archived character answers |
| `unreachable` | the store's folder is not there | 423 |
| `unreadable` | a read failed, so what is there is not known | 503 `READ_FAILED` |

Anything else is a fault and is thrown. Content that is there and damaged is one of those: S1's `InvalidRowError` answers 500 `INVALID_ROW` through S5's one mapping (S5.P8). S5's `RefusalStatus` includes the 423 used here.

A tool's outcome is the `ToolOutcome` of S12.P32. Whichever of S12.P32 and S10.P15 lands second maps `DocActResult` onto it; in the runbook's order that is S10.P15.

Both mappings (`toolTextOf(refusal, offer)`, `documentRefusalResponse(refusal)`) end in a `never` check, so a new kind fails `npx tsc` until both have words for it.

**Who did it.** `resolveActorOrigin` answers the person when the character cannot be read. `announce.ts` names the seat's outward name, or "A character" when it cannot be read. It never names the person for a character's act. From S10.P23 the name is an `OutwardName` (S7.P29).

### 5.7 Deleting a file in use

- **Document Mode** goes through `deleteStoredFile`'s rule. A file in use is refused with its uses. The client shows them and asks again with `dissociate: true`, the exchange every other delete has.
- **A tool** is refused when the file is a portrait or is attached to a message. The text says which of the two and that nothing was deleted. It names no chat and no other character.
- **One exception.** The help page tells a character to delete its own album copy before it keeps a picture again. For a file in the acting character's own album (`isInAlbum`), the tool passes `dissociate: true`: the file goes and its uses are cleared.
- A file with no index entry, and a file in a project's legacy directory, have no uses to ask about and are deleted as today.

### 5.8 Tool names in errors

```ts
/** `sentence` when the tool is on this turn's offer, else ''. */
export function toolHint(offer: ToolOffer, name: BuiltInToolName, sentence: string): string;
/** The first of several that is offered. */
export function firstToolHint(offer: ToolOffer, hints: ReadonlyArray<readonly [BuiltInToolName, string]>): string;
```

`DocEditToolContext` carries `offer`, which the executor already holds (`context.toolOffer`). The path resolver is domain code and cannot know an offer. Its `PathResolutionError` gets an optional `advice: ReadonlyArray<{ tool: string; sentence: string }>`, kept out of `message`. The tool edge adds the first one offered. A route shows the message alone, so a person is no longer told to use a tool. Where the research kit replaces `doc_list_files`, the advice lists both tools and `list_documents` is the one shown.

### 5.9 Archived vaults

The guard every store writer asks gains one more question. `guardStoreWrite(mp, verb, ctx)` becomes asynchronous and, for a store of type `character`, asks `archivedOwnerOf(store)`, which reads the owner with `characters.findByStorePointerRawOrThrow`. If the owner is archived:

- `write`, `createFolder` and `moveIn` are refused with `FileOpError('CONFLICT')`, a 409 at every route: the store belongs to an archived character; bring the character back first.
- `delete` and `moveOut` are allowed, as today. Deleting an archived character, the Library's delete and the summary clean-up need them, and none can bring a character back into existence.
- A read that fails refuses the write. It never opens the guard.

`allowArchived` lets a write through. The guard test holds the list of files that may pass it: `lib/mount-index/database-store.ts` (its doors sit beneath every vault writer, and the archive, restore and rehydrate go beneath them) and `lib/mount-index/svg-blob-conversion.ts`.

**Album saves.** S8.P9 makes the three album writers ask the guard and owns the rule for a store that is disabled or converting: `saveImageToAlbum`, whose store comes from the request, is refused by a disabled store; the user's gallery and a character's own album still take a picture when disabled, and not during a conversion. This spec changes none of that. It adds only the question about the owner, inside the guard those writers then call. `allowDisabled` does not answer it: a character's own album is refused when the character is archived.

**After the guard.** S9.P8 and S9.P9 replace `guardStoreWrite` with the store lease. The lease asks `archivedOwnerOf` and takes `allowArchived` in its request, with the same list of files, so L196 stays closed.

`deriveMountCapabilities(mp, { ownerArchived })` gives the client the same answer, so the store browser greys the controls. The two hand checks (`item-images-route.ts`, `sync/index.ts`) call the shared question.

### 5.10 What is deleted

- `handleGrep`'s and `handleListFiles`' storage branches, `searchFile`, `searchContent`, `walkAndSearch`, `collectFiles`, `collectHeldUploads`.
- The gate and sweep code in every `DE` handler, the second resolver in `blob-handlers.ts`, the five `.includes(` tests, all 12 raw disk calls.
- `lib/documents/operator-doc-http.ts` as a set of error tables; what is left is request shapes and response shapes.
- `DocumentMissingError`; `readOrNotFound`, `answerFileNotFound` and `assertMissingNotUnreachable` as things a caller must remember.
- The hand copy in `mount-points/[id]/folders/route.ts`.
- `parseFrontmatter`.

### 5.11 The five questions

1. **What can change while this runs?** Every act that writes checks what it read: an edit carries the modification time of its read, a create and a copy are create-only, a move refuses a held path. The in-use question and the delete are two steps; `deleteStoredFile` reads the link again before it deletes. A listing is a view of a moving thing: a file that goes before it is read is `missing` and is left out, not an error.
2. **What if a step fails?** Before step 7, nothing has changed and the refusal says so. After step 7 the act has happened: a sweep or a note that fails is logged and the act still answers success, so nobody does it twice.
3. **Who else writes this, and who reads it?** The tools, both Document Mode routes, the store browser's folder route, the Console's save. Quilltap's own writers (history, theme drafts, search and replace, custom tools, vault items) call the core and not the acts, because nobody has acted in a chat. The open-document rows, the Librarian's notes and the search index are the copies.
4. **Where else does this run?** After S4.P18, not in the job child. With no chat (`chatId: null`) an act posts no note. Rows written by earlier versions hold paths as typed: S10.P4 corrects them when they are opened, and S9.P20 gives them a link id.
5. **Zero, two, many, huge, slow?** An empty section, an empty block, an empty folder. Two names for one file. A store with a hundred thousand files: the enumerator streams and yields to the event loop. A drive that does not answer: a file call that hangs cannot be cancelled, and that is left unhandled (§3).

## 6. Phases

Each phase is one change that leaves lint, `npx tsc`, `npm run typecheck:tests`, and the unit and integration suites green. "Test first" is the failing test that is written before the fix. Every phase with flag B gets a CHANGELOG entry that cites its issue. A Need is the phase that must land first. No phase here adds a table or a migration, and none edits `lib/backup/restore/restore.ts`. "Live pass" names the phases with a pass on the scratch instance; each of those passes may be deferred, and then goes under "Waiting on the owner" in the runbook.

### S10.P1 A section edit keeps its lines

- **What:** `replaceHeadingContent` and `parseHeadingTree` in `lib/doc-edit/markdown-parser.ts` (§5.2).
- **Needs:** nothing.
- **Closes:** L186.
- **Test first:** `__tests__/unit/lib/doc-edit/markdown-parser-sections.test.ts`. A replacement with no final newline leaves the next heading a heading, with and without `preserve_subheadings`; a heading on the last line keeps its text; Windows line ends stay; empty text clears the section; a comment line in front matter is not a heading; a longer fence is closed only by its like.
- **Gate:** none new.
- **Docs:** `help/document-editing-tools.md`: the new text is put on lines of its own.
- **Flags:** B.
- **Size:** small. **Risk:** low.

### S10.P2 An updater that refuses a block it cannot read

- **What:** `readFrontmatter`, `FrontmatterUnreadableError`, the updater (§5.2). `handleReadFrontmatter` says that a block is there and cannot be read, with the line, in place of "No frontmatter found". `handleUpdateFrontmatter` refuses and changes nothing. The other callers: `setScenarioDefaultInFolder` (the route answers 409 with the sentence), `markAlerted` with `collectUnalertedMail`, `sync-conversation-summary-titles.ts` (counts an error and goes on). `parseFrontmatter` becomes a wrapper. What a broken block means for the file's policy is settled in §5.2 and owned by S9.P13, which uses this parser.
- **Needs:** nothing.
- **Closes:** L187.
- **Test first:** `__tests__/unit/lib/doc-edit/markdown-parser-frontmatter.test.ts`. One YAML error, a duplicate key, prose between two rules, and a block that never ends each make the updater throw, with and without `replaceAll`. `__tests__/unit/lib/post-office/mailbox-unreadable-letter.test.ts`: such a letter is not announced and its text is unchanged after a turn.
- **Gate:** none yet; S10.P21 starts the ratchet.
- **Docs:** `help/document-editing-tools.md`; `document-stores.md`.
- **Flags:** B.
- **Size:** small. **Risk:** medium.
- Private findings: see `.claude/plans/`.

### S10.P3 A new document is made in one step

- **What:** the `save-output` action calls `createDocument(resolved, content)`. If the path is taken and the person chose to overwrite, it then calls `writeDocument` with the modification time of a fresh read. `createHistoryDocument` and the filing step in `lib/pascal/file-effects.ts` do the same; a taken name there draws another.
- **Needs:** nothing.
- **Closes:** L197.
- **Test first:** `__tests__/integration/lib/documents/create-in-one-step.integration.test.ts`. A write that fails leaves nothing at the path and a second save works; a file that takes the name between the check and the write is kept.
- **Gate:** `core-chokepoint.test.ts` fails on a function outside the core that calls both `ensureDocument(` and `writeDocument(`.
- **Docs:** `document-stores.md`.
- **Flags:** B.
- **Size:** small. **Risk:** low.

### S10.P4 One document, one open row

- **What:** `recordedPathOf(resolved)` in `lib/documents/core/recorded-path.ts` answers the store's own spelling of the path: the link's `relativePath` in a database store; the disk's spelling in a folder store when it differs only by `foldDiskPath`; otherwise the canonical path. A path through a symbolic link stays the path that was opened. `handleOpenDocument` and both open routes record it and answer it. Before the row is written, a row of this chat for the same document under another spelling is given that path (`giveRowPlace`), so older rows need no migration. `resolveOpenDocTarget` compares canonical, folded paths.
- **Needs:** nothing.
- **Closes:** L188.
- **Test first:** `__tests__/integration/lib/documents/open-document-one-row.integration.test.ts`. Opening `notes/plan.md` and `./Notes/plan.md` in a database store gives one row under the store's spelling; an old row is moved, not doubled; `doc_focus` finds it by either spelling; a rename follows it.
- **Gate:** `core-chokepoint.test.ts` fails when `chatDocuments.openDocument(` is called in a file that does not use `recordedPathOf`.
- **Docs:** `document-stores.md`.
- **Flags:** B.
- **Size:** medium. **Risk:** medium.

### S10.P5 Listing and searching match paths by the store's rules

- **What:** `listDatabaseFiles` takes `recursive`. `handleGrep` canonicalises `path` once and asks `sameStorePath` or `isInsideStoreFolder` in the database branch, in the walk and for held uploads.
- **Needs:** nothing.
- **Closes:** L189, L190.
- **Test first:** `__tests__/integration/lib/documents/list-and-search-paths.integration.test.ts`, each case over a database store and a folder store. `recursive: false` lists one level; `lore`, `./Lore` and `/Lore` find what is in `Lore/` or are refused in the same words; `Notes` does not search `Notes-archive/`; a path to one file searches that file.
- **Gate:** the same table of cases runs on both kinds of store; S10.P13 keeps it.
- **Docs:** `help/document-editing-tools.md`.
- **Flags:** B.
- **Size:** small. **Risk:** low.

### S10.P6 Listing and searching say what they could not read

- **What:** the two walks collect `UnreadPlace`s (§5.4) in place of the empty `catch` blocks, and go on after a folder that cannot be read. `assertStoreFolderReachable` is asked before a walk. Both tools print and return `unread`; one named store that is away is a failure.
- **Needs:** nothing.
- **Closes:** L191, L192.
- **Test first:** new cases in `__tests__/integration/lib/mount-index/store-folder-away.integration.test.ts`: with the folder away, neither tool says there is nothing. `__tests__/integration/lib/documents/unreadable-subfolder.integration.test.ts`: with one folder unreadable, what comes after it in order is still listed and searched, and the folder is named; a folder the character may not know of is not named.
- **Gate:** a new case in `core-chokepoint.test.ts`: no empty `catch` in `DE/text-handlers.ts`.
- **Docs:** `help/document-editing-tools.md`; `document-stores.md`.
- **Flags:** B.
- **Size:** small. **Risk:** low.

### S10.P7 A file that is not UTF-8 says so

- **What:** `readMountFile` sets `notUtf8: true` on a text answer whose bytes do not decode (`isValidUtf8`). The JSON `PUT` of a store file refuses text that contains the replacement character when the file there is not valid UTF-8; bytes sent as base64 or as an upload are always taken. The Library's document viewer (`web/src/app/surfaces/library/document-viewer.ts`) says that some characters could not be read. `quilltap stores read --json` gives such a file as binary, with its bytes.
- **Needs:** nothing. Three phases edit the same functions of `packages/quilltap/lib/docs-commands.js` (`readRaw`, `readRendered`, `handleRead`): S16.P1 owns the path rules, S9.P4 takes a document's own text before its extracted text, and this phase changes one line of `readRaw`. Each keeps the others' change, in any order.
- **Closes:** L195.
- **Test first:** new cases in `__tests__/integration/lib/documents/not-utf8-files.integration.test.ts`: the read is flagged; reading and putting back with `force` changes nothing on disk. A CLI test beside the existing `stores read` tests, and a case in `document-viewer.spec.ts`.
- **Gate:** none new.
- **Docs:** API.md through its generator; `packages/quilltap/README.md`; `help/mount-points.md`.
- **Flags:** B W C.
- **Size:** small. **Risk:** low. **Live pass:** yes; it may be deferred.

### S10.P8 An archived vault takes nothing new

- **What:** §5.9. `guardStoreWrite` and `guardStoreWriteById` become asynchronous throughout, ask about an archived owner, and are awaited by their callers. The album writers' call of the guard, and the rule for a disabled store, are S8.P9's. The album routes answer the refusal through `fileOpFailure` (409), and `keep_image` as a tool error.
- **Needs:** S8.P9 (the album writers ask the guard). The reader this phase uses for the owner already throws on a failed read. S9.P8 and S9.P9 come after it and carry the question into the lease.
- **Closes:** L196.
- **Test first:** `__tests__/integration/lib/mount-index/archived-vault-writes.integration.test.ts`. Saving a picture into an archived character's vault from a chat, from a message and from the character's album is refused with 409; so are a document write, an upload, a new folder and a move in; a delete works; archiving, the prune, a rehydrate and a restore work; a failed owner read refuses.
- **Gate:** `store-write-guard-chokepoint.test.ts`: a list holds `allowArchived: true`; no route passes it; a call of the guard that is not awaited fails.
- **Docs:** `document-stores.md`, `characters.md`; `help/character-management.md`.
- **Flags:** B.
- **Size:** medium. **Risk:** medium.

### S10.P9 An error names only tools the model has

- **What:** §5.8. `toolHint` at every site in `DE` that names another tool, `advice` on `PathResolutionError`, `offer` in `DocEditToolContext`. A handler may still name its own tool.
- **Needs:** nothing. S12.P31's tool context takes `offer` over when it lands.
- **Closes:** L194.
- **Test first:** new cases in `__tests__/unit/lib/tools/handlers/doc-edit-handler-offered-advice.test.ts`: with an offer that leaves out `doc_list_files`, neither the resolver's error nor `doc_open_document`'s names it; with the research kit on, both name `list_documents`; a person on a route is told of no tool.
- **Gate:** `doc-edit-offered-tool-names-guard.test.ts` covers every built-in tool name: one in a string outside `toolHint`, `firstToolHint`, `advice` or its own handler fails.
- **Docs:** `tools-and-consoles.md`.
- **Flags:** B.
- **Size:** small. **Risk:** low.

### S10.P10 The gates move below the tools

- **What:** `lib/documents/access/` (§5.5), by moving code. `DE/shared.ts` re-exports what moved until S10.P24. The importers outside `DE` (`lib/research/documents.ts`, `lib/chat/context/doc-references-section.ts`, `self-inventory/builders.ts`, `project-info-handler.ts`, `edit-custom-tool-handler.ts`, `lib/pascal/llm-research.ts`, `lib/tools/operator-form/resolve.ts`) import the new home.
- **Needs:** S10.P9.
- **Closes:** nothing.
- **Gate:** the layering baseline loses the `lib/research/documents.ts` → `DE/shared.ts` entry.
- **Docs:** `document-stores.md`, `characters.md` (the paths they name).
- **Flags:** n.
- **Size:** medium. **Risk:** low.

### S10.P11 One question for what a character may see

- **What:** `characterViewOf` (§5.5). `characterReadRuleFor`, `policyLinkFor`, `documentHiddenFromCharacters` and the filter in `searchDocumentChunks` become calls to it, one at a time. The view asks `policyAt` for the file's policy and reads neither the row nor the disk itself.
- **Needs:** S10.P10; S9.P14 (`policyAt`, which closes a file whose policy could not be read); S1.P17 (reach says what it could not read, and a character may not see it).
- **Closes:** nothing.
- **Test first:** `__tests__/integration/lib/documents/character-view.integration.test.ts`: one table of files (closed, read-only, closed on disk since the scan, not indexed, behind a link, under `Disguises/`, a policy that cannot be read) asked through a listing, a read, a write, a note and a semantic search, on both kinds of store. The answers agree.
- **Gate:** a new `character-view-chokepoint.test.ts`: `allowCharacterRead` and `allowCharacterWrite` are read only in `lib/mount-index/file-policy.ts`, the links repository, the policy module and the transfer code, and `policyAt` is not asked beside the view for a character's question. S9's `document-policy-door.test.ts` holds who makes the flags; this one holds who reads them.
- **Docs:** `document-stores.md`.
- **Flags:** !. A mistake here shows a closed file.
- **Size:** medium. **Risk:** high.
- Private findings: see `.claude/plans/`.

### S10.P12 "Missing" is established

- **What:** `lookAtDocument` (§5.3) and its callers: the 20 call lines of `readDocument` and `readDocumentForEdit` outside the core. Among them: `openDocumentFile` and `readDocumentResponse` (an unreachable store is 423, a disabled one 423 and says so, and a failed read 503 `READ_FAILED`); `handleWriteFile`'s first read (a file that cannot be read is refused, not taken for a new one); `readHistoryDocument`, which only moves onto `lookAtDocument`, since S1.P6 already made it tell a failed read from an absent file; `readFromDisk` in the research kit. `doc_read_file` reports `truncated` truly and applies `offset` and `limit` to the lines of a JSON file's text.
- **Needs:** S10.P6; S1.P6; S5.P8 (423 as a refusal, and the one mapping); S8.P29 (the document core stands on the volume and on `lookAt`).
- **Closes:** nothing in the ledger; two candidates in §4.
- **Test first:** `__tests__/unit/lib/documents/look-at-document.test.ts`, one case per status; `store-folder-away` cases for both Document Mode reads.
- **Gate:** `core-chokepoint.test.ts` bans `assertMissingNotUnreachable`, `pictureWithoutText` and a comparison with `'ENOENT'` in the core's callers.
- **Docs:** `document-stores.md`; API.md through its generator.
- **Flags:** B.
- **Size:** medium. **Risk:** medium.

### S10.P13 One enumerator

- **What:** `enumerateStore` and `searchText` (§5.4). `handleListFiles` and `handleGrep` become reach, a loop and formatting. A `mount_point` that names no reachable store gives the words a read gives. Matches are counted after the view has spoken.
- **Needs:** S10.P5, S10.P6, S10.P11, S10.P12; S1.P17 (reach says what it could not read); S8.P27 (the store interface's `list`); S13.P22 (the text-less listing under it). S13.P26 then puts a limit on what `doc_list_files` prints.
- **Closes:** nothing in the ledger; three candidates in §4.
- **Test first:** `__tests__/integration/lib/documents/enumerate-store.integration.test.ts`: the table of S10.P5 and S10.P6, plus `pattern`, held uploads and links, on both kinds of store with one set of expected answers.
- **Gate:** `core-chokepoint.test.ts` bans every `fs.` call and `listDatabaseFiles`, `listDatabaseBlobTexts` and `docMountDocuments.` in `DE`, with an allowlist of the folder handlers that S10.P19 empties.
- **Docs:** `document-stores.md`; `help/document-editing-tools.md`.
- **Flags:** B.
- **Size:** large. **Risk:** medium. **Live pass:** yes; it may be deferred.

### S10.P14 The other listings use it

- **What:** `doc_list_blobs` lists through the enumerator. The research kit keeps its one SQL scan for candidates and takes the view and `unread` from the shared code: `find_documents` and `list_documents` say which files they could not read and when the limit of 400 disk reads cut a search short.
- **Needs:** S10.P13.
- **Closes:** nothing.
- **Test first:** new cases in `lib/research/__tests__/documents.test.ts`: an unreadable file and a reached limit are both said.
- **Gate:** the ban of S10.P13 covers `lib/research/`.
- **Docs:** `tools-and-consoles.md`.
- **Flags:** B.
- **Size:** small. **Risk:** low.

### S10.P15 The acts, starting with delete

- **What:** `lib/services/document-acts/` with the pipeline, the refusals, the two mappings and `deleteDoc` (§5.6, §5.7). `handleDeleteFile`, `handleDeleteBlob` and both `delete-document` actions call it. The two actions take `dissociate`. In the client, `requestStoredFolderDelete`'s exchange becomes one `requestDeleteWithUses`, which `chat-documents.ts` and `standalone-document-view.ts` use. `announce.ts` names who did it. If S12.P32 is in, the acts map onto its `ToolOutcome`.
- **Needs:** S10.P8 (the refusal for an archived vault), S10.P10, S10.P12; S1.P2 (a failed read of the uses throws); S4.P18 (a room's turn runs in the server process, S4.P17, and the job child refuses document writes); S5.P8 (refusals and their statuses); S6.P3 (which messages use a file, read from the messages); S8.P29 (the core on the volume); S9.P21 (the delete's sweep goes by link id); S12.P1 (a call the schema refuses does not run); S13.P4 (the same question asked without reading every chat).
- **Closes:** L193.
- **Test first:** `__tests__/integration/lib/documents/delete-document-in-use.integration.test.ts`. A portrait is refused to `doc_delete_file` and `doc_delete_blob`, and nothing changes; the character's own album copy goes and its uses are cleared; Document Mode refuses an attached text file with its uses and deletes it with `dissociate`; a file nobody uses goes as before; a failed read of the uses refuses. Specs for both client surfaces.
- **Gate:** a new `__tests__/unit/lib/documents/document-acts-chokepoint.test.ts`: `deleteDocument(`, `beforeDocumentDelete(` and `postLibrarianDeleteAnnouncement(` are called only in the acts and a listed set of Quilltap's own writers. The baseline of files that still call the other verbs' pieces only shrinks.
- **Docs:** `document-stores.md`; API.md through its generator; `help/document-editing-tools.md`, `help/keep-image-tools.md`.
- **Flags:** B W.
- **Size:** large. **Risk:** medium. **Live pass:** yes; it may be deferred.

### S10.P16 Move, rename and copy

- **What:** `moveDoc`, `renameDoc`, `copyDoc`. `handleMoveFile`, `handleCopyFile` and both `rename-document` actions call them. The tool's note and the person's note keep their own words.
- **Needs:** S10.P15; S8.P29; S9.P21 (open documents follow by link id, so the act is written once, over that).
- **Closes:** nothing.
- **Test first:** `__tests__/integration/lib/documents/document-acts-contract.integration.test.ts` starts here: each verb × each actor × each kind of store, with the refusal expected for a closed source, a missing source, a taken destination, a store that is away and a disabled store.
- **Gate:** `renameDocument(`, `openDocumentsBeforeMove(`, `sweepChatDocumentsAfterMove(` and the move, rename and copy notes join the acts gate, each under the name S9.P21 left it.
- **Docs:** `document-stores.md`.
- **Flags:** B: a few refusals change their words.
- **Size:** medium. **Risk:** medium.

### S10.P17 Write and edit

- **What:** `writeDoc` and `editDoc`. `handleWriteFile`, `handleStrReplace`, `handleInsertText`, `handleUpdateHeading`, `handleUpdateFrontmatter`, both `write-document` actions and `save-output` call them. `changed` carries the current text, and the route answers it as 409 `CHANGED_ELSEWHERE` with that text. Both Document Mode clients already show a conflict in the pane and read the newer text again; they keep doing so, and the check in this phase is that neither loses it. The Library opens text through Document Mode, and the custom tools editor saves through the store file `PUT`, which is S8.P28's.
- **Needs:** S10.P2, S10.P3, S10.P16; S5.P22 (`ChangedElsewhereError`, for the route's body); S8.P29.
- **Closes:** nothing.
- **Test first:** the contract test gains the write verbs. A document saved by somebody else between the read and the write is kept, for each of the five editing tools and both routes, and a refused save answers the newer text.
- **Gate:** `writeDocument(`, `createDocument(`, `ensureDocument(` and the write and save notes join the acts gate.
- **Docs:** `document-stores.md`; `help/document-editing-tools.md` where a refusal's words change.
- **Flags:** B !. A mistake loses a person's text.
- **Size:** large. **Risk:** high. **Live pass:** yes; it may be deferred.

### S10.P18 Open and close

- **What:** `openDoc`, `closeDoc`. `handleOpenDocument`, both `open-document` actions and `close-document` call them. The act owns the row, the chat's mode and the note. A new blank document picks its place in one function; the tool's name for it becomes the person's ("Untitled Document.md", then a number) in place of a random id.
- **Needs:** S10.P4, S10.P17.
- **Closes:** nothing.
- **Test first:** the contract test gains the open verb, an unreachable store and a taken name included.
- **Gate:** `chatDocuments.openDocument(` and the open note join the acts gate.
- **Docs:** `document-stores.md`; `help/document-editing-tools.md`.
- **Flags:** B.
- **Size:** medium. **Risk:** medium.
- Private findings: see `.claude/plans/`.

### S10.P19 Folders

- **What:** `makeFolder`, `deleteFolderAct`, `moveFolderAct` over `lib/mount-index/folder-ops.ts` for both kinds of store. The three folder handlers and `mount-points/[id]/folders/route.ts` call them. `folder-ops.createFolder` answers whether it made anything; a folder that was there is said to be there and is not announced. The legacy project directory gets its three operations in `lib/doc-edit/`, beside `moveResolvedFolder`.
- **Needs:** S10.P13 (whose allowlist this phase empties), S10.P16; S8.P27 (folders in the volumes).
- **Closes:** nothing in the ledger; one candidate in §4.
- **Test first:** the contract test gains the folder verbs. An existing folder is not announced; "not empty", "not found" and "that is a file" are told apart with the store's messages changed to nonsense.
- **Gate:** the `fs.` allowlist of S10.P13 becomes empty; `createDatabaseFolder(`, `deleteDatabaseFolder(` and `moveDatabaseFolder(` are called only in `lib/mount-index/`; no `.includes(` on an error's message in `DE`, the acts and `lib/documents/`.
- **Docs:** `document-stores.md`.
- **Flags:** B.
- **Size:** medium. **Risk:** medium.

### S10.P20 The blob tools

- **What:** `writeBlobDoc`, and `resolveBlobMountPointForRead`, `resolveBlobMountPointForWrite`, `blobGates` and `blobsOpenToCaller` replaced by the shared resolver and the view. A blob path resolves like any other.
- **Needs:** S10.P14, S10.P17; S8.P18 (the tools ask `lookAt`, one answer for an entry and its target).
- **Closes:** nothing.
- **Test first:** the contract test gains the blob verbs. The existing cases in `doc-blob-and-open-guards.test.ts` pass unchanged.
- **Gate:** `getAccessibleMountPoints(` is called only in `lib/documents/access/`, the resolver and the listing tools.
- **Docs:** `document-stores.md`.
- **Flags:** n.
- **Size:** medium. **Risk:** medium.

### S10.P21 Front matter: stores, mail and history

- **What:** the callers in `lib/mount-index/`, `lib/post-office/`, `lib/history/`, `lib/file-storage/`, `lib/startup/`, `lib/doc-edit/` and `lib/photos/` move to `readFrontmatter` and say what an unreadable block means for them. A reader that shows text treats it as no properties and logs once. A reader that decides a write or a delete stops. No reader decides a file's policy here: a broken block that shows a closing policy line closes the file with a warning, and so does a block that never ends, by the rule of §5.2 that S9.P13 put in `document-policy.ts`, which is therefore off this list.
- **Needs:** S10.P2; S9.P13.
- **Closes:** nothing.
- **Test first:** one case per caller that decides something, with a block that does not parse and with one that never ends.
- **Gate:** a new `frontmatter-chokepoint.test.ts` with the files that still import `parseFrontmatter`; the list only shrinks.
- **Docs:** `document-stores.md`.
- **Flags:** B.
- **Size:** medium. **Risk:** low.
- Private findings: see `.claude/plans/`.

### S10.P22 Front matter: characters, items and the rest

- **What:** the callers in `lib/characters/`, `lib/subprompts/`, `lib/wardrobe/`, `lib/atlas/`, `lib/disguises/`, `lib/chat/`, `lib/memory/`, `lib/services/`, `lib/backup/`, `lib/search-replace/`, `lib/background-jobs/` and `DE`. Then `parseFrontmatter` is deleted.
- **Needs:** S10.P21; S2.P16 and S2.P17 (a record writer keeps front matter it does not own). The caller in `lib/background-jobs/` is the dispatcher's, which S4.P19 deletes; the one in `lib/backup/` is `restore/uuid-remap.ts`, and the restore's order does not change.
- **Closes:** nothing.
- **Test first:** as S10.P21.
- **Gate:** the list is empty, and the gate forbids the name.
- **Docs:** `item-families.md`.
- **Flags:** B.
- **Size:** medium. **Risk:** medium.

### S10.P23 Names go out through the outward door

- **What:** the tool results that name another character take `OutwardName`, the branded type that S7.P29 makes in `lib/characters/outward/`, and so does the Librarian's origin in `announce.ts`. No second type is made here. The announcer's audience and roster are S7.P7's, the names in Staff rows are S7.P29's and S7.P30's, and the disguise ledger that throws S1.P8's.
- **Needs:** S10.P15; S1.P8; S7.P29; S7.P30.
- **Closes:** nothing.
- **Test first:** `__tests__/unit/lib/tools/handlers/outward-names-in-results.test.ts`: a tool result that names a disguised character uses the disguise, one case for each handler that names another.
- **Gate:** `__tests__/unit/lib/disguises/chokepoints.test.ts` fails on `character.name` in `lib/services/announcer/`, `lib/tools/handlers/` and `lib/chat/context/`, against a baseline that only shrinks. Each entry says why it is allowed.
- **Docs:** `characters.md`.
- **Flags:** B.
- **Size:** small. **Risk:** low.

### S10.P24 What the acts replaced goes

- **What:** §5.10's leftovers: the re-exports in `DE/shared.ts`, the error tables of `operator-doc-http.ts`, `DocumentMissingError`, and any option S4 left without a caller. What S12.P32 left of the error classes that `doc-edit-handler.ts` maps goes too.
- **Needs:** S10.P15, S10.P16, S10.P17, S10.P18, S10.P19, S10.P20, S10.P22; S4.P20 (its deletions have landed).
- **Closes:** nothing.
- **Gate:** the acts gate's baseline is empty. The layering baseline loses the `operator-doc-http.ts` entry. `core-chokepoint.test.ts` lists the acts as the only callers of the core's verbs, beside the named set of Quilltap's own writers.
- **Docs:** `document-stores.md`'s section on the core is rewritten around the acts; `tools-and-consoles.md`; the "Doors" examples in `fault-classes.md`.
- **Flags:** n.
- **Size:** small. **Risk:** low.

### S10.P25 Files moved into and out of a project

- **What:** `add-file` and `remove-file` (`server/routes/v1/projects/[id]/actions/files.ts`) keep the request and the answer. The rest moves to `lib/projects/project-files.ts` as `takeFileIntoProject` and `takeFileOutOfProject`: which store is the project's, which stores may give a file up, the move, and the subject taken off the link. A refusal is a `DomainError` with today's status, sentence and code. Nobody has acted in a chat, so this is not an act: it posts no note and moves through the store interface. If the subject cannot be taken off after the move, asking again finishes the job, because a file that is no longer in the project's store only loses its subject.
- **Needs:** S5.P8 (the base for refusals); S8.P31 (the route no longer asks what kind of store it has). It runs after S10.P19 and before S5.P13.
- **Closes:** nothing. S5's table of operations (S5 §5.10) gives this one to S10.
- **Test first:** the route's existing tests pass unchanged. New: a subject write that fails after the move, then a second request, leaves the file in Quilltap Uploads and unfiled.
- **Gate:** S5's `thin-routes.json` loses this file's `repoWrites`.
- **Docs:** `document-stores.md`.
- **Flags:** n.
- **Size:** small. **Risk:** low.

### S10.P26 Cases left by S10.P1

Flags: B. Closes L311, L312. Needs S10.P1.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L311** (a fault; its test fails first, and it gets an issue). From S10.P1. In lib/doc-edit/markdown-parser.ts, parseHeadingTree matches /^(#{1,6})\s+(.+)$/ against the raw first line, so a file that starts with a byte order mark and has no front matter loses its first heading: doc_read_heading and doc_update_heading say it is not found. When that heading is of the same or a higher level than what follows, section ranges are otherwise unaffected. Leave the mark (byteOrderMarkOf) out of the match, and of the fence test, on line 0 only, and keep every offset that of the content as given, so replaceHeadingContent keeps the mark. Failing test first, in __tests__/unit/lib/doc-edit/markdown-parser-sections.test.ts: with '\uFEFF# Quay\nThe tide is out.\n# Lamps\n', headingsOf gives Quay and Lamps, and replacing the text under Quay changes only that text and keeps the mark; the same with Windows line ends, and with a code fence as the first line.

2. **L312** (a fault; its test fails first, and it gets an issue). From S10.P1. In lib/mount-index/chunker.ts, chunkDocument finds headings with its own HEADING_RE, line by line. A '#' line in a code fence, or a YAML comment in front matter, becomes headingContext, which the search tool shows as 'Section:' and the knowledge injector puts in its teaser. Front matter does reach it: reindexDatabaseDocument (lib/doc-edit/reindex-file.ts) passes the raw text of a document in a database-backed store (a folder store's Markdown is converted first, which strips front matter and heading marks). The pattern also misses every heading line that ends in a carriage return, and one after a byte order mark. Take the headings from the one parser, parseHeadingTree in lib/doc-edit/markdown-parser.ts, by line or offset, for both the one-chunk branch and the long branch, and delete HEADING_RE; check the layer map allows the import, or move the heading parser to where both may import it. Chunk text and boundaries stay as they are. Do it after or with the byte order mark fix in parseHeadingTree. Failing tests first, in __tests__/unit/lib/mount-index/chunker.test.ts: a short and a long document with '# Real' followed by a fenced block holding '# not a heading' keep 'Real'; a front matter comment is not a heading; a heading in a text with Windows line ends is found. Say in the commit that stored chunks get the right heading when their file is next indexed.

3. From S10.P1. In help/document-editing-tools.md, the troubleshooting section on a file that starts with a '---' line covers only doc_read_frontmatter and doc_update_frontmatter. Since S10.P1, parseHeadingTree skips the whole block even when it cannot be read, so doc_read_heading and doc_update_heading do not find a heading between a '---' line at the top of the page and the next '---' line. Add a sentence there that says so, and that putting another line above the first '---' line makes such headings findable again. Say also that when the block has no closing line, headings are still found. Plain voice; no code change. No failing test is needed; check the sentence against the 'unreadable' and 'unclosed' cases of parseHeadingTree.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S10.P27 Cases left by S10.P2, S10.P1

Flags: B. Closes L367, L368, L369. Needs S10.P2, S10.P1.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L367** (a fault; its test fails first, and it gets an issue). From S10.P2. In formatLetterHeading (lib/post-office/instructions.ts), when letter.brokenFrontmatter is set, print a neutral note such as " (its header cannot be read)" in place of the announced or newly arrived label. In lib/tools/handlers/read-mail-handler.ts, stop logging markedAlerted: true for a letter that markAlerted left alone (have markAlerted return whether it wrote, or test letter.brokenFrontmatter). Add a few words to the list_mail text in help/post-office.md. Test that must fail first, in __tests__/unit/lib/post-office/mailbox-unreadable-letter.test.ts: the heading of a letter with a broken block, before and after read_mail, says neither "newly arrived" nor "already announced", and says the header cannot be read.

2. **L368** (a fault; its test fails first, and it gets an issue). From S10.P1. In findHeadingSection (lib/doc-edit/markdown-parser.ts), look for a heading line inside the leading block that matches the searched text (and the level, if given), when readFrontmatter(content) is `unreadable` or `block`. (1) `unreadable` and there is such a line: throw in place of returning a later match or the plain not-found; say that the heading is inside a block read as front matter, include describeBrokenFrontmatter(read), and advise putting another line above the first `---`. (2) `block` (it parses, so the `#` line may be a real YAML comment): a later match is still returned as today; only when nothing matches after the block does the not-found error add that a line with this text is inside the block read as front matter, with the same advice. Keep the decision that such blocks have no headings in parseHeadingTree. Correct the S10.P1 entry of section 9 of docs/developer/features/refactor-5-1-document-acts.md, which says the heading is not found and "nothing is changed". Tests that must fail first, in __tests__/unit/lib/doc-edit/markdown-parser-sections.test.ts: a page starting with `---` that has the same heading before and after the second `---`, with prose between the rules, is refused, not answered with the later section; a heading found only inside an unreadable block gives the explanation, not the bare not-found; the same for a block holding only headings and for one holding a heading and a `Name: value` line. A test that must stay green: real front matter with a comment that matches a later heading still answers the later section.

3. **L369** (a fault; its test fails first, and it gets an issue). From S10.P1. In handleInsertText (lib/tools/handlers/doc-edit/text-handlers.ts): for position.at 'end', put the file's own line end before the text when the content is not empty, does not end in a line end, and the text does not start with one; for 'start', put one after the text when the content is not empty and the text does not end in one. At 'start', also decide and test what happens in a file that begins with a byte order mark or a front matter block. Use the line-end rule of replaceHeadingContent, exported from lib/doc-edit/markdown-parser.ts, not a copy. Leave `before` and `after` anchors literal, since they may be mid-line, and keep the reported line_number on the inserted text. Say so in the description in lib/tools/doc-insert-text-tool.ts and in help/document-editing-tools.md, with the advice to use an `after` anchor to continue the last line. Tests that must fail first (new handler test under __tests__/unit/lib/tools/handlers/): inserting `## Next` at the end of a file whose last line has no line end leaves both lines whole, with Unix and with Windows line ends; inserting at the start text with no final line end leaves the old first line whole; an empty file, and text that already has its line end, gain nothing extra.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S10.P28 Cases left by S10.P26

Flags: B. Closes L393, L394. Needs S10.P26.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L393** (a fault; its test fails first, and it gets an issue). From S10.P26. In lib/mount-index/chunker.ts, chunkStoreFile knows the file's name but calls chunkDocument, which runs parseHeadingTree on any text, so a `# comment` in a .py, .sh, .yaml, .toml, .ini or .conf file becomes headingContext. Search shows that as 'Section:' and buildPointerTeaser (lib/chat/context/knowledge-injector.ts) puts it in a character's notes. Add a chunkDocument option that says whether the text has Markdown headings, and have chunkStoreFile set it from the name: yes for Markdown (textFileTypeFor in lib/mount-index/text-file-types.ts answers 'markdown') and for plain .txt, no for other text kinds. Decide and record what extracted PDF and DOCX text gets. Callers that pass Markdown without a file name (help pages, picture records, lib/photos/chunk-extracted-text.ts) keep headings. When headings are off, do not call parseHeadingTree, which also saves the YAML parse of a large multi-document YAML file. Test first in __tests__/unit/lib/mount-index/chunker.test.ts: chunkStoreFile of a .py, .sh, .yaml and .toml text with `#` comments, short and long, gives headingContext null in every chunk; .md and .txt keep theirs; chunk text and boundaries do not change. Update the parseHeadingTree paragraph in docs/developer/rules/document-stores.md, and say in the changelog that stored passages are corrected when their file is next indexed.

2. **L394** (a fault; its test fails first, and it gets an issue). From S10.P26. In lib/mount-index/chunker.ts, PARAGRAPH_BREAK is /\n{2,}/g, so a text with Windows line ends has no paragraph break. Over the chunk limit it goes through breakOversizedBlock as one paragraph, is cut at sentences or words, and assemblePieces joins the pieces with spaces, so passages lose their line breaks and do not end at paragraphs. Make the pattern accept a line end of either kind (for example /(?:\r?\n){2,}/g), keeping offsets those of the text as given, because headingAt compares them with parseHeadingTree's. Test first in __tests__/unit/lib/mount-index/chunker.test.ts: a long text of several paragraphs and headings with Windows line ends gives the same number of chunks, the same boundaries and the same headingContext as its Unix form, apart from the line ends inside a paragraph; Unix output does not change. Correct step 4 of chunkDocument's comment, which describes the present behaviour, and any existing test that expects it. Say in the changelog that stored passages change when their file is next indexed.

3. From S10.P26. convertMarkdownToText (lib/mount-index/converters/markdown-converter.ts) has no caller beyond the re-export in converters/index.ts and its own test. The same is true of convertTxtToText (txt-converter.ts), and convertPdfToText and convertDocxToText have no caller at all; everything goes through convertBufferToPlainText or the buffer converters. Check once more for callers, then delete markdown-converter.ts and txt-converter.ts with their tests, the two path functions in pdf-converter.ts and docx-converter.ts, and the four re-exports. Keep convertPdfBufferToText, convertDocxBufferToText and docx-html.ts. Take the converter files that no longer touch the disk off the list in __tests__/unit/lib/fs-boundary-chokepoint.test.ts. No remaining row names these files.

4. From S10.P26. Do not add a chunker version or re-slice every page: that would embed the whole help set again on every instance to correct one section. Instead, make a small, true wording improvement to help/character-subprompts.md (for example in 'What the character receives', beside the sample block). Its contentHash then changes, and the next start's syncHelpDocs (lib/help/help-doc-sync.ts) slices and embeds that page again. First check whether another commit since rel/5.0.6 has already changed the page; if so, record this as settled. Add one sentence to the S10.P26 entry in section 9 of docs/developer/features/refactor-5-1-document-acts.md: help pages are sliced again only when their text changes, `stores reindex --force` does not reach them, and this was the only page affected. No failing test is needed.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S10.P29 Cases left by S10.P26

Flags: B. Closes L403. Needs S10.P26.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L403** (a fault; its test fails first, and it gets an issue). From S10.P26. readScenarioFileFields (lib/characters/vault/parsers.ts) and parseWardrobeItemFile (lib/wardrobe/vault-parsers.ts) look for the title with /^#\s+(.+)$/ on lines split at '\n'. A line that ends in '\r' never matches, nor does a first line with a byte order mark (this second case only affects scenarios, because a garment needs front matter for its `types`). The title then falls back to the file name and the heading line stays in the body. The pattern also takes a `# comment` in a code block for the title. In both parsers, when front matter gives no title, take the first level 1 heading from parseHeadingTree(content) (lib/doc-edit/markdown-parser.ts), and take the body from its contentStart. Keep the rest: front matter wins, text before the heading is dropped, the file name is the last resort, and the empty-body and no-title answers stay. Check what isScenarioItemDocument now answers for a file with Windows line ends that holds only a heading: it becomes 'empty-body', as with Unix line ends, so a scenario save no longer sweeps it. Tests that must fail first, beside the existing vault parser tests: parseScenarioFile with Windows line ends, with a byte order mark and with a `#` line in a code block before the heading; parseWardrobeItemFile with Windows line ends and with the code block. Each gives the same title and body as the plain form, apart from the line ends inside the body. Then empty the baseline in __tests__/unit/lib/doc-edit/heading-parser-fence.test.ts, and name the ledger number in the last bullet of the S10.P26 entry in section 9 of refactor-5-1-document-acts.md.

2. From S10.P26. In __tests__/unit/lib/doc-edit/heading-parser-fence.test.ts, `find` only sees `\s+(` or `\s*(` after the hashes, so `/^# (.+)$/`, `/^#[ \t]+(.+)$/` and `/^#\s(.+)$/` pass, although docs/developer/rules/document-stores.md says the fence fails on any new file with a heading pattern of its own. Widen the separator to (?:\\s|\[[^\]]*\]| )(?:[+*]|\{\d,?\d?\})?\( and add the three forms to `catches`; each must fail there before `find` is changed. Consider also a pattern that allows leading white space (`^\s*#`), which the widened form still misses: cover it, or narrow the sentence in document-stores.md to what the fence sees. The three `passes` cases must still pass. The widened pattern was run over lib/ and server/ and finds the same four files, once each, so the allowed list and the baseline do not change. If the row for S10.P29 item 1 lands with or before this, the baseline is empty instead.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S10.P30 Cases left by S10.P27

Flags: none. Needs S10.P27.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S10.P27. In headingInsideFirstBlock (lib/doc-edit/markdown-parser.ts), both kinds of block get the advice "put another line above the first `---` line". For a block that can be read and holds properties, doc_insert_text at 'start' puts the text below the block, so the advice cannot be followed that way. For that case only, add a few words: use doc_insert_text with a `before` anchor that takes in the first `---` line and the line after it. Name the tool only as S10.P9's rule allows (an error names only tools the model has); otherwise describe the way without the tool's name. Say the same in help/document-editing-tools.md, under "A tool says the front matter cannot be read". Test in __tests__/unit/lib/doc-edit/markdown-parser-sections.test.ts: a heading found only inside a readable block with properties gets the added words, and one inside an unreadable block keeps the present advice. A handler test shows that the advised `before` anchor puts the line above the block and that the heading is then found.

2. From S10.P27. In docInsertTextPositionSchema (lib/tools/doc-insert-text-tool.ts), the text for `at` says "in Markdown, below any front matter". insertAtEdge goes below only a block that parses and holds properties; text goes above an empty block or one that cannot be read. Reword it at about the same length, for example "in Markdown, below any front matter properties", and keep the total schema size under its ceiling (the tool-budget suite). Check the wording against what S9.P13 decides for broken blocks if that row has landed by then. No behaviour changes.

3. From S10.P27. withLineEndsOf (lib/doc-edit/markdown-parser.ts) turns line ends into Windows ones when the file's first line ends that way, and otherwise leaves the text as given, so text with Windows line ends put into a Unix file keeps them. Correct the sentences that say more: "The text also takes the file's line ends" in the doc_insert_text entry of docs/CHANGELOG.md, the matching bullet under S10.P27 in section 9 of docs/developer/features/refactor-5-1-document-acts.md, and the comments of withTextOnLinesOfItsOwn and replaceHeadingContent. Say that the text takes Windows line ends in a file that has them. No behaviour changes.

4. From S10.P27. markMailAlertsDelivered (lib/post-office/mailbox.ts) now counts only letters that markAlerted says it wrote, but no test would fail if it counted every letter again. In __tests__/unit/lib/post-office/mailbox-unreadable-letter.test.ts, which already calls it, spy on the logger and assert that for one readable letter, one with unreadable front matter and one that is gone, the "Mail alerts marked delivered" debug line has requested 3 and marked 1. Show that the test fails when the count goes up whatever markAlerted answers.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

| Test | Phase | Fails when |
|---|---|---|
| `markdown-parser-sections.test.ts`, `markdown-parser-frontmatter.test.ts` | P1, P2 | a section or a block loses text |
| `create-in-one-step.integration.test.ts` | P3 | a failed save leaves a blank |
| `open-document-one-row.integration.test.ts` | P4 | one document has two rows in a chat |
| `list-and-search-paths`, `unreadable-subfolder`, `enumerate-store` (integration) | P5, P6, P13 | the two kinds of store answer differently, or something unread is not said |
| `archived-vault-writes.integration.test.ts` | P8 | an archived vault takes new content |
| `character-view.integration.test.ts` | P11 | two readers disagree about one file |
| `look-at-document.test.ts` | P12 | "missing" is said without being checked |
| `delete-document-in-use.integration.test.ts` | P15 | a file in use goes without being asked about |
| `document-acts-contract.integration.test.ts` | P16 to P20 | a cell of verb × actor × store kind × refusal has no answer, or a different one |
| `core-chokepoint.test.ts` (extended) | P3, P4, P6, P12, P13, P14, P19, P24 | a caller goes past the core, or reads the disk |
| `document-acts-chokepoint.test.ts` (new) | P15 to P24 | a gate, a sweep or a note is called outside the acts; its baseline only shrinks |
| `character-view-chokepoint.test.ts` (new) | P11 | a policy flag is read outside S9's `policyAt` and the listed files |
| `frontmatter-chokepoint.test.ts` (new) | P21, P22 | a new caller of `parseFrontmatter` |
| `store-write-guard-chokepoint.test.ts` (extended) | P8 | a call of the guard is not awaited, or a new file passes `allowArchived` |
| `doc-edit-offered-tool-names-guard.test.ts` (extended) | P9 | a string names a tool outside `toolHint` |
| `outward-names-in-results.test.ts`, `disguises/chokepoints.test.ts` (extended) | P23 | a real name is taken where an outward one is due |
| `deletes-close-open-documents.test.ts` | P15, P24 | as today; the acts replace the handlers in its list |

Existing tests that must pass unchanged in P10, P11, P16, P20 and P24: `doc-edit-policy-gates.test.ts`, `doc-edit-managed-field-gates.test.ts`, `doc-blob-and-open-guards.test.ts`, `held-uploads-in-doc-tools`, `symbolic-links`, `open-documents-behind-links` and `uploads-closed-to-characters` (integration). An existing test that asserts a faulty result is changed, and the commit says so.

Every mocked failure fails as the real one does. The acts and the enumerator are tested over real in-memory SQLite and a temporary folder, not over mocks.

By hand on the scratch instance: P7 and P15 in the browser; P13 on a store with many files, with the event loop's delay watched; P17 with a document open in Document Mode while a character edits it. Each may be deferred. P11 and P17 also stop for the owner's look at the diff (D1).

## 8. Decisions

**The owner's, by number.** D1 (commits on main as each phase passes; high-risk diffs stop) applies to P11 and P17. D2 (scope) admits the CLI and client changes of P7 and P15. D3 (an issue for each bug; security stays private). D4 (change the defaults) is why the raw disk, the gates and the front matter wrapper end up banned. D5 (rooms run in the server process) lets the acts have no job-child branch. D6 (failed reads throw; writes never swallow a failure) is behind P6, P8 and P12. D7 (a stale save gets the current value) is what `changed` carries. D9 and D10 (links allowed; uploads stay in the database) hold for the enumerator and the acts. D11 (policy front matter closes any text file) is owned by S9.P13; the view of P11 reads it through `policyAt`. D14 (a block that does not parse, or never ends) is applied by S9.P13 too; the refusals of P2 and P21 follow it.

**Settled in this spec.**

| Choice | Reason | Overrule before |
|---|---|---|
| The updater refuses a block it cannot parse, `replace_all` too. | It cannot show what it would delete, and the "block" may be prose. | P2 |
| The updater refuses a block with no closing line. Such a file is closed, by S9.P13's rule. | D14. It is not "no block", and a new block in front of it would change what the file says about itself. | P2 |
| A block that does not parse but shows a line that reads as a closing policy key closes the file, with a warning. S9.P13 applies it; no caller here decides otherwise. | A person who wrote the line meant it. The updater refuses the block, so no property update can remove the line; a person can still edit it. | P2 |
| A letter whose front matter cannot be read is not announced. | Otherwise it is announced on every turn. | P2 |
| An open document is recorded under the store's spelling; old rows are corrected when opened, with no migration. | S9 replaces the path with a link id. A migration would be made twice. | P4 |
| A search or listing over several stores succeeds and names what it could not read; over one named store it fails. | The other stores' answers are still useful. One store that is away has no answer. | P6 |
| Reading a file that is not UTF-8 still gives text, with a flag. The JSON `PUT` refuses only text with replacement characters over such a file. | A viewer wants something to show. Clean text over the file is a person's fair choice. | P7 |
| An archived vault refuses writes, new folders and moves in; it allows deletes and moves out. | Deleting an archived character must work, and removing cannot bring one back. | P8 |
| An archived vault answers 409 everywhere; 423 is for a store that is disabled, converting or out of reach. | It is what every other write to an archived character answers. | P8 |
| A disabled store refuses "save to album"; the user's gallery and a character's own album still take pictures. S8.P9 owns this. | It is the rule their other writers follow. | S8.P9 |
| A failed read answers 503 `READ_FAILED`; damaged content answers 500 with a code. | The first can be tried again and the second cannot. S1 and S5 answer the same. | P12 |
| The gates live in `lib/documents/access/`, the acts in `lib/services/document-acts/`. | The layer map: the research kit needs the gates, and the acts need the Librarian. | P10 |
| With a pattern, `doc_list_files` lists only what matches, folders included. | The tool says the pattern filters the results. The database store does this already. | P13 |
| A listing of a store that is not reachable says so. | A read says it already, so it tells a model nothing new. | P13 |
| Document Mode asks before it deletes a file in use, as every other delete does. | One rule for a person's deletes. | P15 |
| A delete tool is refused for a portrait or an attachment. A character's own album copy is deleted and its uses are cleared. | A character should not remove what others see by accident. The help page tells characters to delete their own album copy. | P15 |
| Acts in a room run at once and are not undone if the turn fails later. | D5. A turn in the Salon behaves this way already. | P15 |
| A blank document made by a tool is named "Untitled Document". | One function for both callers; a random id tells the person nothing. | P18 |
| `doc_create_folder` on an existing folder succeeds, says so and posts no note. | Nothing happened. | P19 |
| Moving a file into or out of a project is an operation below the route, not an act. | Nobody acts in a chat, and there is no note to post. | P25 |

**Settled in this spec (during the run, 2026-12-31).**

| Choice | Reason | Overrule before |
|---|---|---|
| A wake does not bring back what a person moved out of the archived vault. It passes over a bundled link that is in another store by now and is the row the bundle was made from, and warns with the file and the store it is in. Any other collision of ids fails as before. | The move kept the link's id, so the wake failed for good, and an archived vault does not take the file back. The person chose where the file is. | P8 |
| A move or copy of several files that failed may write into a store that is frozen, or an archived character's vault, to take back what it had done (`putting-back`), and only with files that are still what it moved or copied. (During the run, 2026-12-31. The owner's ruling, 2027-01-01: it may open a frozen store, and the store is frozen again afterwards. That is what the scope does: the store's switch is never changed, so it is frozen before, during and after.) | Left undone, a folder is in two stores. | P8 |
| `properties.json` cannot be deleted from an archived vault or moved out of it. | The wake cannot start without it, and nothing could put it back. | P8 |

## 9. Outcome

### S10.P1 — 2026-12-28

L186 was reproduced and is fixed, with and without `preserve_subheadings`, for a heading on the last line, and with both kinds of line end. The two candidates of §4 that this phase takes failed their tests as well and are fixed. Nothing was struck.

Landed as planned: `replaceHeadingContent` and `parseHeadingTree` as §5.2 has them.

Details the plan did not settle:

- **An `unreadable` block has no headings either.** A page that starts with a `---` divider and has a second one further down reads as such a block, so the heading tools no longer find a heading between the two. As this phase left them, they answered that the heading was not found, or acted on a later section of the same name; S10.P27 made them say where the heading is, and refuse the later section. This is the reading S10.P2 gave such a page. An `unclosed` block hides nothing, because nothing says where it ends.
- **A line of three backticks with another backtick after them is a code span**, not a fence, as CommonMark says. It hid every heading after it.
- The offsets of a heading on the last line stop at the end of the text. They were one past it.
- Empty text under a heading that ends the file adds no line end.

What the added line end does to an ordinary request: text that ends its own last line, and text for the last section, are written as they were given.

### S10.P2 — 2026-12-28

L187 was reproduced and is fixed: in the function for one YAML error, a duplicate key, prose between two rules, a list and an alias to nothing, merging and replacing, with Unix and Windows line ends; and through the tools, in both kinds of store. Nothing was struck.

Landed as planned: `readFrontmatter`, `FrontmatterUnreadableError`, the updater's refusal of an unreadable and of an unclosed block, the two tools, the letters, the summary titles, and `parseFrontmatter` as a wrapper.

Departures and additions:

- **The 409 for a scenario comes from the scenario location's `update`.** §6 puts it in `setScenarioDefaultInFolder`. No route calls that function on a file as it stands: choosing a default, archiving and saving are all a `PUT` that renders the whole file again from what the list read, and that deleted a block nobody could read. `update` now asks `readFrontmatterForWrite` first. `setScenarioDefaultInFolder` refuses as well, before it demotes the old default. Rename and delete still work on such a file.
- **`doc_read_frontmatter` answers a failure,** not a success with a different sentence, so that `frontmatter: null` means only that there is none.
- **`markAlerted` leaves an unreadable letter alone and does not throw.** `read_mail` marks a letter before it hands it over, and would have refused to read the letter.
- The summary title pass read the conversation's id with the lenient reader and skipped such a file without a word, before it reached the updater. It now counts an error and goes on.
- `readFrontmatterForWrite`, `isBrokenFrontmatter` and `describeBrokenFrontmatter` are exported beside the names in §5.2.
- The updater has one more caller, `withPolicyLinesOf` (`lib/mount-index/vault-projection.ts`). It updates text that Quilltap has just rendered, which always parses, so it is unchanged.

What the refusal does to an ordinary request: a file with no block, an empty block or only a comment in it is updated as before. A page that starts with a `---` divider is refused until another line stands above it, and the message says so.

Left for S10.P21: the callers that still ask `parseFrontmatter` and then write. `composeStandingFile` in `lib/history/standing.ts`, and `withPolicyLinesOf` for the file it replaces.

### S10.P26 — 2026-12-28

L311 and L312 were reproduced and are fixed. Nothing was struck.

Landed as planned: `parseHeadingTree` leaves a byte order mark out of the first line, with every offset still that of the content as given; `chunkDocument` takes its headings from `parseHeadingTree`, and `HEADING_RE` is gone; the help page says what a `---` line at the top of a page hides. `lib/mount-index` and `lib/doc-edit` are both in the domain layer, so nothing moved.

Departures and additions:

- **The fence test already passed over the mark,** because `\s` matches it. A code fence on the first line of such a file is kept as a regression test.
- **Front matter and code comments reached the chunker from folder stores too.** The entry in §6 says a folder store's Markdown is converted first; the scanner has chunked its raw text since #400. The fix is in the function both use.
- **A part of an oversized paragraph takes the heading above it.** The old code gave every part the last heading of the paragraph. A text with Windows line ends has no `\n\n`, so a long one is a single such paragraph, and once its headings were found every chunk would have named the last of them. The pieces now carry their offsets. Chunk text and boundaries are unchanged: the old and the new function were compared over this repository's Markdown, JSON and `lib/` sources, as they are, with Windows line ends, without blank lines and without any whitespace.
- **An indented `#` line at the start of a paragraph** counted as a heading in a long text and not in a short one. It counts in neither now, as in the heading tools.
- A page that starts with a `---` divider and has a second one gives no section for what stands between them, as the heading tools do.
- A fence, `heading-parser-fence.test.ts`, holds the list of files that take a heading's text with a pattern of their own. Two of them are left and are faults of the same kind: the title of a scenario file and of a garment file (`lib/characters/vault/parsers.ts`, `lib/wardrobe/vault-parsers.ts`) is missed with Windows line ends or a byte order mark.

Stored chunks get the right heading when their file is next indexed. Nothing indexes them again for this.

### S10.P27 — 2026-12-28

L367, L368 and L369 were reproduced and are fixed. Nothing was struck.

Landed as planned: the listing's note for a letter whose header cannot be read; `findHeadingSection` looks for the heading inside the first block; `doc_insert_text` at the start or end puts its text on lines of its own, by the rule of `replaceHeadingContent`, now `withTextOnLinesOfItsOwn`.

What the plan left open:

- **Text for the start of a Markdown file goes below front matter that holds properties**, and the tool's answer says so. Above it, the block would no longer be front matter, and every property would be lost, `embed: false` and `character_write` among them. A block without properties, or one that cannot be read, may be prose between two rules: text goes above it, as before, which is also how a character follows the advice to put a line above the first `---`. To do that when the block does hold properties, use a `before` anchor that takes in the first `---` line and the one after it. A file that is not Markdown has no front matter here: a YAML file of several documents starts the same way.
- **A byte order mark stays the first thing in the file**, and a file that holds only the mark counts as empty.
- **The text put at the start or end takes the file's line ends**, as replaced sections do, because the rule is one function. Text beside an anchor is written as given.
- **Empty text adds no line end.**

Additions:

- `markAlerted` answers whether it wrote the mark. `markMailAlertsDelivered` counted a letter it had left alone as marked, too, and no longer does.
- The explanation also stands in the answer for a heading that is there only at another level. A `level` that only the later section has still finds that section, and a `#` line in a code fence inside the block is not taken for the heading.
- The test of S10.P1 that replaced a section after an unreadable block holding the same heading found it with `findHeadingSection`. That is the case L368 refuses, so the test now takes the heading from `parseHeadingTree`.
- The description of `doc_insert_text` was shortened as well, to stay under the ceiling for all tool schemas.

What the refusals do to an ordinary request: a heading that is not a line of the first block, and a comment in front matter that can be read, are answered as before.

### S10.P8 — 2026-12-31

L196 was reproduced and is fixed: from a chat, from a message, on the character's photo page (a stored picture and an upload), by keeping or choosing an old portrait, and with `keep_image`. A document write, an upload, a new folder and a file moved, copied or linked in went into an archived character's vault as well. So did three writers that the entry does not name: a write a job had made before the archive, a save elsewhere that a hard link carries in, and an overwriting import of the vault as a document store. Nothing was struck.

Landed as planned: the question about the owner in the guard, asked strictly for a store of type `character`; the guard asynchronous and awaited everywhere; `write`, `createFolder` and `moveIn` refused with a `409`, `delete` and `moveOut` granted; `deriveMountCapabilities(mp, { ownerArchived })`; the two hand checks gone.

**What no longer fitted.** §5.9 was written before S9.P31 to S9.P33. They gave the guard one refusal for every way in (`StoreShutError`, its `storeShut` key, the sentence for a character, the replay's `UndoneWork`) and took its flags away for scopes (`writingThrough`). The archived vault is refused by the same guard with the same error and a sentence of its own. It is still a different rule from a frozen store's: a frozen store gives nothing up either, and its removals are owed, while an archived vault lets things out, because the prune, the delete of the character and the clean-ups need it. So nothing is owed at a wake.

Departures:

- **There is no `allowArchived`.** The four reasons that open a frozen store open an archived vault too, and a fifth, `wake`, opens the vault of the character being brought back and no frozen store. The doors of `database-store.ts` therefore ask as well, where §5.9 let them pass: they are how most writers reach a vault. `svg-blob-conversion.ts` needs nothing, since it runs inside a migration, a restore or an import. S9.P7 to S9.P9 take over the scope, not a flag.
- **Scopes nest.** An import inside a wake kept only its own reason, so the wake's files would have been left out with a warning. Each scope now adds to the one around it.
- **The `sync` verb is refused too**, with the sync's own code (`CHARACTER_ARCHIVED`, 400) as before, also for a run that only reads the vault. **`index` is granted**: a re-chunk adds nothing.
- **Document Mode and the Console's Save output answer a 423, not a 409.** On those two routes a 409 says that the document changed or that the name is taken, and the page acts on that. Decision "409 everywhere" holds for every other route.
- **A character is told the sentence of a frozen store**, which names no store and does not say why. The notes on work that a job's tool did not do, the Librarian's note on a refused edit, `describe_image` and what Pascal adds to an outcome listed the reasons, and "belongs to an archived character" would have been one; they now say that the place takes no change and that its owner can see the reason in the Scriptorium. Only the operator's own note on a document closed to characters lists the three.
- **A wake leaves a file where a person moved it** (§8). The preflight passes over the link when it is the bundled one (the same content, or a row older than the bundle, since an edit gives it another content; a later row with that id is a collision), nothing of the bundle is written beside the moved file, and one warning for each store names the files. The rehydrate dialog on the character's page shows the warnings of a wake, which nothing did before. A second warning names what the archive had left in the vault, was gone from it and came back: a file that was deleted, or moved to a folder on disk, and a folder that is empty now. A portrait that was moved out stays the portrait: the character points at the link, and the link is where the picture is.
- **A wake was refused for a file that is a document and an upload at once.** The live pass found it; neither the archive nor a move out has a part in it. Before #398 an upload with the bytes of a document joined its content row, which has had both payloads since (the empty file, in most instances). The export listed each link of that row twice, and the wake's check took the second for a collision. `listByMountPoint` now leaves such a link to the documents, and the reader of a `.qtap` file takes the document where a file made before lists both, so archives that exist can be woken. The caption goes with the document, whose record carried none but an SVG's. The tests had not seen it: no writer of today makes such a row, and a new test instance has none.
- **A sixth reason, `putting-back`**, for a move or copy of several files that failed: the files go where they were. The undo of a folder's move asked for leave to move into the archived vault, was refused, and left the folder in two stores. **A frozen store had the same hole** when it was frozen during the move, on either side, and has the same cure. A store that a conversion takes meanwhile refuses the undo still. **Only what was moved or copied is taken back**: a file goes back while its link, content and caption are as the move left them (on disk, its bytes), and a copy goes while its bytes and caption are. What is filed with the link counts as well (`LinkFiling`): its tags and the rest of its meta, its subjects, and for a move a new hard link and, in a database, the dates and the original name. **The undo is exact for database stores, where the question and the move are one transaction, and best-effort within that window for folders on disk**: between the look at the bytes and the rename, and between the new name and the removal of the old one (about 0.3 ms), a save goes back with the file. The bytes and the filing are read again afterwards, and the person is told which file was put back and changed while it was being put back. Without that, an edit made in between went into the frozen store, a stranger's file of the same name was taken from where it was, and the undo of a copy deleted the only text there was. What stays is named in the error the person sees, by the path and the store it has now (on disk found by the file itself, when another program renamed it); where the store was removed meanwhile, the error says that, and that a folder on disk still holds the files.
- **A projection of a folder of items is one change** (`asOneChange`). A job that renamed a garment, an object, an Atlas entry or a disguise writes the new file and deletes the old one; replayed after the archive, the first was left out and the second made, and the item was lost. A frozen store refuses both, so it had no such hole. A move between tiers and a gift were one change already. A scenario and a system prompt are changed through the character's own repository, whose buffered write is refused with the character (see below), so their files stand. The price: in such a replay a garment that was deleted beside others stays, and the note says so.
- **`properties.json` stays in an archived vault.** The wake hydrates the character first, and of the vault's files that one alone is needed for it: every other may be missing. Once it was gone the vault took nothing back, so the character was lost. A delete or a move out of it is refused, in the replay too, and the browser does not offer them. Where it is missing already, the 409 for that file says that the character cannot be rehydrated, and can be deleted or restored from a backup. A wake refused for a link id that another store has names that file and its store, and says to copy it, delete it there and rehydrate.
- **Two characters that point at one store**: one archived is enough, for the guard as inside the transaction.
- The store browser asks for each act by itself: Move to… needs only leave to take out, and a folder's Delete only leave to delete. Both had gone from an archived vault's menus with Rename.
- A tag taken off a picture, and a picture taken out of a project, ask as a delete.
- The refusal of a save that a hard link carries on names the second way out: unlink the file from its own side.
- **Removals ask as a delete** (`storeTakesWrites(id, door, 'delete')`): the prune, the copy of a deleted chat's summary, the owed removals. As a plain write they would have stopped for good at an archived vault.
- **The stores' list and card say `ownerArchived`** (an **Archived** badge), because the destination dialog works from the list and not from the capabilities. A chat's Save Image dialog no longer offers the album, as the list of every album did not.

The gate: a call that asks the guard and is not awaited fails; the files that enter a scope are listed with their reasons, and no route is among them; no caller may say for itself that an owner is awake, outright or by a name, but for the four listed. The first catches a call with no `await`, `return` or arrow in front of it, and one handed by a one-line arrow to `forEach`, `filter`, `some`, `every`, `find`, `sort`, a timer, or a `map` without `Promise.all`; a fence beside it forbids an `async` function handed to `forEach` or `filter` at all. Neither sees a `reduce`, a wrapper of one's own that is called without `await`, or the guard under another name. The second does not see a constant imported from another file, a value worked out (`Boolean(0)`) or a cast.

The five questions:

1. *What changes while it runs?* The owner is read for each write and kept nowhere. A character who is archived between the question and the write still gets that one write; the store lease closes that gap. The swap of an overwriting import and the write through a hard link ask in the transaction itself.
2. *What does a failed step leave?* The refusal comes before anything changes. An owner who cannot be read refuses, with `READ_FAILED`. A wake that fails leaves the character archived and the vault shut, and can be run again; but a file that cannot be written during it is a warning and no failure, as before this phase, and the wake then finishes without that file (see below). A folder's move that fails goes back.
3. *Who else writes?* Every caller of the guarded doors. The client's flags and the list come from the same rule.
4. *Where else does it run?* The job child asks when the tool runs and the parent again at the replay. A restore, an import that makes the character, a migration and a wake fill the vault.
5. *Many?* One more row read for a write into a vault, and none for any other store. With 500 characters, 5,000 questions take 0.6 s, against 0.3 s without it.

Left as they are:

- `quilltap db --write` asks nothing.
- The settings of an archived character's vault (its patterns, the Frozen switch) can be changed, and it can be converted from a folder into the database: neither adds a file.
- `unlinkFileFromGroup` is refused in the vault. The other name of the file can be unlinked from its own side, which frees it.
- A picture of an archived character's vault that is attached to a new message is not filed under that message, and a description of it is not kept, as in a frozen store.
- The start-up passes that move an older version's records into vaults pass an archived one over. They finish at the first start after the wake; the old table stays until then.
- **A wake finishes although a file of the bundle could not be written.** The import turns that failure into a warning (`import-document-stores.ts`), and the character is awake without the file. The dialog now shows the warning, and the bundle is still there.
- A file moved from an archived vault into a folder-backed store has no link id any more, so the wake brings the bundle's copy back beside it, and says so.
- A folder that was moved out comes back empty: its row in the bundle has an id that no store has now. The wake says so.
- A picture that was deleted from an archived vault comes back without a word: the delete took it out of the portraits, and by these alone the wake knows which pictures the archive had left.
- **A character who was archived without `properties.json`, or lost it before this phase, still cannot be woken** (a 503, "Character vault unavailable"). There is no repair: the person can delete the character or restore it from a backup, which the 409 for the file and the help pages say. A write of any other file into that vault still answers "Rehydrate the character and try again".
- A buffered change of the character itself (`characters.update`, a prompt, a scenario) that is replayed after the archive throws, and the whole batch is rolled back.
- A job that moves a file from a folder-backed store into a vault has taken it off the disk before the parent finds the vault shut. A frozen store has the same gap. (Read in the code, not run.)
- A vault whose character was deleted is an ordinary store, and takes writes.

### S10.P3 — 2027-01-01

L197 was reproduced and is fixed. Both candidates of §4 that this phase takes failed their tests as well and are fixed. Nothing was struck.

Landed as planned: the three writers make a document with `createDocument`, its text included.

The verdicts:

- **L197, the Console's Save output.** A text that could not be written left the blank, and the next save was told that a file was there. A file saved over the blank before the text came was lost. An overwrite lost a change made since the look.
- **A history's documents.** The plain case passed: when the text failed, the blank was taken back. It stayed when the delete failed too, and when the store was frozen between the two writes, since a frozen store gives nothing up. A file that took the name in between ended the filing with an error, where it now gets the next name.
- **A custom tool's filing.** It was written over whatever had the name. The name ends in four random hex digits, so this needs the same date, title and digits. In the job child the second of two such filings replaced the first.

Departures and additions:

- **An overwrite reads first and creates second,** where the entry has the create first: with text at the path it writes under the time of that read, and with none it creates. It does this twice, since a file can arrive between the two. What still has no text (a folder, an upload whose name is spelled otherwise) goes to `writeDocument` without a time, for its refusal. The read is strict. In the entry's order the strict read came after a call that changes files, which the gate `steps-after-a-change.test.ts` refuses.
- **A file that changes while it is overwritten answers 409 with the code `CHANGED_ELSEWHERE`,** the one S5.P22 gives such a refusal. The card shows the server's sentence in place of "a file of that name is there", and still offers to overwrite.
- **The Librarian does not tell of a filing.** A create with text that the parent refuses is one she had announced, but for a custom tool's (`filedByCustomTool` in `job-dispatcher.ts`, which knows a filing by its `neverReplace`: an object that a roll hands over is none). Without that, her note gave the whole room the title, the store and the address of what even a private roll had filed, and silenced Pascal's note on the roll's other effects.
- **The history writer and the filing pass `neverReplace`,** so that the parent keeps any file at the path when it applies a job, one the same job moved there included.
- **A filing draws at most five names,** then it is dropped with a warning, as any failed filing is. The loop is listed in `one-damaged-row.test.ts` with the reason its other loops over free names have.
- The full-disk test of a scene close let the blank be made and failed the text; it now fails the one file there is.

On the old code 16 of the 30 cases of the first test failed.

The gate counts by function, as §6 has it, and sees an import under another name and a `createDocument` with an empty text. By file it would catch `operator-doc-actions.ts`, which opens a blank for a person in one function and saves the editor's text in another.

The five questions:

1. *What changes while it runs?* The create is checked with the write; the overwrite carries the time of its read.
2. *What does a failed step leave?* In a database store the text, its entry and the link are one transaction, so nothing. Folders made for the file stay. Chunks are made afterwards, and a failure there is logged. On disk the writer takes a half-written file away.
3. *Who else writes?* No other function makes a blank and fills it.
4. *Where else does it run?* A save always runs in the server. A history's entry is filed in the server by a scene close and in the job child by the daily sweep, and a custom tool runs in either. In the child a database store's create is one buffered write, where the blank and the text were two.
5. *Empty, huge, two at once?* An empty document at the path is a document, and is asked about. Two saves at once make one file, and the second is asked about it.

Left as they are:

- **A create that the parent refuses when it applies a job draws no other name.** For a filing, Pascal tells those who read the roll that it did not happen, without its title, store or path. He says the same in the outcome when all five names drawn were taken.
- **The daily sweep can lose an entry at the replay,** when another file took its name or the store was frozen meanwhile. The log has a line, and nobody is told. The sweep still writes its filing row, moves its cursor and posts that it filed the history. Where another file took the name, the row names that file, and **Delete entry** (`deleteEntry`, `lib/history/manage.ts`) would delete it. This was so before.
- In a folder store a large new file grows in place under its final name, so somebody who reads it during the write can see part of it (`createFile`, `lib/mount-index/disk-write.ts`). This holds for every create there, and is older.
- **An object that a custom tool hands over, refused because the file it was to replace could not be moved away** (`kept`), is told by the Librarian to the whole room with the object's name, the vault and its address, also when the roll was private. This is older.
- **A roll's record still lists effects that the parent later refused** (`pascalMeta.effects`), a filing's address among them. The page's transcript, the live event and exports of whole rows carry it; no prompt builder or character tool was found that reads it. This is older.
- On disk, a half-written file stays when it cannot be deleted either (`createFile` in `lib/mount-index/disk-write.ts`).
- `writeDraftFile` and `writeDraftDocument` (`lib/themes/drafts/store.ts`) make a theme draft's new files with `writeDocument`. They replace by design, and there is no blank.

### S10.P4 — 2027-01-01

L188 was reproduced through all three doors (`doc_open_document`, Document Mode in a chat, and with no chat) and is fixed. Nothing was struck. On the old code 24 of the first 32 cases of the test failed. The other 8 hold what must not change: documents that differ in an accented capital, other chats and stores, symbolic links, and what `doc_focus` and a failed read answer.

Landed as planned: `recordedPathOf`; the three doors record its answer and give it back; an older row of the chat is given that path before the open; `doc_focus` finds a document by any spelling of its path; no migration.

Departures and additions:

- **One door and not three callers.** `openDocumentRow` (`recorded-path.ts`) moves the older rows and then opens. The gate is stronger for it: nobody else may call `chatDocuments.openDocument(`, and `openDocumentRow` takes only what `recordedPathOf` answers (a type of its own, which nothing else may cast to).
- **An upload that a folder store keeps in the database** is recorded under its entry's path. Nothing on disk shows it, so the disk has no spelling of its name.
- **Whether two spellings are one document is asked of the disk** in a folder store (`spellOneDocument`), since a folded comparison alone would join `notes.md` and `Notes.md` on a disk that keeps them apart. In a database store it is the index's fold, so `Café.md` and `CAFÉ.md` stay two documents. `doc_focus` takes a document spelled the same way first.
- **The path is asked for before a new document is made,** so that a read that fails leaves no document that nobody was told of. Nothing is at the path yet, so the answer is the folders that are there, as the store spells them (`storedFolderSpelling`, `folder-paths.ts`), and the rest as given: `notes/new.md` is recorded as `Notes/new.md`.
- **A row is moved by one write that says where the row was seen** (`chatDocuments.givePlace`, which `giveRowPlace` now only calls). It asks again when it is made, and in the job child that is when the parent applies the batch. Before, the child decided by what it had read and sent a plain update or delete, which undid a rename made during the turn. The sweeps after a move on disk go the same way.
- **An older row that names its store by name** is given the id with the path.
- **Opens in one chat run one after another,** as two at once could each move the same older rows.
- The address (`uri`), the title and the Librarian's note of `doc_open_document` have the recorded path too. Its errors keep the path that was typed.

The five questions:

1. *What changes while it runs?* Each older row is read again by the write that moves it, so one that a rename has just taken along stays where the rename put it (a rename that changes letter case only is not seen as a move; #1599). In the job child the parent asks this when it applies the write. The job's open itself still names the old path, so after such a rename the chat also has a row for a file that is not there, as before this row.
2. *What does a failed step leave?* A failed read or write of the rows fails the open, in a chat; with no chat it is logged and the document still opens, as before. An older row that was moved by then is right in any case. A damaged row of another document holds nothing up.
3. *Who else writes or reads the rows?* The sweeps after a move and a delete go by the same paths, and find a corrected row. The client keeps a tab by the row's id and takes the path from the answer. Of two open tabs for one file, the one whose row goes saves its text first and closes, as after a move.
4. *Where else does it run?* In the job child the moves of older rows and the open are buffered, in that order; the job's own reads show one document, and so does the parent afterwards, unless the file was renamed meanwhile (no. 1).
5. *Many?* One lookup by path more for each open, and one read of the chat's rows. The disk is asked only about rows whose path differs in spelling.

Left as they are (#1599):

- **A file open by its own path and through a symbolic link** has two rows, as §6 has it. S9.P20 records the file's own path.
- **A document opened by `project` or `general` scope and again through its store** has two rows, since a row is found by its scope. S9.P20's link id joins them.
- **An older row that is not opened again** keeps the path that was typed. A `./` in it hides it from the sweeps after a move and a delete (`findByFilePath`), as before.
- **The list of recent documents** (`dedupeRecentDocuments`) compares paths exactly, so a file that another chat has under an older spelling is listed twice.
- **The save that makes a deleted document again** (`closedEntryOfMissingFile`) finds the closed row by its exact path. A tab that still has an older spelling makes the file, and its row stays closed.
- **A rename or a move** gives the row the new path as it was asked for (`newFilePath` of the sweeps), which may spell a folder otherwise than the store does. The next open corrects the row.
- **In the job child, a path that the same turn has moved a file or a folder to** is recorded and answered as the store had it before the move, when only its letter case changed. The row is right once the batch is applied.
- **Older rows are looked for inside `changeOpenDocuments`,** which holds every realtime event until it ends. In a folder store that asks the disk, if the chat has the path in another spelling, so a disk that does not answer would hold the events up.
- **`doc_focus` with the operator's override** answers that no open document matches when the store of a row in another spelling could not be read. A character is told that it could not be checked.
- **The lock on opens in one chat** has no test that fails without it.

### S10.P5 — 2027-01-01

L189 (#1603) and L190 (#1604) were reproduced and are fixed. Nothing was struck. What the row leaves is #1605. On the old code 29 of the 47 cases of the first table failed.

Landed as planned: `listDatabaseFiles` takes `recursive`, and both places where `doc_list_files` lists a database store pass it; `doc_grep` puts its `path` in canonical form once, refuses an absolute path or a `..` in the words of the listing, and asks `sameStorePath` or `isInsideStoreFolder` of the rows of a database store and of the uploads a folder store keeps there. The same table of cases runs on both kinds of store.

Departures and additions:

- **On disk no names are compared.** §5.4 has the walk ask `sameStorePath` as well. The walk now starts at the place `diskPathOf` gives, as the listing's does, so the disk decides what a path leads to (as S10.P4 settled). A folded comparison would also search `notes/` for `Notes` on a disk that holds both. A search of one folder no longer reads the whole store.
- **A hidden folder is searched when the path names it**, or a file in it. The listing and a read did that already, and so did a search of a database store. One below the place named is passed over, as before. Files closed to characters stay closed.
- **The listing of a folder store gives the folder in the disk's spelling** when it was typed in another (`Lore/harbor.md` for `lore`), as a database store gives its own. A folder reached through a link keeps the name that was typed.
- **A folder with files and no row of its own** is named in a listing of one level, or nothing would lead to its files. Before, the files themselves were listed there.
- **Whether an upload stands behind a document of the same path** was asked with a fold of all of Unicode, so the text of `Café.md` was not searched when a document `CAFÉ.md` was there. It is asked by the index's fold now.
- **The first part of a name** is no longer a limit: `Maps/chart` does not find `Maps/chart.svg`. A case in `held-uploads-in-doc-tools.integration.test.ts` used that and was changed. Five unit cases that state the exact arguments of `listDatabaseFiles` now include `recursive`.

The five questions:

1. *What changes while it runs?* A listing and a search are views of a moving store, and nothing is written.
2. *What does a failed step leave?* A read of the index that fails still fails the call. What the walk of a disk cannot read is still passed over in silence: S10.P6.
3. *Who else reads by path?* `doc_list_blobs` asks the index, which folds the same letters. The other callers of `listDatabaseFiles` want every level and get it as before. The places left are below.
4. *Where else does it run?* With no chat, in the job child and for a project's legacy directory the path is read in the same way.
5. *Zero, two, many?* An empty path and `./` mean the whole store. Two folders that differ in letter case on a disk that keeps them apart are two. A listing of one level still reads every row of the store (S13.P22).

Left as they are:

- **The research kit** (`inFolder`, `normalizeFolder` in `lib/research/`) compares folders by `foldName`, without the canonical form. S10.P14 moves it to the shared code.
- **The prefix of a search by meaning** (`pathPrefix` in `lib/mount-index/document-search.ts`) folds all of Unicode. Quilltap's own callers pass ASCII folder names with a final slash.
- **Code that looks in a folder of fixed name** compares with a prefix of its own: `listDraftFolders` and `listDraftFiles` (`lib/themes/drafts/store.ts`), `lib/pascal/tool-presets.ts`, `lib/subprompts/subprompts.ts`, `lib/memory/commonplace-file.ts`, `lib/post-office/mailbox.ts` and `isInKeptFolder` in `lib/characters/archive-service.ts`. By reading, not by a test: the first two and `tool-presets.ts` are sensitive to letter case, so theme drafts under `themes/` and tool presets under `tools/` are not seen.
- **`listToolsFolderFiles`** (`lib/pascal/custom-tools.ts`) lists every level of `Tools/` and drops the lower ones itself.

### S10.P6 — 2027-01-01

L191 (#1616) and L192 (#1617) were reproduced and are fixed. Nothing was struck. On the old code 25 of the first 30 cases of `unreadable-subfolder.integration.test.ts` failed, and all 11 of the first new cases of `store-folder-away.integration.test.ts`; with the cases the rework added, 34 of 40 and 13. What the row leaves is #1618.

Landed as planned: both walks go on after a folder or a file that cannot be read, name it at the end of the answer and return it in `unread`. The store's folder is asked for before a walk. One store that was asked for and is away is a failure with the store's sentence; among several it is named. The gate is in `core-chokepoint.test.ts`.

Departures and additions:

- **Where it is.** `UnreadPlace` is in `lib/mount-index/unread-stores.ts` and what collects it in `DE/unread-places.ts`, until S10.P13 makes `enumerate.ts`. `unread` also holds the stores that reach could not read, under their id.
- **The gate is wider than an empty `catch`.** A `.catch` handler that does not take its error fails too, and a folder may be read only through `entriesOf`.
- **A store that is away shows none of its uploads**, as §5.4 says. Until now a listing and a search showed the uploads that it keeps in the database. Only the disk can say whether a file is at an upload's path, or whether that path leads to a hidden place. A case in `held-uploads-in-doc-tools.integration.test.ts` asserted the old answer and was changed. A read of such an upload by its path works as before.
- **A store whose own folder is there and cannot be listed** is treated like one that is away: a failure when it was asked for, and `store-unreadable` among others. So is the store that `scope: 'general'` or `scope: 'project'` means.
- **A drive that goes during the walk.** If anything was missing or failed, the store's folder is asked for once more after the walk.
- **A path asked for below a folder that may not be entered** is answered by naming that folder (`startOf` in `DE/unread-places.ts`), in both tools. A search by a character said flatly that nothing was found there: whether the caller may be told was asked of the file on the same disk, which failed too and counted as closed. It is asked of the row and the hiding rules now. The folder is named, not the path, because silence for a closed file alone would show that it is there. Any other failure names the first place on the way that could not be looked at. A store whose own folder may not be entered fails as one that cannot be listed.
- **An upload whose link was missed at the first look** is asked about once more by the place that the strict look finds, so that one in a hidden place is not named.
- **An upload below a path that is now a file** is shown. The disk answers `ENOTDIR`, which says that no file is there, and only `ENOENT` was taken for that.
- **When nothing was found**, the answer says "in what could be read".
- **The file list of Run Tool** asks `doc_list_files`, and said of a chosen store that it holds no files. It now says that not all could be read.
- **One copy of the line search in place of two.** The text of a file on disk is searched by the function for a database document, so that the `catch` holds the read alone.

The five questions:

1. *What changes while it runs?* A file or folder that goes between the listing of its folder and the look at it is left out without a word. A drive that goes is found by the question after the walk.
2. *What does a failed step leave?* Nothing is written. A read of the index that fails still fails the call.
3. *Who else reads or keeps a copy?* Run Tool's lists, above. The places left are below.
4. *Where else does it run?* With no chat and in the job child as here. A project's legacy directory that is not there is an empty one.
5. *Zero, two, many?* The text names ten places and counts the rest; `unread` has them all. What is in a folder that is named already is not named again.

Left as they are:

- **The research kit's `find_documents`** passes over a file on disk that it could not read (`readFromDisk`, `lib/research/documents.ts`) with a line in the debug log: S10.P12.
- **A character is not told of a file whose policy could not be read.** It counts as closed, so the log alone has it. So the files of a folder that can be listed and not entered are missing from a character's answer without a word when that folder or one above it is walked, and only its subfolders are named. The help page says so. The same goes for an upload when the disk does not say where its path leads.
- **A `mount_point` that names no store in reach** still answers that nothing was found: S10.P13.

### S10.P9 — 2027-01-01

L194 was reproduced and is fixed. Nothing was struck. On the old code 9 of the 13 new cases of `doc-edit-handler-offered-advice.test.ts` failed, as did 17 of the 33 of `errors-name-offered-tools.integration.test.ts`, and the gate found 18 names in the handlers and the path resolver.

Landed as planned: `toolHint` and `firstToolHint` in `lib/tools/tool-hint.ts`, `advice` on `PathResolutionError`, `offer` on `DocEditToolContext`, and the gate for every built-in tool name. A hint's sentence may name only the tool whose offer is asked; the gate checks that too.

Departures and additions:

- **The offer is cut to the turn's ceiling first.** `toolOffer` keeps the names of tools that the ceiling takes off the model's list, so that the permit can say why such a call is refused. Asked as it is, it would let a message point to a tool that the model does not have. `offerWithinCeiling` (`lib/tools/effects.ts`) leaves those out, and the executor puts its answer on the context.
- **`adviceOf(error, offer)`** adds the advice of a `PathResolutionError`. It is called in `executeDocEditTool`, in the two places where `doc_open_document` answers with the error's message itself, and in `edit_custom_tool`, which resolves its path in the same way.
- **`offer` may be absent**, in the context and in the two functions. Then no tool is named. The form of Run Tool gives none, since a person reads what it says.
- **`BuiltInToolName`** did not exist. It is the keys of the effects table.
- **Sentences that named two or three tools are now one sentence for each**, so that each is said or left out by itself. The messages for a document given to `doc_delete_blob`, a picture in another character's album and an unknown picture were reworded to make sense without the tool.
- **Seven existing suites** expected a tool's name from a call without an offer, or the old sentence. Five of them now give an offer, one expects the advice beside the message, and one expects the refusal alone.
- **The gate reads `edit-custom-tool-handler.ts` too.** It no longer needs the rule about tools that delete: a hint for one is said only when the tool can be used. That nothing points to an unlisted `doc_*` tool stands, in a hint as well.

The five questions:

1. *What changes while it runs?* The offer belongs to the turn and does not change in it. A chat's switches changed meanwhile count from the next turn, for the permit too.
2. *What does a failed step leave?* Nothing is written. Each message says what went wrong when no tool is named.
3. *Who else reads it?* The transcript keeps the message, and another character may read a tool's name that it does not have, as before. Routes show the message of a `PathResolutionError` without the advice.
4. *Where else does it run?* The offer comes with the context, so an autonomous room, the consoles and the builders are treated alike. Run Tool has the operator's offer, which allows every tool.
5. *Zero, two, many?* No offer and an empty one name nothing. Of two tools for one thing the first that is offered is named.

Left as they are:

- **Other handlers name tools without asking**: `send_mail`'s and the other mail tools, memory, Inventory, `search`, `self_inventory`, the pictures made for wardrobe items, the Brahma lookups and the research kit in `lib/research/`. Their contexts have no `offer` yet: S12.P31 to S12.P34.
- **Text that is not a tool's own answer names tools without asking**, and no row has it yet: Prospero's whisper about a character's vault and group stores (`doc_list_files`, `search`, `doc_copy_file`), the Librarian's notes about opened documents and pictures, the fixed descriptions of tools (`doc_delete_folder` and `project_info` name `doc_list_files`), the notice for a call that was cut off (`requested-tool-calls.ts` names `doc_str_replace`), and the consoles' table of other tools to try (`loop-guard.ts`). The help page first said that no message names a tool that is switched off; it now claims this only for the document tools' own messages, and says that other text may.
- **`applyEffectCeilingToTools`** (`streaming.service.ts`) and `offerWithinCeiling` apply one rule in two places.
- **A stand-in model with a smaller tool budget** may be offered fewer tools than the turn's offer says. The permit goes by the same offer, so the call it is told to make is run.

### S10.P7 — 2027-01-01

L195 was reproduced and is fixed, and so was the candidate about `quilltap stores read --json`. Nothing was struck. On the old code 8 of the 14 new cases of `not-utf8-files.integration.test.ts` failed, 2 of the 3 new cases of `docs-output.test.js`, and the new case of `document-viewer.spec.ts`. The other cases hold what must not change.

Landed as planned: `notUtf8` on the answer of `readMountFile`; the JSON `PUT` refuses text with a replacement character over a file that is not valid UTF-8, and takes bytes and text without one; the document viewer says that some characters could not be read, for plain text, Markdown and diagrams, and so in the Salon's Document pane, which hosts it; `stores read --json` gives such a file as binary. S9.P4's and S16.P1's changes to `docs-commands.js` had landed and are kept.

Departures and additions:

- **The refusal is in `storeMountFile`,** not in the route. The route says that the bytes came as text (`sentAsText`). On disk the question is asked again just before the file changes, with the check of the modification time.
- **A code of its own, `NOT_UTF8` (400),** so that a client does not take it for a file that changed meanwhile (`409 CONFLICT`, whose cure is to reload or write over it).
- **`--rendered` gives text with a flag.** It was asked for as text, and gave the damaged text without a word. Its record has `notUtf8: true` and there is a `NOT_UTF8` warning.
- **`isValidUtf8` is in a module of its own** (`lib/mount-index/valid-utf8.ts`), which `path-utils.ts` exports again, so that the CLI runs the server's test from its core bundle.
- **An upload that a folder store keeps in the database** counts as the file there. A write over it would have put the damaged text on disk in front of it.

The five questions:

1. *What changes while it runs?* On disk the file is read again just before it is replaced. In a database store one is read before the write; `expected_mtime` covers a change in between, as for every write.
2. *What does a failed step leave?* A read of the file there that fails ends the write with nothing changed. "No such file", and a folder at the path, are left to the write to answer.
3. *Who else writes or reads?* Every JSON `PUT` comes this way: Pascal's Workbench, the saved settings of a custom tool, a script. The Workbench shows the refusal's sentence. Document Mode, the `doc_*` tools, theme drafts and search and replace write through the core, which refused already. The CLI sends bytes.
4. *Where else does it run?* The other callers of `storeMountFile` pass bytes and are not asked. The viewer also runs in a window of its own.
5. *Zero, two, many, huge?* An empty file is valid. The file there is read only when the text has a replacement character. A person who means to write that character over such a file sends the text as `base64`.

Left as they are:

- **Pascal's Workbench and the loader of custom tools** do not say that a definition they opened is not UTF-8. The Workbench's save is refused while the damage is in it; **Duplicate** makes a new file with the damaged text, and the original stays whole.
- **The values of a saved tool preset** are taken from such a file as they decode.
- **`quilltap stores grep`** searches and prints such a file as it decodes, as `doc_grep` does.
- **`doc_read_file`** has `notUtf8` from the core and does not pass it on (by reading): its text has the replacement characters, and an edit is refused in words.
- The live pass in the browser is deferred.

The two high items (L186, L187) are P1 and P2, which need nothing, so neither waits for the foundation.
