# 5.0 spec 2 — The Angular app

**Status:** Proposed 2026-12-21, written against `HEAD` = 1d9cf53c1 (4.21.0-dev.15). Not started. Part of the [5.0 set](v5-0.md); run by [the runbook](v5-0-runbook.md). Needs [spec 1](v5-0-server.md) through V4.

This spec builds the Angular app's foundation: the project, its gates, its data layer, its shared components, the start-up gate, the workspace shell, the editor and the end-to-end harness. When it is done, the Angular app starts, unlocks, shows the workspace with an empty Home, and every rule a surface lane must follow is enforced by a gate. [Spec 3](v5-0-surfaces.md) then ports the surfaces.

## 1. What is wanted

- An Angular 22 app in `web/`, built by the Angular CLI, served by the Node server from the same origin as the API.
- It talks to the API that exists: REST under `/api/v1`, a server-sent event stream on the response of the request that starts one, and the realtime WebSocket. No dispatch endpoint, no global event stream, no adapter.
- It imports this repository's browser-safe `lib/` modules. It keeps no hand copy of logic that `lib/` holds.
- Themes come from the server as they do today, and the markup emits the catalogued hooks.
- Both UIs run against one server and one instance until cutover, chosen by `QUILLTAP_UI`.
- A surface lane can be judged done by gates and a census, not by a reader's opinion.

## 2. Out of scope

- The surfaces themselves (spec 3).
- Any redesign (D8), and the phone and tablet interface beyond today's narrow layout (D9).
- Server-side rendering, a service worker, internationalisation.
- Tauri. The donor's six Tauri files are not brought over.

## 3. Known state

