# Development Guide

This document covers the development setup and project structure for Quilltap.

## Project Structure

```text
quilltap/
├── app/                      # Next.js App Router pages (the API is in server/routes/)
│   ├── about/                # About page
│   ├── aurora/               # Character UI (was /characters)
│   ├── calliope/             # The Atelier theme editor
│   ├── characters/           # Legacy redirect to /aurora
│   ├── chats/                # Legacy redirect to /salon
│   ├── custom-tools/         # Pascal's Workbench (custom pseudo-tool editor)
│   ├── dashboard/            # Dashboard / home
│   ├── files/                # Files browser
│   ├── foundry/              # Legacy redirect to /settings
│   ├── generate-image/       # Standalone image-generation page
│   ├── personas/             # User persona management
│   ├── photos/               # Character photo gallery
│   ├── profile/              # User profile
│   ├── projects/             # Legacy redirect to /prospero
│   ├── prospero/             # Projects / agentic UI (was /projects)
│   ├── salon/                # Chat UI (was /chats)
│   ├── scenarios/            # Scenario editing surface
│   ├── scriptorium/          # Document stores UI
│   ├── settings/             # The Foundry settings page: ten groups, search, persona lenses
│   ├── setup/                # First-run setup wizard
│   ├── styles/               # qt-* utility class stylesheets
│   ├── tools/                # Tools admin / inspection
│   ├── unlock/               # Locked-mode unlock screen
│   ├── workspace/            # Tabbed two-pane workspace shell (the default surface)
│   ├── globals.css           # Root styles and Tailwind imports
│   ├── layout.tsx            # Root layout (providers, themes, fonts)
│   └── page.tsx              # Public landing page
├── components/               # Reusable UI components
│   ├── agent-stream/         # Live tool-loop progress (AgentRunLog)
│   ├── atlas/                # The Atlas: named-thing editors and pickers
│   ├── brahma-console/       # Brahma Console surface
│   ├── character/            # Character editor pieces
│   ├── characters/           # Character list / cards
│   ├── chat/                 # Salon: chat surface, Lexical composer, tool palette
│   ├── code-editor/          # Prism-tokenized code editor
│   ├── custom-tools/         # Pascal's Workbench pieces
│   ├── dashboard/            # Dashboard cards
│   ├── files/                # File pickers / file UI
│   ├── help-chat/            # In-app help chat
│   ├── homepage/             # Marketing / homepage components
│   ├── image-profiles/       # Image-profile pieces (options panel, LoRAs, picker)
│   ├── images/               # Image gallery and tile components
│   ├── import/               # Import wizard pieces
│   ├── inventory/            # Pascal's Inventory UI
│   ├── item-browser/         # Browser shared by Wardrobe, Inventory and Atlas
│   ├── layout/               # Layout shells, sidebars
│   ├── library/              # The Library browser: one store browser, a view per screen
│   ├── markdown-editor/      # Lexical-based editor wrapper
│   ├── memory/               # Commonplace Book UI
│   ├── new-chat/             # New-chat dialog and dropdowns
│   ├── profile/              # User profile pieces
│   ├── profiles/             # The one profile editor: shell, host, kind bodies
│   ├── providers/            # React context providers
│   ├── quick-hide/           # Concierge quick-hide UI
│   ├── search/               # Search surface
│   ├── settings/             # Settings card bodies (mapped by id in cards.tsx)
│   ├── setup-wizard/         # First-run wizard pieces
│   ├── startup/              # Startup / loading components
│   ├── state/                # Client-side state components
│   ├── tabs/                 # Tab navigation
│   ├── terminal/             # Ariel terminal UI
│   ├── theme-editor/         # Calliope Atelier pieces
│   ├── tags/                 # Tag UI
│   ├── tools/                # Tool palette / tool admin
│   ├── ui/                   # Generic UI primitives (Avatar, Badge, Button, …)
│   ├── wardrobe/             # Wardrobe / outfit pieces
│   └── workspace/            # Workspace shell: panes, tab strip, toolbar bridge
├── lib/                      # Domain logic and utilities (large; see lib/ for full list)
│   ├── api/                  # Middleware + response helpers (createContextHandler, withActionDispatch, etc.)
│   ├── api-keys/             # Pepper Vault API-key storage (Saquel)
│   ├── agent-runs/           # Registry and log lines for live tool loops
│   ├── atlas/                # The Atlas: named things per tier (location, pool, matching, prompt section)
│   ├── auth/                 # Single-user session
│   ├── background-jobs/      # Job queue + forked child worker (see BACKGROUND_JOBS_CHILD.md)
│   ├── backup/               # Backup / restore logic
│   ├── brahma-console/       # Brahma: character-less LLM surface + read-only SQL
│   ├── calliope/             # Atelier theme-editing assistant
│   ├── characters/           # Character repository binding, vault layout table (vault/layout.ts), archive/rehydrate
│   ├── chat/                 # Salon: context-manager, turn-manager, tool execution
│   ├── database/             # SQLite connection management (encrypted)
│   ├── doc-edit/             # Document Mode core (open / save / rename / delete)
│   ├── doc-references/       # `#` document references in the composer
│   ├── documents/core/       # The one read / write / rename / delete / create path for store documents
│   ├── embedding/            # Embedding providers and helpers
│   ├── encryption.ts         # Crypto primitives
│   ├── export/               # .qtap export
│   ├── file-storage/         # Local-filesystem storage manager
│   ├── foundry/              # Subsystem definitions and hub helpers
│   ├── help/, help-chat/, help-guide/  # User-help docs and in-app help chat
│   ├── image-gen/            # Image generation pipeline (Lantern)
│   ├── import/               # .qtap and SillyTavern import
│   ├── inventory/            # Pascal's Inventory: per-tier objects, equip, refs, prompt section
│   ├── llm/                  # LLM utilities (formatting, pricing, streaming, logging)
│   ├── logger.ts, logging/   # Centralized logger
│   ├── memory/               # Commonplace Book (memory + embeddings)
│   ├── mount-index/          # Scriptorium mount-points and document-store index
│   ├── pascal/               # Pascal the Croupier: custom-tool loading, rolls, side effects
│   ├── plugins/              # Plugin registry and loader
│   ├── post-office/          # Suparṇā: inter-character mail
│   ├── progressions/         # Character progressions: derivation engine and prompt section
│   ├── prompts/              # Built-in system-prompt templates
│   ├── query/                # TanStack Query keys, fetcher, provider
│   ├── realtime/             # Invalidation bus, WebSocket handler, topic map (hints only, never data)
│   ├── repositories/         # DB repositories (single source of truth for tables)
│   ├── schemas/              # Zod schemas and TS types
│   ├── scriptorium/          # Document-store helpers
│   ├── share-utils.ts        # The one door to navigator.share and the shell's share bridge
│   ├── search-replace/       # Bulk search-and-replace tool support
│   ├── services/             # Cross-cutting services (host-notifications, librarian-notifications, chat-message, …)
│   ├── sillytavern/          # SillyTavern card import/export
│   ├── settings/             # Settings-card registry and settings links (registry.ts, hrefs.ts)
│   ├── tags/, tokens/, validation/  # Misc utilities
│   ├── terminal/             # Ariel: PTY terminal sessions
│   ├── themes/               # Theme registry + bundle loader + Ed25519 crypto
│   ├── tools/                # LLM tool definitions and handlers (doc_*, self_inventory, search, …)
│   ├── wardrobe/             # Wardrobe / outfit logic
│   └── workspace/            # Workspace tab model, deep-link → tab resolution
├── help/                     # User documentation (Markdown, built to MessagePack)
├── migrations/               # Database migration scripts and migration-only files
├── plugins/                  # Plugin source code
│   └── dist/                 # Each plugin: its source, manifest and built index.js (loaded at runtime)
├── packages/                 # Published npm packages (plugin development, the CLI)
│   ├── plugin-sdk/           # The plugin SDK (@quilltap/plugin-sdk)
│   └── quilltap/             # The quilltap CLI (npx quilltap)
├── themes/                   # Bundled and built themes
│   └── bundled/              # 6 .qtap-theme bundles (art-deco, earl-grey, great-estate, madmans-box, old-school, rains)
├── hooks/                    # Custom React hooks
├── types/                    # TypeScript type augmentations
├── __tests__/                # Jest test files (unit and integration)
├── __mocks__/                # Test mocks for auth, providers, etc.
├── docs/                     # Documentation (API, deployment, backup guides)
│   └── developer/features/   # Feature roadmap (with completed/ subdir)
├── docker/                   # Docker configuration (entrypoint script)
├── first-startup/            # First-startup helper assets
├── scripts/                  # Utility scripts (migrations, cleanup, builds)
├── public/                   # Static assets (icons, manifest, schemas)
├── website/                  # Website assets (images, splash graphics)
├── logs/                     # Application log files (created when LOG_OUTPUT includes file; git-ignored)
├── Dockerfile                # Production Docker build
├── Dockerfile.ci             # CI Docker build
├── server/                   # The server (`npm run dev` loads server/main.ts through Vite)
│   ├── main.ts               # Listener, lifecycle, start-up, WebSocket upgrades; hands pages to Next.js
│   ├── start.ts              # The start order: Next prepares, start-up runs, upgrades, listen
│   ├── load-env.ts           # First import of main.ts: loads .env* before any lib/ module
│   ├── app.ts                # handleRequest: origin gate → router or pages → security headers → compression
│   ├── http/                 # Router, generated route table, Node bridge, pages handler, headers, compression
│   └── routes/               # The API: one route.ts per URL under /api (mostly v1/)
├── vite.config.mts           # The server's dev and production build (Vite)
├── .swcrc                    # How Jest compiles TypeScript and JavaScript (@swc/jest)
├── jest.config.ts            # Jest unit test configuration
├── jest.integration.config.ts # Jest integration test configuration
├── tailwind.config.ts        # Tailwind CSS configuration
├── eslint.config.mjs         # ESLint configuration
├── eslint-quilltap-plugin.js # Project-local ESLint rules (e.g., the "Quilltap" spelling rule)
├── quilltap-spelling.js      # The "Quilltap" misspelling pattern, shared by the ESLint rule and the repo-wide sweep
├── knip.json                 # Knip dead-code config
├── tsconfig.json             # TypeScript configuration
└── package.json              # Dependencies and npm scripts
```

## Development Workflow

### Prerequisites

- **Node.js 24.15 or later** (LTS). The floor is the Angular CLI's (`@angular/cli` 22 wants `^22.22.3 || ^24.15.0 || >=26.0.0`): on an older 24, `npm run build:web`, `npm run dev:web` and `npm run test:web` stop with exit code 3 before they do anything. `engines.node` in the root `package.json` says the same.
- **SQLite with ChaCha20-Poly1305 encryption** (automatic with better-sqlite3-multiple-ciphers, from SQLite3 Multiple Ciphers) — note that the standard `sqlite3` CLI cannot open Quilltap's encrypted database files; use `npx quilltap db` for direct database access
- **File storage**: Local filesystem

### Running Locally

```bash
# Install dependencies
npm install

