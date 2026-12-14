# Quilltap Roadmap

This document tracks planned features and improvements for Quilltap.

New planned work is filed as a GitHub issue with the Enhancement form, which follows the shape of the specs in this folder. A design too long for an issue is still written here, and its issue links to it. See [Filing enhancements](../rules/workflow.md#filing-enhancements).

## Planned Features

### Game and State (Pascal the Croupier)

- [ ] Document the new incarnation of the game and state system
- [x] Researched consults and the `file` effect — a custom tool's `llm` block may declare a reach (`chat` or `instance`) and be answered by a read-only research loop that sees the conversation and invents consistently with what the stores establish; a new effect files an answer as a document in a store; a consult nothing reads is not run (design: [pascal-researched-consult.md](complete/pascal-researched-consult.md)) — implemented 4.15-dev

### Plugin architecture (The Foundry)

- [ ] Ability to have simplified architecture for:
  - [x] connection profiles/images/embedding (design: [refactor-4-17-profile-kernel.md](complete/refactor-4-17-profile-kernel.md)) — complete 2026-12-11
  - [ ] API

### Chat & Conversation (The Salon)

- [ ] Character checkpointing (backups of a character at a certain point in time)
- [ ] The running history, and scene closing — a project or a group keeps a history: a daily sweep reads what is new in its chats, files what its rubric calls significant as a dated entry in a `Knowledge/History/` folder, and proposes world changes for standing facts that every character in scope carries; the operator reviews afterwards, and can close a stretch of a chat by hand to say exactly who learns what (design: [scene-closing-and-history.md](scene-closing-and-history.md))
- [x] Disguises — a "virtual character" kept in a tiered `Disguises/` folder that the operator puts on a seated character for one chat: the room meets another name, identity, description, appearance and portrait, announced by the Host as a departure and an arrival or as a reveal; offered in the Salon and in New Chat, Add Character and Merge From; with an optional outfit, a redrawn avatar and its own post. Begins with one door for a character's outward facts, a refactor that stands alone (design: [disguises.md](complete/disguises.md)) — designed and implemented 2026-12-02
- [ ] "Visual Novel" options
- [X] Almost everything needs a way to handle "dangerous" (largely uncensored) content
  - [ ] Further: user-determined danger paths (e.g., this talks about politics, I don't want to talk about politics) in addition to the general "most providers won't handle this" rails
- [x] Deus Ex Machina — mark a composer line as established fact (`/deus`, ⌘/Ctrl+Shift+Enter) or post a speakerless fact from the Insert Announcement dialog; framed for every model as true and known to all, never named to them; reaches absent seats, summaries and memories (design: [deus-ex-machina.md](complete/deus-ex-machina.md)) — implemented 4.12-dev; complete 2026-11-29
- [x] Composer `#` document references — type `#` to point a message at a Scriptorium document; the model is told where it is, or handed its text when it cannot use tools — implemented 4.15-dev; complete 2026-11-29
- [x] SQLCipher driver to `better-sqlite3-multiple-ciphers` 13 — Node-API prebuilds, no compile anywhere, CLI ABI heal retired, Docker image pruned to one binary; no shell/server gate by decision
- [ ] Diagrams, iteration 2 (iteration 1 renders diagrams live in the Salon; nothing is saved)
  - [ ] Render on the server: Graphviz with the same WASM in Node, Mermaid with a headless Chromium/Playwright page (or a Mermaid build that works without a DOM, if one is mature by then)
  - [ ] "Save diagram" to the gallery or a store through the existing image and file chokepoints (and the LLM image budget if a diagram is ever sent back to a vision model)
  - [ ] A repair loop: on a parse failure, one cheap-LLM call with the error asks for a corrected source, shown as a suggestion, never silently rewritten into the transcript
  - [ ] Diagrams in Document Mode, the Scriptorium preview and help topics

### LLM Integration (The Foundry)

- [ ] Tool management UI - Settings interface to enable/disable individual tools
  - [ ] per connection profile
- [ ] Add Google embeddings
- [ ] Add prompt guidelines for all image generators that have them

### Content & Worldbuilding (The Commonplace Book)

- [x] The Atlas — named things that are not characters (a vehicle, a house, a place) in four tiers of `Atlas/` Markdown entries: told to the characters who can reach them when named, chipped for the operator on first mention, and handed to the image prompt crafters as a reference
- [X] Worldbook/Lore system (gradually being made out of the Atlas)

### Characters (Aurora)

- [x] The home page portrait card: the full connection-profile name (no longer cut off at six rem), group badges with Quilltap tooltips through one `GroupMembershipBadge` shared with the Aurora header, and the progressions under way with a meter and the time left (design: [portrait-card-groups-progressions.md](complete/portrait-card-groups-progressions.md)) — implemented 4.19-dev, 2026-12-13
- [x] Pronoun guidance from the Wardrobe row menu — a **Pronoun guidance** submenu on a wardrobe item's `⋮` menu sets who the item is offered to without opening the editor; on an outfit, a prompt offers to make the same change to its pieces (design: [wardrobe-pronoun-guidance-menu.md](complete/wardrobe-pronoun-guidance-menu.md)) — implemented 4.16-dev, 2026-12-02
- [X] AI direct character edit
  - [X] Optionally can adjust or delete memories
- [x] Roleplay character latitude — a fixed section for every roleplay character (invent within what is established, be played as written, carry their own troubles), a kind-aware recall rule, the same latitude for a roleplay Carina answerer, and a never-invent rule for Brahma (design: [roleplay-character-latitude.md](complete/roleplay-character-latitude.md)) — implemented 4.14-dev; live V4test eval done 2026-11-18; complete 2026-11-29
- [x] Guarding in-chat writes to managed fields: a character reading or writing her own core files, `Prompts/` or `Scenarios/` through the doc tools is handed that field's rules; another character's core files are read-only to her; a project's or group's `instructions.md` and other settings files are the operator's alone (design: [vault-4-15-managed-field-write-guidance.md](complete/vault-4-15-managed-field-write-guidance.md)) — implemented 4.15-dev; complete 2026-11-29 (not checked live)

### External Integrations

#### Prospero

- [ ] General SSE-based MCP support improvements
- [ ] Python script support

### Calliope: Themes & UI

- [X] Calliope Live — themes made in the app: the version 2 bundle and engine, the Atelier with live preview, typed controls, assets and manifest, custom CSS, specimens and inspect, and Calliope herself as the Atelier's assistant
- [X] Retired `@quilltap/theme-storybook` and `create-quilltap-theme`: the Atelier and its specimen gallery replace the Storybook preset; `quilltap themes create` writes the Atelier's blank bundle itself; the qt-* layer is compiled in memory for the styled-by table only. Both packages deprecated on npm, nothing unpublished
- [X] **The theme author's guide** — [help/making-a-theme.md](../../../help/making-a-theme.md) (2026-11-16). Written from the Atelier's reference page and the code; not yet walked through against a running instance
- [ ] Layout variants — themes that change layout, not only appearance (no design yet)
- [x] Emoji fields and SVG glyphs — `:smile:` shortcodes, with the composer's suggestion menu, in every plain field that expects an emoji; and an optional SVG that stands in for the emoji on tags, groups, projects, Atlas entries and Inventory objects, through one sanitiser, one renderer and one editor (design: [emoji-fields-and-svg-glyphs.md](complete/emoji-fields-and-svg-glyphs.md))

### Refactor programmes

- [x] Refactor 4.17 — fourteen specs from the deep-refactor audit of 2026-12-07, with the owner's sixteen decisions, a suggested order, the 61 bugs filed (#470–#530) and what was examined and left alone (index: [refactor-4-17.md](complete/refactor-4-17.md); order and ledger: [refactor-4-17-runbook.md](complete/refactor-4-17-runbook.md), run with `/refactor-4-17`) — complete 2026-12-13
  - [x] one plugin SDK, one contract, one loader — complete 2026-12-09
  - [x] first-party plugins built in-tree; the provider kit — complete 2026-12-08
  - [x] one instance core for the server and the CLI — complete 2026-12-08
  - [x] the CLI as a tool for agents and people — complete 2026-12-09
  - [x] profiles: three tables, one code path — complete 2026-12-12
  - [x] one instance-settings store; one inheritance rule — complete 2026-12-12
  - [ ] one identity for a stored file; one Library browser
  - [x] data-model leftovers — complete 2026-12-09
  - [x] the API's contract as data — complete 2026-12-11
  - [x] server layering and process state — complete 2026-12-11
  - [x] shared utilities — complete 2026-12-11
  - [x] workspace navigation: titles, address bar, search, narrow screens, shortcuts — complete 2026-12-10
  - [x] dialogs, feedback and wording — complete 2026-12-10
  - [x] gates and tooling — complete 2026-12-12
- [x] Refactor 4.12 — seven deep-refactor specs for what the 4.12-dev cycle touched, ranked and with the things examined and left alone — complete 2026-11-29
  - [x] one document core for the operator routes and the `doc_*` tools
  - [X] one image transport budget on the way to a provider
  - [x] one tier walk: reach, location and order settled once
  - [x] Salon stream frames as a tagged union — Phase 3 done 2026-11-29: the agent surfaces speak frames, the legacy bag is gone
  - [x] the browser family finished, and `FileBrowser` retired — Phases 4–5 done 2026-11-29
  - [x] one recursive watcher core under both filesystem watchers
- [x] Refactor 4.13 — eleven specs from the whole-tree audit — complete 2026-11-29 with the mount-index delete path
- [x] Background jobs in priority lanes — one table ranks every job type into four lanes (foreground, indexing, conversation, backfill) so titles, scene state and images run before memory work and rebuilds run last; the Tasks Queue card shows each task's lane (design: [complete/jobs-4-15-priority-lanes.md](complete/jobs-4-15-priority-lanes.md)) — implemented 4.15-dev; complete 2026-11-29
- [x] Refactor — the character repository, the vault and Aurora's writes: one store-backed base; one declarative vault layout table; stable prompt and scenario ids; per-item sub-collection writes; derived strict API schemas; vault health and repair; the startup heal that could blank a vault (#148) (projects and groups stay on their own engine — Phase 7's gate failed)
- [x] Refactor — the Green Room, casting and the opening: `POST /api/v1/chats` returns after casting; dressing, packing, announcing and the greeting run as one stoppable, resumable opening narrated inside the Salon over the chat's own stream; the greeting is a real turn (the Salon's prompt, recall, fallback and finalizer, streamed live); one `seatArrival` for chat start, joins and merges, every arrival announced and drawn; server-side casting defaults and a query-backed, single-mount New Chat dialog — implemented and verified live 2026-11-09
- [x] The Foundry, rebuilt — a logical settings page with search: ten plain-named groups in a left rail replace the eight persona tabs; every card wears its persona's badge and the Foundry hub becomes a persona lens over the same page; one registry (`lib/settings/registry.ts`) is the only list of cards and the resolver for every settings URL, with a test that holds the help docs' links to it; a search field narrows groups and cards in place; a required attention strip picks the default group; Connections is organised by provider (one card per provider with its key and every profile that uses it, a By kind toggle keeping today's four cards); Brahma becomes a Foundry subsystem; old `?tab=&section=` links resolve forever

### Virgil: Setup & Onboarding

- [X] Setup wizard
  - [ ] Works well enough with simple, low-cost or local LLMs (e.g., Mistral or Qwen)
- [ ] Application web page and useful help and videos hosted there

## Completed specs

Finished specs move to [complete/](complete/). The specs closed before 4.14.0 were removed in 4.16-dev; every one of them is in the `4.15.0` tag. Code comments and older changelogs still cite some of them by path (`docs/developer/features/complete/<name>.md`). To read one:

```bash
git show 4.15.0:docs/developer/features/complete/<name>.md
```

To list them all:

```bash
git ls-tree --name-only 4.15.0 docs/developer/features/complete/
```

## Completed in v2.10.0 and earlier

See [CHANGELOG_V2.md](../../changes/CHANGELOG_V2.md) for details on v2.10.0 and earlier releases.