- **The donor** is `../quilltap-v5/apps/web` at its last commit touching that directory, `59ed40f8e` (2026-11-10). Its baseline here is `624d0d25c`. It is read from that checkout and never written. [The index](v5-0.md#the-shelved-angular-port) lists what it is.
- **What the donor has that carries over with little change** (it does not depend on the transport, and the React side changed little since the baseline): the ProseMirror editor (`editor/`, 38 files), the UI primitives (`ui/`, 33 files), the workspace chrome (`workspace/chrome/`), the terminal (`terminal/`, 14 files), the Markdown and diagram rendering (`chat/render/`, `chat/diagrams/`), the three lint scripts (`scripts/check-qt-classes.mjs`, `check-css-vars.mjs`, `check-a11y-names.mjs`), and the Playwright mock servers (`e2e/support/mock-llm.ts`, `mock-serper.ts`).
- **What the donor has that is replaced:** `core/` (the dispatch client, the 10,747-line contract, the transports, the stream envelope), every `oracle/` recorder and `*.oracle.spec.ts`, `pascal/zod-shim.ts`, the hand-ported workspace reducer and persistence validator, `theme/bundled-themes.ts` and `public/themes/`, the Tauri files, and the whole `e2e/` global set-up.
- **The React side's doors that the Angular app must reproduce** are in `docs/developer/rules/frontend.md` and `themes.md`. Read both before any phase here.
- **Browser-safe `lib/`.** About 270 of the 315 `lib/` modules the React UI imports are pure: `lib/query/keys.ts` and `fetcher.ts`, `lib/api/contract/**` (types, schemas, `errors.ts`, the response types), `lib/schemas/*.types.ts`, `lib/workspace/**`, `lib/navigation/route-to-intent.ts` and `workspace-address.ts`, `lib/chat/stream-frames.ts`, `lib/settings/registry.ts` and `hrefs.ts`, `lib/keyboard/shortcuts.ts`, `lib/themes/engine/client.ts`, `lib/icons/registry.ts`, `lib/char-insert`, `lib/glyph`, `lib/library/views.ts`, `lib/realtime/client.ts`, `lib/markdown/diagrams`, and the formatters. About 41 are React or TanStack-React code (`lib/hooks/**`, `lib/toast.tsx`, `lib/alert.tsx`, parts of `lib/spellcheck`, `lib/text-replacement`, `lib/keyboard`); those are ported, not imported, and deleted at cutover.
- **The shell bridge.** The desktop shell injects `window.quilltap` (`types/quilltap-bridge.d.ts`): share, navigation events (`onNavigate`), and capabilities. Ten UI files use it. `/api/v1/system/navigation` feeds the shell's native menu.
- **Angular 22 and its tooling** (checked 2026-12-21): `@angular/build:application` (esbuild) for production, `@angular/build:dev-server` (Vite inside) for `ng serve`, `@angular/build:unit-test` (Vitest with jsdom) for `ng test`. Angular 22 builds with TypeScript 6, which this repository already uses. `@tanstack/angular-query` is published as a stable package at the version of `@tanstack/react-query` in use here. *Traced:* that its exports are the `injectQuery` and `injectMutation` the donor uses from the experimental package; A1 confirms it, and otherwise the experimental package is used and the difference recorded.

## 4. Problems this spec must not create

1. A second copy of a rule that `lib/` owns. The donor had 45.
2. A surface that works in the Angular app only against a server shape that no longer exists.
3. Markup that a bundled or installed theme cannot style.
4. A lane that cannot be checked without running the app by hand.
5. A React fix that never reaches Angular, or an Angular surface ported from stale React.

## 5. Design

### 5.1 The project

- **Where.** `angular.json` at the repository root, one project, `root: "web"`, `sourceRoot: "web/src"`, output `dist/web`. One root `package.json` and one lockfile: Angular's packages join the existing dependencies, so there is one TypeScript and one Zod.
- **Compiler.** `web/tsconfig.json` extends the root for strictness and adds `strictTemplates`. Path aliases: `@/lib/*` to `lib/*` (so imports read as they do in React today) and `@web/*` to `web/src/app/*`.
- **Angular.** Version 22, standalone components only, zoneless, signals. Inline templates; no `styles` or `styleUrl` on any component (D13). A component file is `kebab-name.ts` and its spec is `kebab-name.spec.ts` beside it. Selectors are prefixed `qt-`.
- **Scripts.** `build:web` (`ng build`), `dev:web` (`ng serve`), `test:web` (`ng test --watch=false`), and `npm run build` runs the server and web builds. If Angular 22's builder still fails to exit after a build or a test run (the donor wrapped both in `tools/ng-run.mjs` for that reason under Angular 21), bring the wrapper over; otherwise leave it behind. A1 finds out.
- **Tests.** Unit specs run under Vitest through `ng test`, with `TestBed` for components and plain functions for logic. Jest ignores `web/`; `ng test` ignores everything else. `npm test` runs both.
- **Lint.** `angular-eslint` for `web/**` (template rules on, including its accessibility set), added to `eslint.config.mjs`. The spelling sweep already covers every tracked file.

### 5.2 Serving, and choosing the UI

`QUILLTAP_UI` is `react` (the default until [spec 4](v5-0-cutover.md) C2) or `angular`. `server/http/pages.ts` reads it once at start.

- **`react`**: Next renders pages, as spec 1 leaves it.
- **`angular`, production**: `server/http/static.ts` serves files from `<cwd>/web/` with an `ETag`; hashed bundles get `Cache-Control: public, max-age=31536000, immutable`, `index.html` gets `no-cache`. A `GET` for a path that is not `/api/**` and names no file answers `index.html` (the history fallback). Next is never loaded.
- **`angular`, development**: `pages.ts` proxies non-API requests, and the dev server's reload socket, to `ng serve` on `QUILLTAP_NG_DEV_URL` (default `http://127.0.0.1:4200`). The browser's address is always the Node server's, so the origin gate sees one origin and no proxy configuration is needed on the Angular side.
- The page content security policy for `angular` drops `'unsafe-eval'` and adds `'wasm-unsafe-eval'` if Graphviz's WebAssembly needs it; A1 measures what Mermaid, KaTeX, Graphviz and the PDF worker require and writes the policy from that.
- `.claude/launch.json` gains `quilltap-v4test-angular` (V4test, its own port, `QUILLTAP_UI=angular`). The two UIs must not run against one instance at the same time from two servers; the instance lock already refuses that.

`public/` is declared as the project's `assets`, so its contents are copied into `dist/web`. `index.html` carries the title, the favicon (`app/icon.svg`, moved to `public/` at cutover and copied until then), and `<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">`.

### 5.3 Styles and themes

- **One copy of the CSS.** `web/src/styles.css` imports Tailwind, declares `@source "./app"` so Tailwind reads the Angular templates, and imports `app/styles/_theme-defaults.css`, `app/styles/theme-tokens.css` and `app/styles/qt-components/_index.css` from where they are. Both UIs use the same files until C3, which moves them to `web/src/styles/` and re-points the generators (`generate-icon-css.ts`, `generate-theme-variables.ts`) and the checks.
- **No new CSS for the port.** A lane that seems to need a class is missing a hook it should be emitting. The only new CSS allowed is for a difference a lane has recorded.
- **Themes load from the server**, by a port of `components/providers/theme/`: the list from `/api/v1/themes`, tokens and compiled CSS from `/api/v1/themes/[themeId]?action=tokens`, assets and fonts from `/api/themes/…`, the preview slot, the fallback notice, the refused-themes list. `lib/themes/engine/client.ts` is imported, not copied. The donor's bundled-theme service is not used.
- **The markup contract.** A template emits exactly the `qt-*` classes, `data-*` attributes and ARIA states the React markup emits for the same element. §5.8 holds it.

### 5.4 Data

- **The cache is TanStack Query** (D12). One `QueryClient`, created as `lib/query/query-client.ts` creates it, provided at bootstrap.
- **Keys come only from `queryKeys`** in `lib/query/keys.ts`. The fetcher is `apiFetch` from `lib/query/fetcher.ts`, with the signal forwarded. A failure is worded only by `apiErrorMessage`.
- **Response types are imported** from `lib/api/contract/responses/` wherever the registry names one. The app declares no response type of its own for such an operation.
- **One read function per entity list**, in `web/src/app/data/`, each a port of a file in `lib/hooks/use-*.ts` and named for it: `use-profiles.ts` becomes `data/profiles.ts` exporting `injectConnectionProfiles()` and so on. Callers narrow with `select`. No second inline `queryFn` for an endpoint that has one. The shared writers (`injectChatSettingsMutation`, `injectPatchChat`) are the only writers of those rows.
- **Forms that edit server state** hold their edits in a draft (`data/draft.ts`, a port of `useDraft` built on `linkedSignal`) so a refetch never overwrites what is being typed. The donor learned this the hard way: a form seeded from a query in a zoneless app writes back blanks unless it is a linked signal.
- **Root queries wait** on `injectInstanceReady()`.
- **Realtime.** `data/realtime.service.ts` opens `/api/v1/system/realtime/stream` through `lib/realtime/client.ts` and invalidates by the same topic-to-key map React uses. A reconnect invalidates everything it would have heard about.
- **Streams.** A server-sent event response is read by the frame reader and `parseFrame` from `lib/chat/stream-frames.ts`. Where the pure part of a stream's handling lives in a React hook today (`readFrameStream`, `applyToolCallFrame`, `splitSseBuffer` and the Salon's stream lifecycle), the lane that needs it first moves that part into `lib/` in its own behaviour-neutral change, and both UIs call it. The donor's stream reducer was written for a different envelope and is a reference, not a source.
- **Ids.** A random id in browser code is `clientUuid()`.
- **`?action=` literals** are checked against the registry by `client-action-literals.test.ts`, which A2 points at `web/` as well.