# Build plugins (required before first run)
npm run build:plugins

# Start the development server
npm run dev

```

The application will be available at [http://localhost:3000](http://localhost:3000)

`npm run dev` runs `server/dev-supervisor.ts`, which starts the development server, `node server/dev.mts` (plain Node, not tsx). That process creates a Vite dev server (`vite.config.mts`) and loads `server/main.ts` through Vite's module runner once: one process serves the API, the pages and both WebSockets on one port.

- **A saved change to a route or a `lib/` module is served by the next request**, with no restart: `server/main.ts` imports `server/app.ts` again for every request, and Vite re-runs the changed module and what imports it. The process keeps its databases, the instance lock, the job child and open terminals. State that must outlive a re-run module goes through `processSingleton` ([platform.md](rules/platform.md#process-wide-state)).
- **A change to a file `server/dev-restart.ts` lists** (`server/main.ts`, `server/dev.mts`, `vite.config.mts`, `server/externals.json`, and the `server/` files `main.ts` imports) restarts the process: the supervisor stops it with SIGTERM (an ordinary graceful shutdown) and starts it again. If the restarted server fails within ten seconds, the supervisor waits for the next change to a listed file; a fix in any other file does not wake it, so save a listed file (or stop and start `npm run dev`).
- **Some running things keep the code of the copy that created them until a restart**, because they are made once per process and a re-run module does not replace them: start-up code under `lib/startup/` (held by `main.ts`, takes effect at the next start); the run function of each interval scheduler (`createIntervalScheduler`, until the scheduler is stopped and started again); the job dispatcher's claim-loop and stuck-sweep timers (until the dispatcher is restarted, which a job-child restart for a code change does); the PTY manager instance (`lib/terminal/pty-manager.ts`) and the terminals it holds; the document-event bridge the Scriptorium watcher subscribes once (`lib/mount-index/watcher.ts`), and each store's filesystem watcher.
- **The job child** runs its own copy of the code from TypeScript (`node --import tsx`). A change under `lib/` or `migrations/` that the child can load (everything outside the layer map's `ui` layer, `server/dev-job-child-source.ts`) restarts it: the claim loop stops, the restart waits for the jobs it is running to finish, however long they take, and then forks a new child. A restart for a code change never fails a job or spends one of its attempts.
- **The pages come from the Angular dev server**, `ng serve`, which the supervisor starts itself (`server/dev-angular.ts`) on 127.0.0.1, 1,200 above Quilltap's own port (4200 for 3000, 4205 for 3005), and the server relays to; its lines are marked `[ng]`. A save under `web/src` reaches the open page. A restart of the server leaves it running. While it makes its first build, a page says so and tries again by itself. If something already answers at that address, `npm run dev` uses it and starts none. Two servers running at once each have their own, as long as each has its own `PORT` (and data directory). A change to `angular.json` or the supervisor's own files needs `npm run dev` stopped and started. With `QUILLTAP_UI=react`, no Angular process is started, and Next.js serves the pages and reloads them as you edit. Open Quilltap at its own port, never at that one: the Angular dev server has no API, and a page opened there stays on "Loading…". The terminal says so: the supervisor replaces `ng`'s "Local:" line with Quilltap's address (`ngLineForTerminal`).
- Ctrl-C, SIGTERM to the supervisor, or closing the terminal (SIGHUP) stops every process, even in the middle of a restart. With a page of the React app open in a browser, Next's reload socket holds the HTTP drain open, so a stop or a restart waits about five seconds.

The server binds `127.0.0.1` unless `QUILLTAP_HOST` / `--host` says otherwise (the Docker image sets `QUILLTAP_HOST=0.0.0.0`, and `HOSTNAME` beside it). `HOSTNAME` alone counts only when it holds an IP address or `localhost`, so a shell that exports the machine's name does not move the bind (`lib/net/bind-address.ts`). Every API request and WebSocket upgrade passes one origin gate (`checkRequestOrigin`, `lib/api/request-origin.ts`): an unknown `Host` is refused, so testing from another device or a custom host name means adding it to `QUILLTAP_ALLOWED_HOSTS` (or `BASE_URL`). There are no CORS headers. See [help/network-access.md](../../help/network-access.md).

### Running with Docker

```bash
# Run from Docker Hub
docker run -d --name quilltap -p 3000:3000 -v ~/.quilltap:/app/quilltap foundry9/quilltap

