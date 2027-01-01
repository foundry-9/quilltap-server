# Glossary

The house names for Quilltap's features, with their routes, settings links and code locations, and the staff senders that speak in a chat. [CLAUDE.md](../../CLAUDE.md) carries the short form of the names table.

## Feature names (UI route · settings)

| Name | What it is |
|---|---|
| **The Salon** | chat interface — `/salon` |
| **Aurora** | characters UI (`/aurora`) + roleplay templates (`/settings?section=roleplay-templates`) |
| **Prospero** | agentic / tool-use systems — `/prospero`; `/settings?persona=prospero` |
| **The Scriptorium** | the screen that lists document stores, folder-backed and database-backed — `/scriptorium` (API stays `/api/v1/mount-points`). In help and UI the name means that screen and nothing else: conversation recording and search is "conversation records and search" (`help/scriptorium.md`, which keeps its file name), and the chat card's badge tooltip reads "Search index:". Code names keep the word (`lib/scriptorium/`, `searchScriptoriumToolDefinition`, `ScriptoriumStatus`) |
| **The Foundry** | the Settings page (`/settings`: ten groups, search, persona lenses — registry `lib/settings/registry.ts`) + architecture, plugins, packages; personas from `lib/foundry/subsystem-defaults.ts` |
| **Calliope** | UX/UI + themes — `/settings?section=appearance`; the Atelier (theme editor, `/calliope`); and **Calliope herself**, the Atelier's assistant — a console persona (`chatType: 'calliope'`, one conversation per theme draft via `chats.themeDraftId`) who reads a draft and *proposes* changes the author tries, keeps or discards. Not a Carina answerer: she takes no inline calls. Code in `lib/services/calliope/`, `lib/calliope/`, `lib/themes/assist/`, `web/src/app/surfaces/theme-editor/calliope/`; API `/api/v1/calliope`; settings `/settings?section=calliope` |
| **The Commonplace Book** | character memory (self-managed RAG) — `/settings?persona=commonplace-book` |
| **The Lantern** | story-background / image subsystem — `/settings?persona=lantern` |
| **The Concierge** | refusal failover to the uncensored desk, per-chat Moderated / Unmoderated / Locked, opt-in pre-screen — `/settings?persona=concierge` |
| **Pascal the Croupier** | RNG / game-state — `/settings?persona=pascal`; custom-tool editor **Pascal's Workbench** — `/custom-tools`; the **Inventory** (objects characters carry, per-tier `Inventory/` JSON files, per-chat equipped set; the eight `inventory_*` tools gated by `canManageInventory`; custom tools' `inventory` / `inventoryCount` subjects, `{{inventory.*}}`, `$inventory` and `inventory` effects) — code in `lib/inventory/` |
| **Saquel Ytzama** | encryption / secrets / API keys — `/settings?persona=saquel` |
| **The Librarian** | synthetic author for Document-Mode events + character `doc_*` calls |
| **The Host** | synthetic author for Salon participation + autonomous-room events, and the Scenario Builder (`/salon/new`) |
| **Carina** | inline LLM queries (`@Name:` / `@Name?` / `ask_carina`) — see [Carina](rules/salon-turn.md#carina-inline-llm-queries) |
| **The Call Board** | the column of Staff announcements beside a wide Salon chat (messages viewport at least `CALL_BOARD_MIN_WIDTH`, 960 px); folds to a strip of counts — `web/src/app/surfaces/salon-staff/call-board.ts`, state in `call-board-state.ts`, rules in `lib/ui/salon/call-board.ts`, spec `features/complete/salon-call-board.md` |
| **Ariel** | terminals — live PTY shell sessions in a Salon chat (Terminal Mode pane); code in `lib/terminal/` |
| **Suparṇā** | the Post Office — inter-character mail in a character's vault `Mail/` folder, with delivery announcements |
| **Brahma** | the Console — a character-less, memory-free generic-LLM surface (plain model chat, read-only SQL and the `lookup_*` / `read_messages` shortcuts), also the `@Brahma` answerer (engine via `resolveInlineBrahmaConnectionProfile`: project → global → default). A conversation may open in **Writing Assistant** mode (`chats.consoleMode = 'writing'`, fixed at creation): read-only tools under `effectCeiling: 'read'`, a manifest of named sources (`consoleContext`, resolved only by `lib/brahma-console/writing-context.ts`), each answer a `systemKind: 'writing-output'` piece. Attachments (both modes) live at `Brahma/` in Quilltap General and go only through `lib/brahma-console/attachments.ts`; they leave with the conversation. Code in `lib/brahma-console/`, API `/api/v1/brahma-console`; settings lens `/settings?persona=brahma` |
| **The Atlas** | named things that are not characters — per-tier `Atlas/` Markdown entries (name, aliases, graphic prompt, knowledge); told to characters when named, chipped for the operator, handed to image prompt crafters; no persona, no tools — rail row **Atlas** (Objects menu); code in `lib/atlas/` |
| **Disguises** | a face a character can wear in one chat — per-tier `Disguises/` Markdown files (another person's outward facts); put on, changed and taken off by the operator from the Salon's mask button or at arrival; recorded in the chat's ledger (`chat_disguise_timeline`); closed to every character; code in `lib/disguises/`, the outward door in `lib/characters/outward/` |
| **The Almanack** | the system report (formerly "capabilities report") — `/settings?section=capabilities-report`; code in `lib/tools/almanack/`. API actions stay `capabilities-report-*` |

Old UI routes that the app or the desktop shell still produce (`/foundry/*`, `/salon/:id`, `/aurora/:id` and the rest of `OLD_ROUTE_PATHS`, `web/src/app/workspace/old-route-paths.ts`) redirect to their workspace tab. Any other address opens Home, which since 5.0 includes `/chats`, `/characters` and `/projects`.

## Labels on the rail, tabs and page headings

The screens are labelled plainly, with the house name after the label where the screen is the house feature itself ("plain first, house name after"). The table is `DEFAULT_TAB_META` in `lib/workspace/tab-meta.ts`: the rail (`lib/navigation/registry.ts`) reads each destination's `label` from it, a tab's static title is its `title`, and `<qt-page-title>` (`web/src/app/ui/page-title.ts`) draws the heading. The house names in the table above stay the vocabulary in code, docs and conversation.

| Rail row | Tab and heading | House name |
|---|---|---|
| **Characters** | Characters · Aurora | Aurora |
| **Chats** | Chats · The Salon | The Salon |
| **Scenarios** | Scenarios | — |
| **Console** | Console · Brahma (tab only) | Brahma |
| **Wardrobe**, **Inventory**, **Atlas** | Wardrobe, Inventory, Atlas (tab only) | — |
| **Custom Tools** | Custom Tools · Pascal's Workbench | Pascal's Workbench |
| **Projects** | Projects · Prospero | Prospero |
| **Files**, **The Scriptorium**, **My Photos** | the same | — |
| **Theme Editor** | Theme Editor · Calliope's Atelier | Calliope's Atelier |
| **Theme Gallery** | Theme Gallery · Calliope's Specimens | Calliope's Specimens |
| **Settings** | Settings · The Foundry (a deep link: Settings · *group*) | The Foundry |

## Personified-feature avatars

When a personified feature "speaks" via a synthetic message, its avatar lives at `public/images/avatars/<feature>-avatar.webp` (lowercase, hyphenated; e.g. `lantern-avatar.webp`). Referenced as `/images/avatars/<feature>-avatar.webp`; the `systemSender` → avatar/title table is `STAFF_AVATARS` / `STAFF_TITLES` in `lib/chat/staff-display-names.ts` (looked up by `staffAvatar(sender)` in `lib/ui/salon/message-avatar.ts`).

- **Always WebP.** Convert with `cwebp -q 82 -m 6 -mt in.png -o out.webp`, then delete the PNG — every byte ships with the app.
- **Adding a sender** means updating the `systemSender` Zod enum in `lib/schemas/chat.types.ts` **and** the matching `chat_messages` SQLite column, adding a row to `STAFF_AVATARS` (and `STAFF_TITLES` if the sender has an epithet) in `lib/chat/staff-display-names.ts`, and adding the value to `public/schemas/qtap-export.schema.json`.
- **The authoritative `systemSender` list is the enum in `lib/schemas/chat.types.ts`** — read it there rather than trusting a copy here. Per-sender responsibilities: `lantern` (image pipeline), `aurora` (avatar/wardrobe), `librarian` (Document-Mode + `doc_*`), `concierge` (dangerous-content), `host` (participation + autonomous-room), `prospero` (tool-use / connection-profile / Run-Tool bubbles; `private:true` runs hide via `targetParticipantIds`), `commonplaceBook` (memory-recall whispers, targeted), `ariel` (terminal PTY open/close), `carina` (renders with the **answerer's own** avatar — no `carina-avatar.webp`), `suparna` (Suparṇā's Post Office mail-delivery announcements — new letters in a character's vault `Mail/` folder), `pascal` (Pascal the Croupier's custom-tool (pseudo-tool) roll outcomes; the roll record lives in `pascalMeta`, posted server-side so a model cannot fudge a failure into a success; also the Inventory's equip / unequip / pick-up / give lines, `systemKind: 'inventory-change'`, which carry no `pascalMeta` — one per character per turn for the operator's dialog, a character's `inventory_*` calls and a custom tool's `inventory` effects together, and one of its own for each give).

## Terms

| Term | Meaning |
|---|---|
| **glyph** | The small mark that stands for a thing (a tag, a group, a project, an Atlas entry, an Inventory object) in a row, chip, badge or card: its SVG, else its emoji, else the surface's fallback. Drawn only by `<qt-glyph>` (`web/src/app/ui/glyph.ts`), edited by `<qt-glyph-editor>`, sanitised by `lib/glyph/`. Display only: no glyph reaches a model. See [frontend.md](rules/frontend.md) and [item-families.md](rules/item-families.md). |
| **history** | A project's, a group's or Quilltap General's running record: a `histories` row and the `Knowledge/History/` folder in the owner's store. Kept by `lib/history/`. See [scene-closing-and-history.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/scene-closing-and-history.md). |
| **rubric** | `Knowledge/History/instructions.md`: the operator's plain-language note on what counts as significant for a history (`embed: false`). |
| **sweep** | The daily `HISTORY_SWEEP` job that reads what is new in a history's source chats and files an entry (`lib/history/sweep.ts`). |
| **entry** | One dated document in a history (`Knowledge/History/<date>.md`), recorded by a `history_filings` row. |
| **standing facts** | `Knowledge/History/standing.md`: what is true now in a history's scope, carried in system block 1 by `lib/chat/context/standing-facts.ts`. Not the standing *instructions*. |
| **scene close** | The operator marking a stretch of one chat finished (`chat_scene_closes`, `lib/scene-close/`): `filed` with an all-seeing record, or `dismissed`. |
| **witnesses** | The characters who heard at least one message of an item's range, worked out by code (`heardByEachMessage` / `witnessesOfRange`, `lib/memory/extraction/window.ts`). |
| **emoji field** | A plain input whose value is a glyph's emoji, with `:shortcode:` entry: `<qt-emoji-field>` (`web/src/app/ui/emoji-field.ts`). Not the Salon composer or any Lexical editor. |