### 5.5 Routes and the workspace

- **The Angular router has few real routes**: `/workspace` (the shell, lazy), `/setup`, `/setup/quick`, `/setup/profile`, `/setup/providers`, `/unlock`. Every other address the app or the shell still produces (D17) is a redirect into `/workspace?open=…` computed by `parseWorkspaceIntent` and `lib/navigation/route-to-intent.ts`, from one generated table. `/` goes to `/workspace?open=home`. The legacy aliases are not in the table and fall to Home.
- **The workspace is `lib/workspace/**`, imported**: the reducer, the types, `TAB_KINDS`, persistence (scoped to the instance), `isTabShown`. The donor's chrome components are harvested onto it.
- **A tab's view is loaded by kind** from one map, `web/src/app/workspace/views.ts`, the counterpart of `WORKSPACE_VIEWS`: `kind → () => import(…)`. A lane adds its row. A kind with no row yet renders a pane that names the kind and says it is not ported; that pane is deleted in C3 and a test then fails on any kind without a row.
- **Tabs stay mounted** when they are not in front (keep-alive), as today. Opening something is `openTab`, in place, never a route change.
- **One writer each** for the document title, for the address (`replaceState`, with Back and Forward canonicalised and never applied), and for tab titles (`DEFAULT_TAB_META`, `entityTabTitle`).
- **The narrow layout** is today's: `NARROW_MAX_WIDTH` from `lib/layout/breakpoints.ts`, one signal `narrowLayout()` over `matchMedia`, the `qt-salon` container query, `--qt-app-height`.
- **Shortcuts** come from `lib/keyboard/shortcuts.ts` through one `shortcut` directive and one dialog.
- **The shell bridge** is one service, `shell-bridge.service.ts`, the only file that reads `window.quilltap`.