# View logs
docker logs -f quilltap
```

A container can only see host paths bound into it at creation. Database-backed
document stores live in the data directory and ride along, but **filesystem and
Obsidian stores point anywhere on the host and need their own binds** — without
them the store lists its folders (that listing comes from the cached mount index)
while every operation touching real bytes fails. `npm run start:docker`
enumerates the instance's filesystem stores and binds each path-identically;
`--instance NAME` resolves the data directory from the instance registry (and
unlocks an encrypted instance for enumeration), `--recreate` replaces an existing
container (binds are fixed at creation, so this is the only way to change them),
and `--no-store-mounts` opts out. To inspect or hand-assemble the plan:

```bash
npx quilltap stores docker-mounts --format args
```

See [CLI.md](CLI.md#the-bind-planner) for the planner's rules (collapsed duplicates,
nested-path drops, skipped non-existent paths, and the Windows refusal).

### Running with the Desktop App (Electron)

#### The Angular app (5.0 port)

The Angular app that replaces the React UI at 5.0 lives in `web/` (`angular.json` is at the repository root; there is one `package.json`). It has been the default since the 5.0 cutover's second step; `QUILLTAP_UI=react` still serves the React app until that is deleted. The browser always talks to the Node server, never to the Angular dev server, so there is one origin and nothing to configure on the Angular side.

```bash
# Development: Quilltap and, as its child, the Angular dev server (ng serve,
# 127.0.0.1:4200, or 1,200 above PORT). Every non-API request and the reload socket are relayed to it.
npm run dev

