# Developer rules

Quilltap's code is built on chokepoints: for most decisions there is one function allowed to make it, and usually a grep-test that fails when a second one appears. These files say where each door is. **Read the file for an area before changing code in it**, and never write a second copy of a decision beside its door.

The rules that apply to every task (spelling, voice, commits, hard stops) are in [CLAUDE.md](../../../CLAUDE.md). House names are in the [glossary](../GLOSSARY.md).

A new rule or chokepoint is added to the file for its area here (and to this index if it is a new section), not to CLAUDE.md.

## [Fault classes: the questions to ask of every change](fault-classes.md)

Read before designing a feature or writing its spec, fixing a bug, giving existing code a new caller, or planning a port or rewrite. It belongs to no one area: it holds the questions that find which doors a change must go through, taken from the bugs found around 5.0.0.

- What can change while this runs
- What happens when a step fails
- Who else writes this, and who else reads it or keeps a copy
- Where else this runs, and on what data
- Zero, two, many, huge, slow
- Fixing a bug: the class, not the report
- Doors: finishing one, and known gaps
- Tests
- Ports and rewrites

## [The Commonplace Book (character memory)](memory.md)

Read before changing anything under `lib/memory/`, or any code that creates, edits, links, scores, recalls or deletes a memory.

- Admitting a memory: `admitCandidate`
- Extraction passes: calls together, admission in order
- Vectors and tiers: `memoryIndex`
- Deleting a memory: `retireMemories`
- Settings, time, scoring, recall and maintenance

## [The Salon turn](salon-turn.md)

Read before changing how a chat is created, how a turn is run, what goes into a prompt, or how a reply is streamed.

- Casting and opening a chat: `castChat`, `runOpening`
- Inherited chat settings: the ladder
- Recording an operator's post: `recordOperatorPost`
- Building a turn's context: `buildContext`
- Stream frames: `StreamFrame`
- Provider chunks: the OpenAI-style stream loop
- Provider fallback: `lib/llm/fallback`
- Inform delivery: `buildInformBlock`
- The Courier's checkpoint: `lib/llm/courier/checkpoint.ts`
- Document references: `buildTurnDocReferences`
- Established facts
- Character progressions: `lib/progressions/`
- Transcripts for a cheap LLM: speaker labels
- Names in text: the name roster
- Automatic chat titles: `applyAutoTitle`
- Bubble avatars: the avatar timeline
- Carina (inline LLM queries)
- Disguises: the ledger and rule 1

## [Tools, tool loops and consoles](tools-and-consoles.md)

Read before adding or changing a tool in `lib/tools/`, a tool executor entry point, a tool loop, the Run Tool dialog, the research tools, or a console (Brahma, Calliope).

- Tool definitions and effects
- Renaming or retiring a tool
- Reserved tool names: `isReservedToolName`
- Saved tool configuration: `loadSavedToolConfigs`
- Tool permits: `resolveToolPermit`
- Who sees a tool result: `computeToolMessageTargets`
- Calls that run together: `planToolCallSteps`
- Threading a tool-call turn: `buildAssistantToolCallMessages`
- Run Tool's parameter lists
- Consoles: the console engine plus a persona
- The Help chat's profile: `pickHelpCharacterProfile`
- Tool loops before a chat exists: `mountPool`
- No silent tool loop: a stream, or an agent run
- Research: the research kit
- Custom tools: the consult and its effects
- The post: who signs, whom it reaches

## [Characters](characters.md)

Read before changing how a character is stored, read, archived or written, and before writing or generating any character field or system prompt.

- A character is one row plus one vault
- Managed files and the doc tools
- Archived characters are tombstones
- The default system prompt
- Character fields (by vantage point)
- The outward door: what anyone is shown or told about a character

## [The Concierge and images](concierge-and-images.md)

Read before changing moderation state, refusal handling, uncensored routing, image generation calls, image bytes sent to a model, or dynamic backgrounds.

- A chat's Concierge posture
- Refusals and image failover
- Image profiles and their keys
- Image bytes sent to a model
- Dynamic backgrounds (collages)

## [Document stores (the Scriptorium)](document-stores.md)

Read before changing how a document or store is read, written, named, moved or resolved for a character, project, group or chat.

- Reading and writing a document: `lib/documents/core/`
- Removing a file from a store: `removeLinkTx`
- Administering a store: `lib/mount-index/store-admin.ts`
- Whether a store may be written to: `assertStoreWritable`
- What a scan may delete
- Indexing a file
- Writing bytes into a store
- Paths inside a store
- The doc tools' scopes
- Which stores a search covers
- Reach: what a character or a cast can see
- Store names, references and renames
- Quilltap Uploads and stray files
- The Library browser: one browser, a view per screen
- A document's link policy: `policyFor`