### 5.6 Dialogs and feedback

Every rule under "Accessibility and modals" in `frontend.md` holds, with Angular names:

- A modal is `qt-modal` or `qt-wizard-modal`. No component builds its own overlay. A modal with inputs declares `dirty`. A dialog covers the workspace pane that opened it.
- `confirm()`, `prompt()` and `alert()` are one service; a destructive ask goes only through it with `tone: 'danger'`, or through `qt-destructive-actions` or `qt-delete-confirm-popover`.
- Toasts are one service with today's durations, hover and focus behaviour, stable ids and single action.
- A caught error is worded through `getErrorMessage`.
- `web/scripts/check-modal-shell.mjs` is the Angular form of `scripts/check-modal-shell.mjs` and enforces the same three rules.

### 5.7 The editor and Markdown

- **ProseMirror** (D14), harvested from the donor's `editor/`. Added to reach today's behaviour: the `#` document reference typeahead and node, template-token highlighting, touch Return, the Ω picker, and a code editor for JSON and CSS (ProseMirror with Prism highlighting, replacing `components/code-editor`).
- **The pin.** A Jest recorder under `__tests__/` drives today's Lexical editors with a corpus (the donor's fixtures plus cases for everything added since) and writes, for each case, the Markdown the editor saves. The Angular editor's specs load that file and must produce the same bytes. The recorder and its output are deleted in C3, when the Angular editor's own output becomes the fixture. This is the one place the port keeps a recorded comparison, because the output is written to the user's files.
- **Typeahead logic is imported** from `lib/` (slash commands, mentions, `lib/char-insert`, smart typography, text replacement, punctuation lint). Where the pure logic sits in a React file, it moves to `lib/` first, as in §5.4.
- **Rendering.** Messages and documents are rendered by the function the React UI calls; if that is the server-side renderer in `lib/services/markdown-renderer.service.ts` and it is browser-safe, it is imported, and if part of it is not, that part is split out in `lib/`. A diagram fence goes only through `renderDiagramFence`; SVG only through `sanitize-svg.ts`.

### 5.8 Gates

A2 adds or re-aims each of these. Until C3 they check both UIs; a gate that cannot (because the React and Angular forms differ) gets a second entry point, not a weaker rule.