# The React app instead (Next.js; no Angular process)
QUILLTAP_UI=react npm run dev

# The Angular dev server by itself, on 4200; a later `npm run dev` on port 3000 uses it
npm run dev:web

# Production: npm run build makes the React pages, the server (dist/server) and
# the Angular app (dist/web), which the server answers with as static files
npm run build
npm start

# The Angular app alone; neither build removes the other's output
npm run build:web

# The app's unit specs (Vitest through ng test); web/**/*.spec.ts beside each file
npm run test:web
```

| Variable | Meaning |
|---|---|
| `QUILLTAP_UI` | `angular` (the default) or `react` (Next renders the pages; goes when React is deleted). Any other value stops the server at start. Read once, at start (`resolveUi` in `server/ui-choice.ts`, called by `server/main.ts`, and by `npm run dev` to know whether to start `ng serve`). May be set in a `.env` file. |
| `QUILLTAP_NG_DEV_URL` | Where `ng serve` listens, in development. Default: 127.0.0.1, 1,200 above `PORT` (`http://127.0.0.1:4200` for 3000; `defaultNgDevUrl` in `server/ui-choice.ts`). `npm run dev` starts it there when the address is `http:` on this machine; for any other address it expects one to be running. |

- In production with the Angular app, the server looks for the build's `index.html` in `web/` (the release package's layout) and then `dist/web/` (a checkout, where `ng build` writes it), and will not start without one. The files are listed once at start, so build before starting, and restart after a rebuild.
- In development a page request answers 503 while the dev server `npm run dev` started is still building, and 502 when it has stopped or none is running; the text says what to do.
- The Angular CLI refuses a Node below the floor given above. `npm run dev` then starts no Angular dev server: the API answers, and the terminal and every page say which Node is running, which is needed and how to switch.
- The two UIs cannot run against one instance from two servers at once: the instance lock refuses the second. Stop one server before starting the other, or give each its own `QUILLTAP_DATA_DIR`.
- `ng build` type-checks the app and its templates (`strictTemplates`); `npx tsc` and Jest leave `web/` alone, and `npm run lint` lints it with `angular-eslint`. The rules are in [rules/frontend.md](rules/frontend.md#the-angular-app-50-port).

A local preview entry for the Angular app on the V4test scratch instance goes in `.claude/launch.json` (untracked, so each machine adds it). Copy the existing `quilltap-v4test` entry (port 3005), which already points at V4test, and change the name and the port; the instance, and however that entry names it, stay as they are. Stop `quilltap-v4test` before starting this one (one server per instance).

```json
{
  "name": "quilltap-v4test-angular",
  "runtimeExecutable": "npm",
  "runtimeArgs": ["run", "dev"],
  "port": 3006,
  "env": {
    "PORT": "3006",
    "QUILLTAP_DATA_DIR": "<V4test's directory, as the quilltap-v4test entry gives it>"
  }
}
```

The Quilltap desktop app (Electron shell) lives in a separate repository. This repo produces the standalone tarball that the shell, and the `quilltap` npm package, download and run; see [Building the release tarball](#building-the-release-tarball).


**The primitives gallery.** With the Angular app served, open `/gallery` (`http://localhost:3000/gallery`) to see every shared primitive of `web/src/app/ui/` on one page, with buttons that open each dialog, panel and toast. It is a development page: it is a route of its own (`web/src/app/app.routes.ts`), loaded as its own chunk only when asked for, and cutover deletes it. `npx playwright test --project=a11y-angular gallery` runs axe-core over it in a real browser (`web/e2e/foundation/gallery.a11y.ts`), and the spec beside the gallery runs axe in `npm run test:web`.

**The workspace shell.** With the Angular app served, `/workspace` is the shell (`web/src/app/workspace/`): the rail, the page toolbar, the tabs and the footer. A tab whose surface no lane has ported yet shows a pane that says so. Every other address the app still answers redirects into it (`app.routes.ts`; the list of kept addresses is `web/src/app/workspace/old-routes.generated.ts`, written by `npm run generate:old-routes` from `web/port/lanes.json` and checked by `npm run lint`). `npx playwright test --project=a11y-angular shell` (or `a11y-react`) runs axe-core over the shell in a real browser, at rest and with its menus, the shortcut dialog, a split and the narrow drawer open (`web/e2e/foundation/shell.a11y.ts`), against an instance the harness starts for itself.

**The end-to-end harness.** `web/e2e/` holds browser specs (Playwright) that run against the built server on a fresh data folder, the same files once with `QUILLTAP_UI=react` and once with `QUILLTAP_UI=angular`, and axe audits of the same pages. Build first (`npm run build`), install the browser once (`npx playwright install chromium`), then `npx playwright test --project=angular` (or `react`, `a11y-angular`, `a11y-react`; `npm run test:e2e` runs all four). The guide for writing a spec is [web/e2e/README.md](../../web/e2e/README.md).

### Testing

```bash
# Run all tests (unit + integration, then the Angular app's specs)
npm test

# Run unit tests only
npm run test:unit

# Run integration tests only
npm run test:integration

# Run tests in watch mode
npm run test:watch

# Run tests with coverage
npm run test:coverage

# Run the Angular app's unit specs (web/, Vitest through ng test)
npm run test:web

# Run the end-to-end specs and axe audits against both UIs (web/e2e/, Playwright;
# needs `npm run build` and `npx playwright install chromium`)
npm run test:e2e
```

### Type Checking

```bash
# Check for TypeScript errors (faster than full build)
npx tsc

# Type-check __tests__/ and scripts/ against scripts/typecheck-tests.baseline.json,
# which may only shrink. It is empty as of 4.18, so any test type error fails.
npm run typecheck:tests

# After fixing test type errors, lower the baseline and commit it
npm run typecheck:tests -- --update

# Full build including plugins: the React pages (next build --webpack), the server
# (npm run build:server, which is vite build --app, into dist/server/), then the
# Angular app (npm run build:web, which is ng build, into dist/web/)
npm run build

# Run the built server (node dist/server/main.mjs with NODE_ENV=production)
npm start
```

`npm run build:server` writes `dist/server/main.mjs` (the server) and `dist/server/child-entry.mjs` (the background-job child): ES modules with source maps, everything pure JavaScript bundled, and only the packages in `server/externals.json` left to load from `node_modules`, each with its reason. `npm start` runs the build and needs `npm run build` first. 
### Building the release tarball

```bash
# npm run build, then the tree, its portability check and the tarball
npm run build:standalone          # -> quilltap-standalone-<version>.tar.gz in the repository root (git-ignored)

# Start it the way the npm launcher does, and use it
node scripts/check-standalone-start.mjs
```

`npm run build` and `npm run build:standalone` run `next build`, which replaces `.next/`: stop `npm run dev` in this checkout first, and delete `.next/` before starting it again.

One tree ships everywhere. `scripts/stage-standalone.mjs` assembles it in `dist/standalone/`: Next's standalone output for the React pages, the Angular app (`dist/web/`, as `web/`), `dist/server/`, a `server.js` that imports `dist/server/main.mjs` (`scripts/standalone-server-bootstrap.js`), the packages of `server/externals.json` from a production install made in a temporary folder, and what the server reads from its working directory (the plugins, `help/`, the bundled themes, `first-startup/`, `public/`, the changelog and release notes). The tarball is that tree; both Dockerfiles copy it and add the image's own native packages. It holds no `better-sqlite3` and no `sharp` or canvas binaries: the launcher and the desktop shell supply their own. It holds no source maps either: `npm run build` writes them to `dist/server/`, and the staging leaves them behind. Rules: [The shipped tree](rules/platform.md#the-shipped-tree).

The start check runs on macOS and Linux and needs npm, the network and the `zip` command. It works in a temporary folder with a home of its own, on a free port of 127.0.0.1, never touches your instances, and removes what it made; `--keep` leaves the folder, logs included. CI runs it on every push and pull request (the **Start check** job). The release workflow runs it on the very tarball it is about to ship, and nothing is published (Docker Hub, the GitHub release, npm) until it has passed.

### Linting

```bash
# Check for lint errors
npm run lint

# Fix auto-fixable lint errors
npm run lint:fix
```

Both scripts run ESLint and then `scripts/check-quilltap-spelling.mjs`, a
repo-wide sweep for the "Quilltap" misspelling. ESLint only sees files it parses
(JS/TS), so the sweep is what covers markdown, JSON, YAML, shell, and CSS — where
the ESLint rule reports nothing at all. It scans tracked and new-but-not-ignored
files; deliberate occurrences go in `ALLOWED_PATHS` in that script, or carry a
`quilltap-spelling-exception` marker on the line.

`npm run lint` runs a third gate, `scripts/check-qt-classes.mjs`, which fails the
build on any `qt-*` class that resolves to no rule at all. It covers the four
utility families (`qt-bg-`, `qt-text-`, `qt-border-`, `qt-shadow-`) plus any
`qt-*` token carrying a variant prefix — `hover:qt-bg-muted` is not "`qt-bg-muted`
on hover" but an undefined class name, since Tailwind generates variants only for
utilities it knows about and anything declared inside `@layer utilities` is
invisible to it. Every state form has to be written out by hand in
`app/styles/qt-components/_utilities.css`. A bare class in `app/` or
`components/` markup (`qt-card` and friends) must be defined by the app's CSS (a
`::highlight(qt-…)` name counts), be a catalogued theme hook or state class
(`lib/themes/hooks/`), or be listed in the script's `MARKERS` with a reason — an
anchor with no look of its own. A marker that is no longer written, or has since
been defined or catalogued, fails too. The script reads the hook catalogue, so it
runs under `tsx`. `lint:fix` does not run this check — use `npm run lint` before
committing.

`npm run lint` also runs the remaining project gates: `check-css-vars.mjs`, `check-modal-shell.mjs`, the four theme checks (`check-theme-hooks.ts`, `check-theme-variables.ts`, `check-theme-references.ts`, `check-theme-contrast.ts --check`), and two staleness checks for generated CLI files (`build-cli-theme-engine.mjs --check`, `build-cli-migrations.mjs --check`). When the last two fail, rebuild with `npm run build:cli-theme-engine` or `npm run build:cli-migrations`.

### Building Plugins

Plugins must be built before running the application:

```bash
# Build all plugins
npm run build:plugins
```

When you change a plugin, run `npm run build:plugins` and commit the rebuilt bundle with the source. Bundled plugins have no version of their own: the build stamps every `manifest.json` with the host's version (`4.17.0` for all of 4.17-dev), so there is nothing to bump. `npm run lint` runs `tsx scripts/build-plugins.ts --check` and fails, naming the files, when a committed bundle or manifest is stale.

`npm run build:plugins` (`scripts/build-plugins.ts`, with the work in `scripts/lib/plugin-build.ts`) type-checks every plugin once with `tsc -p plugins/tsconfig.json` and fails on any error; the root `npx tsc` excludes `plugins/`, so this is the only check of plugin types. It then bundles every plugin in one esbuild call from the root `node_modules`: a third-party package a plugin imports is a root `devDependencies` entry, listed for that plugin in `VENDOR_PACKAGES`, and the build refuses any other import. `--only <dir>…` bundles only the named plugins. The build refuses to run while any `plugins/dist/*/node_modules` exists; remove them with `rm -rf plugins/dist/*/node_modules`. A new plugin needs only `manifest.json` and `index.ts` (with its other sources beside it) in a `plugins/dist/qtap-plugin-<name>/` directory.

## Data Storage

### SQLite Database

All application data is stored in SQLite, encrypted at rest using **ChaCha20-Poly1305**, the default cipher of SQLite3 Multiple Ciphers (via the `better-sqlite3-multiple-ciphers` driver, aliased as `better-sqlite3` throughout the codebase). Every database file is encrypted on disk — neither the standard `sqlite3` command-line tool nor `sqlcipher` can open these files. (Some identifiers, such as `applySqlcipherKey`, still say "SQLCipher" for historical reasons.) Use the built-in CLI subcommand instead:

```bash
# List tables
npx quilltap db tables

# Run a SQL query
npx quilltap db sql "SELECT COUNT(*) FROM characters;"

# Interactive REPL
npx quilltap db repl

# Query the LLM logs database
npx quilltap db tables --database logs

# Use a custom data directory
npx quilltap db tables --data-dir /path/to/data
```

The encryption key is stored in a `.dbkey` file in the `data/` subdirectory alongside the database files. **Back up the `.dbkey` file alongside your database** — without it, the database cannot be decrypted. An optional passphrase (locked mode) can be set via environment variable to further protect the key file.

Quilltap actually maintains **three separate encrypted SQLite databases** alongside the main `quilltap.db`:

- **`quilltap.db`** — primary application database (users, characters, chats, messages, files, tags, memories, projects, folders, wardrobe, outfit presets, connection/embedding/image profiles, prompt and roleplay templates, provider models, jobs, plugin configs, vector indices, etc.)
- **`quilltap-llm-logs.db`** — append-only LLM request/response logs
- **`quilltap-mount-index.db`** — Scriptorium mount-point and document-store index (mount points, files, folders, blobs, chunks, project links)

Schemas drift fast and there are 30+ tables across these three databases, so the canonical schema reference lives in **[DDL.md](DDL.md)** — keep that file up-to-date when migrations land. A quick sense of the moving parts:

- **users** — single-user account
- **characters / character_plugin_data / wardrobe_items / outfit_presets** — the Aurora character model
- **chats / chat_messages / chat_documents / conversation_annotations / conversation_chunks** — Salon state (instance-wide preferences are `instance_settings` keys)
- **memories** — Commonplace Book entries (with `aboutCharacterId` for cross-character relationships)
- **projects / folders** — Prospero project tree
- **files** — file metadata pointing into the local-filesystem file store
- **api_keys** — Pepper Vault (Saquel)
- **connectionProfiles / embeddingProfiles / imageProfiles / providerModels** — provider configuration
- **promptTemplates / roleplayTemplates** — prompt / roleplay format templates
- **background_jobs / embedding_status** — Prospero job queue
- **tfidf_vocabularies** — TF-IDF search vocabularies (memory vectors live on `memories.embedding`)
- **plugin_configs / instance_settings / migrations_state / migrations_metadata** — instance plumbing
- **help_docs** — built MessagePack help index

The SQLite database file location depends on platform:

| Environment | Database Path                                                              |
| ----------- | -------------------------------------------------------------------------  |
| **Linux**   | `~/.quilltap/data/quilltap.db`                                             |
| **macOS**   | `~/Library/Application Support/Quilltap/data/quilltap.db`                  |
| **Windows** | `%APPDATA%\Quilltap\data\quilltap.db`                                      |
| **Docker**  | `/app/quilltap/data/quilltap.db`                                           |

Override with `QUILLTAP_DATA_DIR` (non-Docker environments).

### File Storage

Files are stored on the local filesystem only — S3 and other remote backends were retired in v4.x.

- Files live in the platform-specific `files/` directory (e.g., `~/.quilltap/files/` on Linux, `~/Library/Application Support/Quilltap/files/` on macOS)
- No additional configuration required
- Scriptorium document stores live alongside the file store and are indexed in `quilltap-mount-index.db`

## Plugin Development

Plugins are self-contained modules in `plugins/dist/qtap-plugin-*/` (source and built bundle side by side) that provide:

- **LLM Providers** - Connect to AI services (OpenAI, Anthropic, Grok, Google, Ollama, OpenRouter, OpenAI-compatible)
- **Embedding Providers** - Vector embeddings for memory and semantic search (e.g., the bundled `builtin-embeddings` plugin)
- **Search Providers** - Web search backends for the `web_search` tool (e.g., `search-serper`, `search-brave`)
- **Tool Providers** - Custom LLM tools (e.g., the `mcp` connector for Model Context Protocol servers)
- **System Prompts** - Custom system prompt templates for characters
- **Roleplay Templates** - Message formatting templates
- **Themes** - Visual theme packs (deprecated as plugins; use `.qtap-theme` bundles instead)

See [plugins/README.md](../../plugins/README.md) for the plugin developer guide.

### Theme Development

Themes are version 2 `.qtap-theme` bundles — a manifest, a tokens document, optional custom CSS, fonts, icons and images, zipped. No npm, esbuild, or TypeScript. Version 1 bundles and npm theme plugins are refused.

Make one in Calliope's Atelier (**Settings → Appearance → Design a theme**, `/calliope`). For a text editor, the CLI writes the same blank theme the Atelier starts a draft from:

```bash
# Write a blank theme bundle to ./my-theme/
npx quilltap themes create "My Theme"
```

Manage themes via CLI:

```bash
npx quilltap themes list                    # List all installed themes
npx quilltap themes validate ./my-theme     # Validate a bundle directory or .qtap-theme file
npx quilltap themes install my.qtap-theme   # Install a bundle
npx quilltap themes export earl-grey        # Export any theme as a bundle
npx quilltap themes search "dark"           # Search registries
```

The CLI validates with the app's own engine (`packages/quilltap/lib/theme-engine.generated.js`, rebuilt by `npm run build:cli-theme-engine`; lint fails when it is stale).

Bundled themes ship in `themes/bundled/`. User-installed themes go to `<dataDir>/themes/<themeId>/`.

See [THEME_DEVELOPMENT.md](THEME_DEVELOPMENT.md) for the authoring guide, [THEME_TOKENS.md](THEME_TOKENS.md) for every token and [THEME_HOOKS.md](THEME_HOOKS.md) for every hook.

## Logging

The application uses a centralized logging system configurable via environment variables:

- `LOG_LEVEL` - `error`, `warn`, `info`, `debug` (default: `info`)
- `LOG_OUTPUT` - `console`, `file`, or `both` (default: `console`)
- `LOG_FILE_PATH` - Directory for log files (default: `./logs`)

In development, logs are written to `logs/combined.log` and `logs/error.log`. Use standard logging tools to tail and search these files.

## Checklist before release

Walk this before every release. In Claude Code, `/release-checklist` walks it: a coordinator hands each step to a subagent (or runs it itself where it needs you), keeps a ledger in `.claude/release-checklist/ledgers/<version>.md`, and stops for you where a step needs a decision, a key or an `npm publish`. `/release-checklist <step>` runs one step by the name in bold below. The full instructions for each step are in [.claude/release-checklist/](../../.claude/release-checklist/); the order is set in [the coordinator](../../.claude/commands/release-checklist.md), and this list follows it.

0. **bug-hunt** (optional) — Hunt for unreported bugs across the whole codebase, area by area, and verify each finding. It finds only; the next step decides.
1. **bugs** — Look at every open bug, work out which can be fixed now, and decide what to do with each: fix it in this release, defer it or close it.
2. **deps** — Update every dependency to the latest version its range allows (`/npm-update-deps`), across the root project, the packages and the CLI (bundled plugins take their dependencies from the root), and prove nothing broke, so that everything after this is tested on the versions that ship.
3. **file-provider** — Unless we're implementing an interface or an instance of a generic provider of some kind, we should never directly access the filesystem in this app; we should be using our generic file provider for that
4. **api-standard** — Ensure that API endpoints adhere to the `/api/v{version}/{entityname}` standard (currently `/api/v1/{entityname}`), with only these non-versioned exceptions: `/api/health`, `/api/plugin-routes/[...path]`, and `/api/themes/*`.
5. **dead-code** — Run a test for dead code and remove it, and find stubs and `TODO` code left behind. Use `npx knip` if it's helpful. We have a [dead code report](DEAD_CODE_REPORT.md) (in the same directory) and that should be updated.
6. **debug-logging** — Ensure that the debug logging we always create for new work has been removed unless we still need it.
7. **qt-classes** — Verify that new UI components that were created adhere to the standard of using `qt-*` theme utility classes
8. **plugins** — As much as possible, plugins should be self-contained or use `@quilltap/plugin-sdk` to access Quilltap internals; even distributed plugins in `plugins/dist/` should use these, since these plugins are models to independent plugin developers
9. **backup-restore** — Verify that the backup/restore system includes everything that can be backed up (usually everything but things that are so secret they need to be encrypted, like API keys)
10. **migrations** — Prove that a new instance still runs no migration (its databases are created at the current schema, #712, and the list of provisioning exceptions has not grown), and that every migration added since the last release is correct and leaves nothing behind: it brings an instance of the last release to exactly a new instance's schema, is tested against rows in the old shape, and leaves no stray table, column, index, file or reference. When the cycle has a data migration, upgrade a copy of a real instance as well and compare its schema with a new instance's (`node scripts/compare-instance-schema.mjs`)
11. **cli** — Verify that documentation, completions, and tooling for the [Quilltap CLI](../../packages/quilltap/) are up-to-date
12. **tests** — Create unit tests to expand coverage for any new functionality, and test specifically for the bugs that were fixed when we apply bugfixes (to ensure there are no regression issues going forward). This comes after the steps above so that it covers what they changed.
13. **packages** — If we updated any packages (in `packages/`), make sure that those are published to npmjs and properly installed in any NPM package.json files that exist throughout the application, including other packages and the primary one at the root level
14. **ui** — Take a fresh look at the whole UI and its look-and-feel under every bundled theme, in light and dark mode, and verify it meets WCAG 2.2 Level AA (contrast, keyboard and focus, accessible names, reflow, colour-only cues)
15. **verify** — Run lint, both type-checks, the full unit suite and the integration suites on the result of everything above, and make sure that lint/test/build in Github Actions are working
16. **startup** — Start a brand-new instance and use it end to end in the browser — first-run setup, the setup wizard with real API keys, a first chat, memory, character creation, tools, projects, images, backup/restore and a restart — and fix whatever a new user would trip over
17. **docs** — Check the following files to be sure they are up-to-date:
    - [README](../../README.md)
    - [Changelog](../CHANGELOG.md)
    - [API Documentation](API.md)
    - [Developer Documentation](DEVELOPMENT.md)
    - [Claude instructions](../../CLAUDE.md) and the [developer rules](rules/README.md) it points at
    - [About Page](../../app/about/AboutView.tsx)
18. **release-notes** — Write the [release notes for this release](../releases/), or bring an existing draft up to date. They **MUST EXIST FOR PRODUCTION RELEASE** and must match the version number in package.json exactly, or the version we are going to release at any rate
19. Run the **verify** step again if anything but docs changed after it, and review what is still open.

## Git and Github release instructions

Releases are cut with [`/tag-for-release`](../../.claude/commands/tag-for-release.md), in the owner's local checkout on `main` or `bugfix`, after the [checklist above](#checklist-before-release) has been walked (`/release-checklist`). It covers both the dev-to-release and the bugfix-to-release paths: the tree-copy onto `release`, the signed tag, the merge back into `main` and `bugfix`, the `rel/` anchor tag and the next dev and bugfix versions.

Version fields (root `package.json`, `packages/quilltap/package.json` and the README badge) are written only by `scripts/update_version.sh`: with no argument on every commit, and with `--set <version>` in the release steps. Never edit them by hand or with `sed`; a second writer is how the CLI's version drifted from the app's (#527). `.github/workflows/release.yml` refuses a tag whose three fields disagree with it.

`scripts/tag-release.sh` tags the current commit with its version and pushes the tag; it is how a dev build is sent to the release workflow.

## Testing Your Changes

1. Check for TypeScript errors: `npx tsc` and `npm run typecheck:tests`
2. Run relevant tests: `npm run test:unit` and `npm run test:integration`
3. Test the UI manually at `http://localhost:3000`
4. Check application logs in `logs/combined.log`

## Contributing

1. Open an [issue](https://github.com/foundry-9/quilltap-server/issues) first to discuss major changes
2. Fork the repository
3. Create a feature branch
4. Make your changes, recording them in [docs/CHANGELOG.md](../CHANGELOG.md) (plain English) and documenting anything user-visible in `help/*.md`
5. Run `npx tsc`, `npm run typecheck:tests`, `npm run lint`, `npm run test:unit` and `npm run test:integration`
6. Submit a [pull request](https://github.com/foundry-9/quilltap-server/pulls) against `main`

### Reporting bugs

Bugs are [GitHub issues](https://github.com/foundry-9/quilltap-server/issues/new?template=bug.yml) filed
with the Bug form (`.github/ISSUE_TEMPLATE/bug.yml`) and cited as `#N` in commits, code comments and
the changelog. A fix says `Fixes #N` in its commit message. Bugs 1–269 predate the move to GitHub: the old in-repo catalogue was removed in 4.13 and survives
in git history ([bugs.md at dd200c695](https://github.com/foundry-9/quilltap-server/blob/dd200c695d4472ad4a268602b5a57e16dd09ca0d/docs/developer/bugs.md)). "Bug N" (no `#`) always means one of
those; never mint a new one.

### Proposing features

Planned work is an [`enhancement` issue](https://github.com/foundry-9/quilltap-server/issues/new?template=enhancement.yml)
filed with the Enhancement form (`.github/ISSUE_TEMPLATE/enhancement.yml`), whose sections follow the
specs in [features/](features/). A design too long for an issue stays a spec file there, and the issue
links to it. See [rules/workflow.md](rules/workflow.md#filing-enhancements).

## The GitHub wiki

The [wiki](https://github.com/foundry-9/quilltap-server/wiki) carries a one-way copy of the developer
guides and the feature specs. `WIKI_PAGES` in [`scripts/sync-wiki.ts`](../../scripts/sync-wiki.ts) lists the mirrored guides,
their wiki names and the sidebar sections; the `Wiki sync` workflow
(`.github/workflows/wiki-sync.yml`) runs it on every push to `main` that touches `docs/developer/` and
pushes the result to the wiki. It can also be run by hand from the Actions tab.

- **Edit the guide here, never on the wiki.** Each mirrored page starts with a marker comment and a
  banner naming its source; the next sync overwrites any wiki edit.
- **Links:** a link to another mirrored page becomes a wiki link; a link to anything else in the
  repository becomes a GitHub link on `main` (`raw` for images). Code blocks and inline code are left
  as written.
- **What the sync owns:** the pages it lists, any page carrying its marker (deleted once it is no longer
  listed), and `_Sidebar.md` while that carries the marker. Any page written on the wiki itself is never
  touched.
- **The Home page** is [README.md](README.md) in this folder, the index of the developer docs. Add a new
  guide to it as well as to `WIKI_PAGES`.
- **Feature specs publish themselves.** Every `.md` file in [features/](features/) and
  `features/complete/` is mirrored without being listed (`featurePages`): the roadmap as `Roadmap`,
  each spec as `Feature-<file name>` under the sidebar's **Features** or **Completed features**
  section, titled by its first `# ` heading less any `Feature:` prefix. The page name ignores the
  folder, so a spec keeps its wiki URL when it moves to `complete/`. A new spec goes up on the next
  push to `main`; a deleted one comes down.
- **To publish another guide,** add it to `WIKI_PAGES`. To try a change locally, clone the wiki and run
  `npx tsx scripts/sync-wiki.ts <wiki-checkout>`; it only writes files.

## Additional Documentation

- [API Documentation](API.md) - REST endpoints and authentication
- [Database Abstraction](DATABASE_ABSTRACTION.md) - SQLite backend and data directory
- [Deployment Guide](../DEPLOYMENT.md) - Production deployment patterns
- [Backup & Restore Guide](../BACKUP-RESTORE.md) - Data backup procedures
- [Plugin Developer Guide](../../plugins/README.md) - Creating plugins
- [Database Encryption](DATABASE_ENCRYPTION.md) - ChaCha20-Poly1305 encryption architecture, .dbkey file management, and passphrase handling
- [Background Jobs Child Process](BACKGROUND_JOBS_CHILD.md) - Child process architecture, IPC protocol, per-database write partitioning, and handler audit
- [Roadmap](features/ROADMAP.md) - Planned features