## [Wardrobe, Inventory, Atlas and scenarios](item-families.md)

Read before changing anything under `lib/wardrobe/`, `lib/inventory/`, `lib/atlas/` or `lib/scenarios/`, or the item-store kernel they share in `lib/mount-index/`.

- The wardrobe
- Outfit history and rollback
- The Inventory
- The Atlas
- Scenarios
- Disguises

## [API routes and the security boundary](api-and-security.md)

Read before adding or changing an API route, a WebSocket handler, anything that serves bytes, resolves a stored or model-supplied path, or fetches a URL on the server.

- API architecture: route files under `server/routes/`, the generated route table
- The network boundary
- Untrusted paths, bytes and URLs
- Child processes

## [Data, background jobs and migrations](data-and-jobs.md)

Read before changing a schema, writing a migration, adding or changing a background job, writing raw SQL against chat messages, publishing a realtime hint, rewriting text in bulk (search and replace), or touching import, restore, backup or export.

- Background jobs
- Repositories
- Transactions: `unitOfWork`, the tables of a unit of work, and `withAsyncTransaction`
- The databases and the instance lock
- Realtime hints
- Data and schema changes
- Writing migrations
- Message search and compressed text columns
- Search and replace: `createTextMatcher`, the class handlers
- Import and restore
- Export exclusions

## [Front end](frontend.md)

Read before writing client code: anything under `web/`, or a `lib/` module only the browser uses. Styling and themes are in [themes.md](themes.md).

- The Angular app: `web/`, `angular.json`, `npm run build:web`, `npm run test:web`; end-to-end specs in `web/e2e/` (`npm run test:e2e`)
- Client data fetching (TanStack Query)
- Workspace tab views
- Workspace tab titles
- The workspace address
- The chord door
- The caret and the composer
- The narrow layout
- Help links
- Settings cards and settings links
- First-run setup
- Accessibility (WCAG 2.2 AA) and modals
- Glyphs and emoji fields
- Sharing
- Diagram fences

## [Themes and styling](themes.md)

Read before changing anything under `lib/themes/`, `lib/icons/`, `themes/bundled/`, `web/src/styles/`, the theme editor, the specimen gallery, or before adding a CSS class or CSS variable.

- `qt-*` semantic classes
- Undefined `qt-*` classes (lint gate)
- Undefined CSS variables (lint gate)
- The narrow layout's CSS
- Generated variable files
- The compiled `qt-*` layer
- Bundle format
- The icon registry
- Bundled and installed themes
- Architecture
- Drafts, the preview and the client engine
- Draft operations
- The code editor
- Specimens and the inspector
- The CLI's engine

## [Platform and stack](platform.md)

Read before adding a dependency or native module, or changing the server, the build, the standalone tarball or Docker.

- Technology stack
- The filesystem boundary
- Layers: the layer map and its ratchet (`architecture/`)
- Runtime role: `lib/process/runtime.ts` (`isJobChild`, `hasParentChannel`, `jobChildEnvironment`)
- Process-wide state: `processSingleton`, `architecture/module-state-allowlist.json` and its gate
- Start-up phases: `SERVER_STARTUP_PHASES` (`lib/startup/phases/`), `runStartupPhases`, `runServerStartup`
- Shared helpers (`lib/utils/`): `createKeyedLock`, `createSingleFlight`, `createCache`, `writeFileAtomic`, `defineJsonStore` and `createStagedSwap` (`lib/files/`), `getErrorMessage` and `toError` (`lib/error-utils.ts`), `sleepSync`
- The CLI's generated bundles
- The server: `server/main.ts`, `handleRequest` (`server/app.ts`), `server/http/pages.ts` (`PagesSource`); `npm run dev`'s Angular dev server: `server/dev-supervisor.ts`, `server/dev-angular.ts`
- The server's build and the shipped tree
- Plugin on/off state
- Plugin loading

## [Help pages](help-docs.md)

Read before writing or changing a file in `help/`.

- Voice: plain English, not the house voice
- Writing for someone new to AI chat
- Accuracy: check each statement against the code
- The page format the tests check

## [Workflow: releases, bugs, packages, plugins, help files](workflow.md)

Read before working out what changed since a release, filing or fixing a bug, filing an enhancement, changing anything under `packages/` or `plugins/`, writing a help file, or planning a large change.

- The last release
- Filing bugs
- Filing enhancements
- `packages/` changes
- Plugin changes
- Help files
- The commit command and the pre-commit hook
- Gates
- Planning large changes