| Gate | What it holds for `web/` |
|---|---|
| `check-theme-hooks.ts` | Reads Angular inline templates as well as TSX: static `class` and attributes, `[class.x]`, `[attr.data-x]`, `[ngClass]` and host bindings. Until C3 it **reports** a catalogued hook missing from `web/` and **fails** on a hook, state class or variant value in `web/` that the catalogue does not list. From C1 it fails on a missing hook too. |
| `check-qt-classes`, `check-css-vars` | The donor's versions of both scripts, pointed at the shared CSS. |
| `check-a11y-names` | The donor's script: no unnamed input, button role or dialog in a template. |
| `check-modal-shell` | §5.6. |
| Layering | `web/` is a root in the ui layer in `architecture/layers.json`. Nothing outside `web/` imports from it. |
| Browser-safe imports | A test builds `web/`'s import graph with the existing helper and fails when it reaches a module that imports a Node built-in, the database, a repository, a plugin registry or React. The Angular build fails on the same thing; the test names the edge. |
| No twin | A test fails when a file under `web/` has the same exported function names as a `lib/` module above a small threshold. Crude, and enough to stop a copied file. |
| No component styles | A grep-test: no `styles:` or `styleUrl` in `web/src/app/**`. |
| One reader of `window.quilltap`, of `document.title`, of `localStorage` keys | Grep-tests with one allowed file each (the last through a `persistent-state.ts` port of `usePersistentState`). |
| `client-action-literals`, `responses`, `error-body-chokepoint`, `clientUuid` | Each walks `web/` as well. |
| The React freeze | A check in `npm run lint` fails when a commit range touches `components/`, `hooks/` or non-API `app/` without adding a line to the drift list (runbook §9). |

### 5.9 Parity: the census and the reference run

D8 says the same behaviour and the same wording. Two mechanisms make that checkable.

**The census.** `scripts/port-census.ts <lane>` reads the React files a lane owns ([spec 3](v5-0-surfaces.md) names them per lane) and the Angular directory it writes, and prints what the React side has that the Angular side lacks, in five lists:

1. `?action=` literals and API paths requested.
2. Query keys read and invalidated.
3. Theme hooks emitted.
4. Visible strings: element text, and `aria-label`, `title`, `placeholder` and `alt` values, including those passed to toasts and confirmations.
5. Shortcut ids registered.

A lane is done when its census is empty, or each remaining line is in the lane's `divergences.md` with a reason. Reasons that are accepted: the React line is dead code (name the proof); the string is assembled differently but reads the same on screen (name the test); the owner approved the difference (name the date). `scripts/port-census.ts --all --check` runs in C1 and must be clean.

**The reference run.** End-to-end specs live in `web/e2e/` and select by role, accessible name and catalogued hook, never by framework-specific markup. Playwright has two projects over the same specs: `angular` (the built app, `QUILLTAP_UI=angular`) and `react` (the same server with `QUILLTAP_UI=react`). **A spec counts as evidence for Angular only once it passes on React.** A spec that cannot pass on React (because it tests a recorded difference) is tagged and listed.

The harness (A8): global set-up creates a fresh data directory in a temp folder, starts the built server on an ephemeral port, completes first-run setup through the API, and points a connection profile at the mock LLM server harvested from the donor. Specs run serially. An `a11y` project runs axe over each surface's main states.

### 5.10 What is harvested, and how

A file from the donor enters the repository only inside the phase or lane that owns its surface, and only after its author has:

1. diffed the React source for that surface between `624d0d25c` and `HEAD` and applied what changed;
2. replaced every `CoreClient` call with a query or mutation of §5.4;
3. replaced every twin with an import from `lib/`;
4. checked the template against today's React markup for hooks and strings;
5. brought its spec along and made it pass.

The commit message names the donor path. Nothing is copied in bulk.

## 6. Phases

**A1 — The project** (`n`). §5.1 and §5.2: `angular.json`, `web/`, the dependencies, the scripts, `static.ts`, the dev proxy, `QUILLTAP_UI`, the content security policy for `angular`, the `launch.json` entry, a CI job that builds and tests `web/`. The app is a shell that fetches `/api/v1/system/status` and shows the version. Proof: `QUILLTAP_UI=angular` on V4test shows it, in development and from a production build; `QUILLTAP_UI=react` is unchanged.

**A2 — Gates** (`n`). §5.8 in full, and `scripts/port-census.ts` with tests of its five extractors against small React and Angular fixtures. The freeze check is already in place from the runbook's stage 0; this phase adds the rest. Proof: each gate has a self-test that shows it failing on a planted violation.

