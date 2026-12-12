# Developer rules

Quilltap's code is built on chokepoints: for most decisions there is one function allowed to make it, and usually a grep-test that fails when a second one appears. These files say where each door is. **Read the file for an area before changing code in it**, and never write a second copy of a decision beside its door.

The rules that apply to every task (spelling, voice, commits, hard stops) are in [CLAUDE.md](../../../CLAUDE.md). House names are in the [glossary](../GLOSSARY.md).

A new rule or chokepoint is added to the file for its area here (and to this index if it is a new section), not to CLAUDE.md.

## [The Commonplace Book (character memory)](memory.md)

Read before changing anything under `lib/memory/`, or any code that creates, edits, links, scores, recalls or deletes a memory.

- Admitting a memory: `admitCandidate`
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
- Provider fallback: `lib/llm/fallback`
- Inform delivery: `buildInformBlock`
- Established facts
- Character progressions: `lib/progressions/`
- Transcripts for a cheap LLM: speaker labels
- Automatic chat titles: `applyAutoTitle`
- Bubble avatars: the avatar timeline
- Carina (inline LLM queries)

## [Tools, tool loops and consoles](tools-and-consoles.md)

Read before adding or changing a tool in `lib/tools/`, a tool executor entry point, a tool loop, the Run Tool dialog, the research tools, or a console (Brahma, Calliope).

- Tool definitions and effects
- Tool permits: `resolveToolPermit`
- Who sees a tool result: `computeToolMessageTargets`
- Run Tool's parameter lists
- Consoles: the console engine plus a persona
- Tool loops before a chat exists: `mountPool`
- No silent tool loop: a stream, or an agent run
- Research: the research kit

## [Characters](characters.md)

Read before changing how a character is stored, read, archived or written, and before writing or generating any character field or system prompt.

- A character is one row plus one vault
- Archived characters are tombstones
- The default system prompt
- Character fields (by vantage point)

## [The Concierge and images](concierge-and-images.md)

Read before changing moderation state, refusal handling, uncensored routing, image generation calls, image bytes sent to a model, or dynamic backgrounds.

- A chat's Concierge posture
- Refusals and image failover
- Image bytes sent to a model
- Dynamic backgrounds (collages)

## [Document stores (the Scriptorium)](document-stores.md)

Read before changing how a document or store is read, written, named, moved or resolved for a character, project, group or chat.

- Reading and writing a document: `lib/documents/core/`
- Removing a file from a store: `removeLinkTx`
- Administering a store: `lib/mount-index/store-admin.ts`
- What a scan may delete
- Writing bytes into a store
- Paths inside a store
- Which stores a search covers
- Reach: what a character or a cast can see
- Store names, references and renames
- Quilltap Uploads and stray files

## [Wardrobe, Inventory, Atlas and scenarios](item-families.md)

Read before changing anything under `lib/wardrobe/`, `lib/inventory/`, `lib/atlas/` or `lib/scenarios/`, or the item-store kernel they share in `lib/mount-index/`.

- The wardrobe
- Outfit history and rollback
- The Inventory
- The Atlas
- Scenarios

## [API routes and the security boundary](api-and-security.md)

Read before adding or changing an API route, a WebSocket handler, anything that serves bytes, resolves a stored or model-supplied path, or fetches a URL on the server.

- API architecture
- The network boundary
- Untrusted paths, bytes and URLs

## [Data, background jobs and migrations](data-and-jobs.md)

Read before changing a schema, writing a migration, adding or changing a background job, writing raw SQL against chat messages, publishing a realtime hint, rewriting text in bulk (search and replace), or touching import, restore, backup or export.

- Background jobs
- Repositories
- The databases and the instance lock
- Realtime hints
- Data and schema changes
- Writing migrations
- Message search and compressed text columns
- Search and replace: `createTextMatcher`, the class handlers
- Import and restore
- Export exclusions

## [Front end](frontend.md)

Read before writing client code that fetches or mutates server state, adds a modal or a settings card, changes first-run setup, or builds a shared UI piece. Styling and themes are in [themes.md](themes.md).

- Client data fetching (TanStack Query)
- Workspace tab views
- Settings cards and settings links
- First-run setup
- Accessibility (WCAG 2.2 AA) and modals
- Sharing
- `<img>`, not `<Image>`

## [Themes and styling](themes.md)

Read before changing anything under `lib/themes/`, `lib/icons/`, `themes/bundled/`, `app/styles/`, the theme editor, the specimen gallery, or before adding a CSS class or CSS variable.

- `qt-*` semantic classes
- Undefined `qt-*` classes (lint gate)
- Undefined CSS variables (lint gate)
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

Read before adding a dependency or native module, changing the build, the standalone tarball or Docker, or reaching for a Next.js convention.

- Technology stack
- The filesystem boundary
- Layers: the layer map and its ratchet (`architecture/`)
- Runtime role: `lib/process/runtime.ts` (`isJobChild`, `hasParentChannel`, `jobChildEnvironment`)
- Process-wide state: `processSingleton`, `architecture/module-state-allowlist.json` and its gate
- Start-up phases: `SERVER_STARTUP_PHASES` (`lib/startup/phases/`), `runStartupPhases`, `runServerStartup`
- Shared helpers (`lib/utils/`): `createKeyedLock`, `createSingleFlight`, `createCache`, `writeFileAtomic` (`lib/files/`), `getErrorMessage` and `toError` (`lib/error-utils.ts`), `sleepSync`
- Next.js 16
- Plugin on/off state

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
- Planning large changes
