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

**A1 — The project.** 2026-12-21, pull request for A1. Built in a cloud session, without the donor (see the first point). Installed: `@angular/core`, `common`, `compiler`, `platform-browser` and `compiler-cli` 22.3.4; `@angular/build` and `@angular/cli` 22.3.2; `@tanstack/angular-query` 5.108.9 (with `@tanstack/query-core` 5.108.9, the version `@tanstack/react-query` already used); `rxjs` 7.8.2; `tslib` 2.9.1; `angular-eslint` 22.8.0; `vitest` 5.1.2; `jsdom` 31.3.0. TypeScript stays 6.0.3 and Zod 4.6.7, one copy each. Findings, departures and choices:

- **The donor could not be fetched from a cloud session** (runbook row R0.3). `scripts/fetch-donor.sh` ended with exit status 3: `fatal: could not read Username for 'https://github.com': terminal prompts disabled`, then `fetch-donor: could not reach https://github.com/foundry-9/quilltap-v5.git.` The session's GitHub access covers this repository only. Nothing was worked around, and A1 took nothing from the donor. A lane that harvests from it needs the session given access to that repository. Since R0.3 landed (the donor's `apps/web/src` as a pinned archive, `scripts/donor-src-c456013d8.tar.gz`), `scripts/fetch-donor.sh` runs in the cloud session: it extracted the archive into `.donor/apps/web/src/`.
- **`@tanstack/angular-query`'s exports are as §3 traced them.** The stable package exports `injectQuery`, `injectMutation`, `injectInfiniteQuery`, `injectQueries`, `injectIsFetching`, `injectIsMutating`, `injectIsRestoring`, `injectMutationState`, `queryOptions`, `mutationOptions`, `infiniteQueryOptions`, `toResource` and `provideTanStackQuery`, and re-exports `@tanstack/query-core` (so `QueryClient` comes from it). `provideTanStackQuery` takes a factory, `provideTanStackQuery(() => new QueryClient())`, not a client. Its devtools are a separate package (`@tanstack/angular-query-devtools`), not installed. The experimental package is not used.
- **The Node floor rose to 24.15.** `@angular/cli` and `@angular/build` 22 declare `engines.node` `^22.22.3 || ^24.15.0 || >=26.0.0`, and `ng` exits 3 on an older 24 (found by the coordinator on Node 24.13.1; the cloud session ran 24.22.3 and never saw it). The root `package.json` now says `>=24.15.0`, as do the README's source-install line and `DEVELOPMENT.md`. CI installs `24` through `actions/setup-node` and ran 24.24.0; both Dockerfiles build from `node:24-bookworm-slim`, the current 24. `packages/quilltap/package.json` still says `>=24.0.0` and was left for the owner: the launcher runs the built server, which needs no Angular CLI.
- **One `package.json` holds, with no `--force` and no `--legacy-peer-deps`.** `@angular/build` and `@angular/compiler-cli` ask for TypeScript `>=6.0 <6.1`, which 6.0.3 meets; `zone.js` is an optional peer of `@angular/core` and is not installed; `@tanstack/angular-query`'s schematics peers are optional. `@angular/build` pins `vite` 8.3.8 and keeps its own copy; the root's `vite` is 8.4.5, brought by `vitest`. `jsdom` at the root moved from 26.1.0 (hoisted for `jest-environment-jsdom`) to 31.3.0, and `jest-environment-jsdom` keeps 26.1.0 nested; nothing in the tree imports `jsdom` directly. The `overrides` are unchanged and still hold. Two packages under `@angular/build` have install scripts (`lmdb`, `msgpackr-extract`, both for its optional build cache); `allowScripts` names them `false`, as it does the SQLite driver.
- **The type-check of `web/` reads much of `lib/`, and needs the Node types.** §3 calls `lib/api/contract/**` pure, and for the bundle it is: a type-only import is erased. But TypeScript loads the file behind an `import type` and everything that file imports, so `SystemStatusResponse` alone brings in `lib/schemas/*.types.ts` and, through them, the logger, `lib/env.ts`, `lib/paths.ts` and the plugin contract. Those name `Buffer`, `process` and `NodeJS`, and `@quilltap/plugin-sdk`. So `web/tsconfig.app.json` and `web/tsconfig.spec.json` set `types: ["node"]`, and `web/tsconfig.json` maps `@quilltap/plugin-sdk` to its source as the root does. The cost is that a Node global type-checks in `web/` code; ESLint refuses one there (`no-restricted-globals`), and A2's browser-safe-imports gate holds the imports. Every lane that imports a response type depends on this. The design is unchanged.
- **`web/tsconfig.json` extends the root and adds only what Angular needs** (`strictTemplates`, `experimentalDecorators`, ES2022, `module: preserve`). The CLI's default extra checks (`noImplicitOverride`, `noPropertyAccessFromIndexSignature`, `noImplicitReturns`, `noFallthroughCasesInSwitch`) are left off: they would apply to the `lib/` files in the program, which are written to the root's rules.
- **No wrapper.** `ng build` and `ng test --watch=false` both exit on their own under Angular 22 (about 3 and 5 seconds for the shell). The donor's `tools/ng-run.mjs` stays behind.
- **`npm run build` does not build the Angular app.** §5.1 has it run the server and web builds. V5 landed first and made `build` `build:next && build:server`; V6 then built the one shipped tree (`scripts/stage-standalone.mjs`, `dist/standalone/`) without the Angular app, and putting `dist/web` into that tree as `web/` is C4 (spec 4 §5.4), so A1 adds `build:web`, `dev:web` and `test:web` and leaves `build` alone. A production run with `QUILLTAP_UI=angular` is `npm run build:web`, `npm run build`, `npm start`. `ng build` writes `dist/web` and `vite build --app` writes `dist/server` (its `emptyOutDir` empties only its own `outDir`, and Angular deletes only its own output path); both orders were run and neither removed the other's output. `npm test` does run `test:web` after Jest.
- **The build is written to `dist/web` itself** (`outputPath: { base: "dist/web", browser: "" }`), not the CLI's default `dist/web/browser`.
- **Where the static files are looked for.** §5.2 says `<cwd>/web/`. That is the release package's layout; in a checkout `web/` holds the sources and `ng build` writes `dist/web/`. `findStaticRoot` takes the first of `web/` and `dist/web/` that holds an `index.html`, and the server will not start with `QUILLTAP_UI=angular` in production when neither does.
- **How the files are served.** `static.ts` lists the build once at start and answers from the list, so no request path is joined to a directory, and a symbolic link is not followed. Beyond §5.2: a file the build did not hash (`index.html`, everything copied from `public/`) is `no-cache` with a weak `ETag` of its size and modification time; "hashed" is a root-level `<name>-<8 characters>.js` or `.css` (and its map) or a file under `media/` with that suffix; `HEAD` is answered; another method is a 405 with `Allow`; a path that is not valid percent-encoding is a 400; an address is "not a file" when its last segment has no extension, and a path with an extension that is no file is a 404.
- **`QUILLTAP_UI` is read once, by `resolveUi` (`server/http/pages.ts`), which `server/main.ts` calls where it used to make Next.** A value other than `react` or `angular` stops the server at start. Re-fitted to V5's reload boundary when `main` was merged in: `main.ts` is evaluated once and holds whatever it imports statically, so it reaches `pages.ts` only through `import()` and holds a `PagesSource` (for `react`, Next's request handler; for `angular`, the dev server's address in development or the build's file list in production), never a pages handler. `createServerRequestListener` in `server/app.ts` takes that source in place of Next's handler and each copy of `app.ts` builds its handler over it with `createPagesHandlerFor`; so `pages.ts`, `static.ts` and `dev-proxy.ts` are served by the next request after a save, like a route, need no entry in `DEV_RESTART_FILES`, and nothing is made twice (the file list is data, read once at start). For "Next is never loaded", `next` is imported inside `main.ts`'s `react` branch (`await import('next')`) and no longer at the top of the file; in `react` mode `prepareStandaloneNextConfig`, `next()` and `prepare()` run at the points they did. `server/main.ts` changed in five places (the `next` import, the source it holds, the branch on the UI, `prepareNext`, and the hand-over of an unclaimed `upgrade`, loaded per upgrade as the two API sockets' handlers are); `server/app.ts` in one function; `server/start.ts` is untouched. `ui-pages.test.ts` holds the shape of `main.ts`.
- **The dev proxy.** `server/http/dev-proxy.ts` (a file of its own, not part of `pages.ts`) sends a page request on with `fetch` and answers through `handleRequest`, so the origin gate, the security headers and compression apply as to any page. The `Host` sent on is the dev server's own, so its host check passes whatever name the browser used. The reload socket is any `upgrade` the two API paths did not claim; it passes `checkRequestOrigin` before it is connected. With the dev server down a page answers 502 and says to run `npm run dev:web`. In production with `QUILLTAP_UI=angular`, an unclaimed upgrade is ended.
- **The content security policy, measured.** `ANGULAR_PAGE_CONTENT_SECURITY_POLICY` is `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' https://api.openai.com https://api.anthropic.com https://openrouter.ai; frame-src 'self'; frame-ancestors 'self'`: the React page's policy with `'unsafe-eval'` and `'unsafe-inline'` gone from `script-src`. Measured in Chromium with a page that drew two Mermaid diagrams, a KaTeX formula and a Graphviz graph and read a PDF through `/pdf.worker.mjs`: under `script-src 'self'` only Graphviz failed (`WebAssembly.instantiate` refused); with `'wasm-unsafe-eval'` all four worked with no violation; without `'unsafe-inline'` in `style-src` the `style` attributes KaTeX and Mermaid write were refused. The PDF was text only, so the PDF reader's WebAssembly image decoders were not exercised; `'wasm-unsafe-eval'` covers them if a lane turns them on. The shell itself, and the dev server's client and reload socket, run under the policy with no violation. `inlineCritical` is off in `angular.json`, because the critical-CSS inliner writes an inline `onload` handler the policy would refuse. The static and proxy answers set the policy themselves, so API answers keep the React policy until C3 makes this one the default. `angular-policy.test.ts` pins the text and fails if a directive allows what the React policy does not.
- **`lib/query/query-client.ts` cannot be imported by the app as it stands:** it takes `QueryClient` from `@tanstack/react-query`, which would put React's bindings in the bundle. A1's `app.config.ts` creates the client with the same three defaults; A3 gives both UIs one factory (taking `QueryClient` from `@tanstack/query-core` in `lib/` would do it).
- **`queryKeys.system.status` is new** (`lib/query/keys.ts`): no client read `/api/v1/system/status` through the cache before.
- **Styles.** `web/src/styles.css` is §5.3's: Tailwind with `source(none)` and `@source "./app"`, then the three shared files from `app/styles/`. Tailwind runs through `web/.postcssrc.json`, because the Angular CLI reads a PostCSS configuration only as JSON (the root's `postcss.config.js` is Next's) and would otherwise take the root's `tailwind.config.ts` for a Tailwind 3 configuration. `app/globals.css` holds rules the three imports do not carry: the `@font-face` rules for Inter and EB Garamond, the base layer's border colour and `body` rule, the `slideInUp` keyframes and the toast's reduced-motion rule, the `::highlight` rule for conversation search, and the narrow `html` rule. A1 does not copy them (no new CSS for the port); A5 or C3 must say where they go.
- **`index.html`** carries React's title and description (`app/layout.tsx`), the viewport of §5.2, and `icon.svg`, copied from `app/icon.svg`; `public/` is copied whole, less `uploads/`.
- **Not installed yet:** `@angular/router` (A6 has the first route) and `@angular/forms`.
- **What each gate does about `web/`.** `npx tsc`: excluded (`tsconfig.json`, `tsconfig.build.json`); `ng build` type-checks it. `npm run typecheck:tests`: reads `__tests__/` and `scripts/` only, unchanged. ESLint: covered, by two new `angular-eslint` blocks (the TypeScript rules with the `qt` selector prefix and the Node-globals rule; the template rules with the accessibility set), and `.angular/` is ignored. Jest: both configs ignore `<rootDir>/web/`. The spelling sweep: covers it (every tracked file). `scripts/docs-only.sh`: unchanged; `web/` holds no documentation. The layer map and its ESLint blocks: `web/` is not a mapped root yet, so it is unchecked in both directions until A2 makes it a ui-layer root (§5.8). The grep-tests that walk named roots (`lib`, `app`, `components`, `hooks`, `server`), `check-qt-classes`, `check-css-vars`, `check-theme-hooks`, `check-modal-shell` and `client-action-literals`: none walks `web/`; A2 re-aims each (§5.8). `knip.json`: not changed; knip is not installed and no gate runs it, and its `project` glob already takes in `web/`. The fs boundary: `server/http/static.ts` is on the allowlist under a heading of its own, the one existing test A1 edited. The dev server's watcher (`WATCH_IGNORED_DIRS`, `vite.config.mts`) ignores `web/` and `.angular/`: `ng serve` watches them, and an Angular edit must not reach the server's runner or restart the job child.
- **The root `.swcrc` (V7) is Jest's alone.** The Angular builders compile with esbuild and Vitest with Vite; neither reads it. `ng build` wrote the same hashed bundle with the file present and with it moved away, and `ng test` passed both ways. Both Jest configs are `main`'s plain objects with the one `<rootDir>/web/` ignore line added to each.
- **CI** has a Web (Angular) job (`npm run build:web`, a check that `dist/web/index.html` exists, `npm run test:web`), skipped with the suites on a docs-only pull request and required by CI Summary.
- **`.claude/launch.json` is untracked,** so the `quilltap-v4test-angular` entry is written out in `DEVELOPMENT.md` and the pull request for the coordinator to add.
- **Proved in the cloud session, on a scratch data directory, after V5 was merged in:** with `QUILLTAP_UI=angular` the shell shows the version from `npm run build:web`, `npm run build:server` and `npm start` (the bundle, `dist/server/main.mjs`) and under the new `npm run dev` beside `npm run dev:web`; the reload socket reaches the browser through the Node server, and an edit to an Angular file appears without a manual reload; an edit to a route and an edit to `dev-proxy.ts` are each served by the next request with the server's process id unchanged; a deep link serves `index.html`, and a missing asset is a 404. With `QUILLTAP_UI` unset or `react`, the pages' and the API's answers equal those of `main`'s own `server/main.ts`, `app.ts` and `pages.ts`, in development and from the bundle. In that session `npm run build`'s first half, `next build` under Turbopack, failed on `main`'s own code (it could not resolve the job child's entry in `lib/background-jobs/host/processor-host.ts`), so the pages were built as CI builds them, `next build --webpack`; A1 touches nothing on that path. Not proved there: anything on V4test. The shipped tree does not carry the Angular build until C4 (`standalone-layout.test.ts` lists `server/http/static.ts` as a reader of the working directory whose files are not shipped yet), and `QUILLTAP_UI=angular` in it stops at start with the message that names `npm run build:web`.
- **Docs touched beyond the changelog and this entry:** `DEVELOPMENT.md` (running and building the app, `QUILLTAP_UI`, the launch entry), `rules/frontend.md` (a new section, "The Angular app (5.0 port)") and its line in `rules/README.md`, `rules/platform.md` (choosing the UI, the static files, the policy), `rules/workflow.md` (two gates, the CI job), `.claude/commands/commit.md` (the two commands).

**A2 — Gates.** 2026-12-22, pull request for A2. Built in a cloud session beside A3, with the donor extracted (`scripts/fetch-donor.sh`, `c456013d8`). Nothing installed. Findings, departures and choices:

- **The donor's gate scripts are not in the archive.** §5.8 says to bring the donor's `check-qt-classes`, `check-css-vars` and `check-a11y-names`. The pinned archive holds `apps/web/src` only, and those scripts lived in the donor's `scripts/`, so none could be read. Instead: the existing `scripts/check-qt-classes.mjs` and `scripts/check-css-vars.mjs` now walk `web/src` as well (one script and one rule set for both UIs, against the CSS both share, which is what "pointed at the shared CSS" asks), and `check-a11y-names` was written new from the row's own words.
- **One reader of Angular markup, `web/scripts/lib/templates.ts`.** It finds each `@Component` and `@Directive` with the TypeScript compiler API and parses the inline `template` with `@angular/compiler`'s `parseTemplate`, the parser the build uses, so `@if`, `@for`, `<ng-template>`, `<ng-content>` and bound text are read as Angular reads them; a `host` object is read the same way. From it: `classesOf` (static `class`, `[class.x]`, the string literals of `[ngClass]`, `[class]` and `className`) and `attributesOf` (static, and the literals of `[attr.x]`, both arms of a ternary included). A template that is not a plain string literal is a finding in every gate, since none could read it. Jest imports `@angular/compiler` (ESM) through one more name in `transformIgnorePatterns`.
- **`check-theme-hooks` (rule 6).** Over `web/` it fails on a hook class the catalogue lists as removed and on a literal value of a closed variant attribute that the catalogue does not list, in a template or a `host` object; it prints how many catalogued names `web/` does not write yet (`--verbose` lists them) and fails on them only under `--require-web-hooks`, which is C1's switch. The row also says "a hook or state class the catalogue does not list" fails: the catalogue is not the list of all `qt-*` classes (1,339 are defined in CSS, 251 hooks are catalogued), so a class that exists nowhere is failed by `check-qt-classes` rule 3 over `web/src`, and a class that is defined in CSS but uncatalogued is allowed, as it is for React.
- **`check-qt-classes` skips a component's own selector** (`qt-root`), which is a `qt-` name that is not a class. Both older scripts took `--also <file>` so a self-test can plant a file without writing into the tree; `check-css-vars` now prints a line when it passes.
- **`check-a11y-names` (`web/scripts/check-a11y-names.ts`).** An `input`, `select` or `textarea` needs `aria-label` or `aria-labelledby` (static or bound), a wrapping `<label>`, or a `<label for>` whose value is the control's `id` (the same literal, or the same bound expression); `type` `hidden`, `submit`, `button`, `reset` and `image` follow their own rules. A `<button>` or `role="button"` needs text, an interpolation, an `<img alt>`, projected content, a child component that is not decorative (`qt-icon`, `qt-glyph`, `qt-spinner`, `qt-avatar`, `svg` are), or `aria-label`; `title` alone is not a name. A `<dialog>` or `role="dialog"`/`"alertdialog"`, on an element or a host, needs `aria-label` or `aria-labelledby`. It overlaps `angular-eslint`'s template rules on purpose: those read one element, this reads the label that sits elsewhere in the template.
- **`check-modal-shell` for Angular is a second entry point** (`web/scripts/check-modal-shell.ts`; `.ts`, not the `.mjs` §5.6 names, because it shares the TypeScript reader), as §5.8 allows where the two forms differ; `scripts/check-modal-shell.mjs` is unchanged and still holds React. Its rules: an element with `qt-dialog-overlay`, or `fixed` with `inset-0`, only in the component whose selector is `qt-modal` or `qt-wizard-modal` (one component each); a template that renders a shell and holds an `input`, `select`, `textarea` or an `*-editor` element binds `dirty` on that shell; `document.body` is named in no file outside an allow-list. Both allow-lists are empty and a stale entry fails. A4 builds the shells and adds its one scroll-lock file to the list.
- **The two new scripts run as `npm run lint:web`,** the last step of `npm run lint`, so `package.json`'s `lint` line changed by one appended command.
- **Layering.** `web/**` is a root in the ui layer (`architecture/layers.json`). "Nothing outside `web/` imports from it" is a new measurement in `layering.test.ts` with no baseline (it is clean), proved on the real graph and on a planted file; `resolveSpecifier` learned `@web/`. ESLint forbids `@/web`, `@/web/**` and `@web/**` outside `web/` in the block that already keeps `app/` a leaf.
- **Browser-safe imports** (`source-gates.test.ts`). Starting from every file under `web/src`, the test follows static and dynamic imports through the existing graph helper and fails on a chain that reaches a Node built-in, a React package (`react`, `react-dom`, `next`, `scheduler`, `@tanstack/react-*`, `@lexical/react`, `react-markdown`, `react-syntax-highlighter`, `@dnd-kit/*`), the database driver, `lib/database`, `lib/repositories`, a plugin registry or the provider catalogue's server side, or any `.tsx` file; it prints the whole chain. Type-only imports are not edges (they are erased). Clean today.
- **No twin.** Threshold three: a file under `web/` that exports three or more function names that one `lib/` module also exports fails, naming both. Clean today.
- **No component styles.** Read from the decorator, not grepped: `styles`, `styleUrl`, `styleUrls` and `templateUrl` (the last is D13's other half, and A1's rule) fail.
- **One reader.** `window.quilltap` (and `globalThis.quilltap`) only in a file named `shell-bridge.service.ts`; `document.title` only in `document-title.service.ts`; `localStorage` only in `persistent-state.ts`; and at most one file of each name under `web/src/app`. The names are A2's choice; the phase that writes each file (A4, A6) keeps the name or changes the constant in `__tests__/helpers/web-source-gates.ts`. `sessionStorage` is not covered: the row does not name it.
- **The four re-pointed tests.** `client-action-literals`, `responses` and `clientUuid` walk `web/src` with their rules unchanged, each with a planted case. `error-body-chokepoint` could not take its React rule as it is: over `lib/hooks/` it fails on any `.error` or `.message` read, which in a whole app would fail on every `query.error()` and every chat message. Over `web/src` it fails on the reads that are the bug: `.error` or `.message` of a parsed body (the result of `.json()`, or a value named `body`, `errorBody`, `responseBody`, `json` or `info`), by property, by index or by destructuring. Narrower than React's, and written down in the test.
- **`web/port/lanes.json`.** `roots` (`components`, `hooks`, `lib/hooks`, `app`), `owners` (id to a title and the `angular` folders it writes), `assign` (id to paths; `*` within a folder, `**` across folders, brackets literal) and `notPorted` (path and reason). 1,226 files: 1,149 owned by 38 owners and 77 not ported (the shared CSS under `app/styles/`, which stays where it is; the old alias routes of D17 and each redirect-only `page.tsx`; READMEs). Tests are not assigned. `lanes.test.ts` fails on a file with no owner, with two, on a path that matches nothing, on an owner id outside L1 to L32 and A1 to A8, and on an Angular folder two owners both claim. There is no A2 or A8 owner: neither ports a React file.
- **Where the lane table did not settle a file, and what was chosen** (each is a detail a lane may revisit with the coordinator):
  - `components/chat/hooks/` is L3's in the table, but its document, terminal and gallery hooks serve L8, L9 and L7, which the table gives the matching components; each hook went with its component.
  - `components/setup-wizard/` is split: the first-run steps, quick setup and the recovery-key screen are A5's (§6 gives A5 the three start-up surfaces), the provider wizard is L25's. **A5's third step (`app/setup/providers`) mounts `ProviderWizard`, which is L25's and lands later;** the spec does not say what A5 shows there until then. Left for the coordinator.
  - A `page.tsx` that only redirects is `notPorted` (the redirect is the server's or the router's), not its table row's lane.
  - `hooks/usePersistentState.ts` is A4's, with the one `localStorage` reader. `components/settings/model-selector.tsx` is L22's by the table, though A4's list has a model selector; A4 should take it from L22's file or say so.
  - The Angular folder names for lanes that share a tab kind (`new-chat`, `salon-room`, `salon-staff`, `salon-tools`, `salon-housekeeping`, `item-browser`, `disguises`, `library`, `settings-providers`, `settings-cards`, `settings-data`, `help`) are A2's; the foundation's are `data` (A3), `ui` (A4), `startup` and `theme` (A5), `workspace` (A6), `editor` (A7).
- **The census, `scripts/port-census.ts`** (extractors in `scripts/lib/port-census.ts`). One extractor per list reads both sides into one form. *Paths:* string and template literals, and literals joined with `+`, that start `/api/`, matched to the registry's route (`/api/v1/chats/[id]`) with `?action=<name>`, or `?action=*` when the name is computed. *Keys:* each `queryKeys.a.b`, marked `invalidate` inside `invalidateQueries`, `removeQueries`, `resetQueries`, `refetchQueries` or `cancelQueries`, `write` inside `setQueryData` or `setQueriesData`, else `read`. *Hooks:* catalogued hook classes, state classes and variant attributes. *Strings:* §5.9's list, plus `apiErrorMessage`'s fallback and the arguments of prompts and alerts; white space collapsed; a computed string compared by its fixed pieces; a string kept in an Angular class instead of the template counts as present. *Shortcuts:* literals equal to an id in `lib/keyboard/shortcuts.ts`. `--check` reads `web/port/<owner>/divergences.md` (``- `list: item` — reason``) and fails on an unrecorded line, a recorded line with no reason, and a stale one. `--inventory` and `--all` are additions.
- **What the census does not see.** A string handed to a React component through a prop other than the four attributes (`label="Save"`: 761 `label=` props today) is read only where that component renders it, which may be another owner's file. A string built by a helper call is not read. A hook class assembled from pieces (`` `qt-badge-${tone}` ``) is not read on either side. The census counts presence in the owner's folders, not that the string is on the same control; the reference run (A8) is the check of that.
- **The census on today's tree** (`--all`): every owner's Angular side is empty, so the figures are the React inventory. 9,838 lines in all: 415 paths, 352 keys, 1,258 hooks, 7,796 strings, 17 shortcut ids (a line is counted once per owner that has it). The largest are L23 (796), L11 (595), L27 (575), L28 (564, of which 276 are hooks: it is the theme editor) and L7 (507).
- **`tsconfig.tests.json` includes `web/scripts/**/*.ts`,** so `npm run typecheck:tests` reads the gate scripts; ESLint's Angular block ignores `web/scripts/**`, which is Node code and not part of the app.
- **No CI change.** The gates are in `npm run lint` and in the unit shards, which CI already runs.
- **Docs touched beyond the changelog and this entry:** `rules/frontend.md` (the gates, `lanes.json`, the census), `rules/platform.md` (`web/` as a leaf root), `rules/themes.md` (the three checks read `web/`), `rules/workflow.md` (three rows in the gates table).