**A3 — Data** (`n`). §5.4: the query client, the entity read functions (every file in `lib/hooks/use-*.ts` that is a list or a shared row), the draft, the realtime service, the stream reader, the error and id doors. Proof: specs for each; the shell lists characters from V4test and updates when one is renamed in the React UI in another window.

**A4 — Primitives** (`n`). Every shared component under `components/ui/` and the dialog and feedback doors of §5.6, harvested from the donor's `ui/` where it has one: icon, glyph, emoji field, avatar, spinner, empty state, segmented radio group, wizard step indicator, tooltip, floating layer, slide-over panel, list pager, section jump, help button, page title, model selector, the modal shells, the pane dialog layer, confirm and prompt, destructive actions, toasts. Each emits React's hooks. Proof: specs; the census for `components/ui` is empty; an axe pass over a page that mounts each.

**A5 — Start-up, unlock and first run** (`B` once it is the default). The start-up gate (`injectInstanceReady`, the start-up screen with its phase labels, the stopped and blocked states), unlock, first run in three steps, Quick Setup, the recovery key screen, the theme provider of §5.3. Proof: on a fresh data directory, first run completes in Angular and the instance then opens in React; a locked instance unlocks; a theme switch shows.

**A6 — The workspace shell** (`B` once it is the default). §5.5: the host, panes, tab strip, keep-alive, the address and title writers, the rail and flyout from the navigation registry, the page toolbar and activity chips, the Tasks Queue, search, the shortcut dialog, the narrow drawer and pane switch, the shell bridge, dead-tab closing. Home is lane L1, so the home tab shows the not-ported pane. Proof: the layout saved by React opens in Angular and the reverse; the shell's menu navigates; specs for the reducer's Angular bindings.

**A7 — The editor and Markdown** (`!`). §5.7. Proof: the pin; the donor's editor specs; a document written in React opens, is edited and saved in Angular with only the edit in its diff.

**A8 — The end-to-end harness** (`n`). §5.9's harness, both projects, the `a11y` project, a CI job, and three specs that pass on both UIs: first run, unlock, and opening and closing tabs.

A2 and A3 need A1. A4 needs A2 and A3. A5, A6 and A7 need A4. A8 needs A5 and A6. A7 and A6 can run side by side.

## 7. Verification

- The gate for every phase: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:unit`, `npm run test:web`, and from A8 the end-to-end job.
- Live passes are on V4test only, through `quilltap-v4test-angular`.
- A phase's own proof is in its entry above.

## 8. Decisions

**From the owner** ([the index](v5-0.md#decisions)): D1, D7, D8, D9, D11, D12, D13, D14, D16, D17.

**Settled in this spec.** Each stands unless overruled before the phase named.

| Choice | Why | Overrule before |
|---|---|---|
| The app is `web/`, with `angular.json` at the root and one `package.json` | One TypeScript, one Zod, one lockfile; `lib/` imports need no publishing step | A1 |
| `@/lib/*` is importable from `web/` | The reason to do the port in this repository | A1 |
| `QUILLTAP_UI` chooses the UI; the browser always talks to the Node server | Both UIs on one instance; one origin for the origin gate | A1 |
| The CSS stays where it is until C3 and is shared | One copy while two UIs need it | A1 |
| Selectors are prefixed `qt-`; files are kebab-case | The donor's convention and the theme classes' prefix | A1 |
| Read functions are named `inject…` and live in `web/src/app/data/` | Mirrors `lib/hooks/use-*.ts` one for one, so a reader can find the pair | A3 |
| Pure logic found in a React file moves to `lib/` first | No twin, and React keeps working | A3 |
| A not-ported pane for a kind without a view | Lets the shell land before the surfaces; deleted at C3 | A6 |
| The code editor is ProseMirror with Prism | One editor engine in the app | A7 |
| The editor is pinned by a recorder; nothing else is | It writes the user's files; everything else is held by the census and the reference run | A7 |
| End-to-end specs must pass on React to count | The cheapest honest reference there is while both UIs exist | A8 |
| Angular 22 and the stable `@tanstack/angular-query` | TypeScript 6 is already in use here; A1 confirms the package's exports | A1 |

## 9. What landed

*Filled in as phases land.*
