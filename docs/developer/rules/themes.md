# Themes and styling

Read before changing anything under `lib/themes/`, `themes/bundled/`, `app/styles/`, the theme editor, the specimen gallery, or before adding a CSS class or CSS variable. Part of the [rules index](README.md); the rules that apply to every task are in [CLAUDE.md](../../../CLAUDE.md).

## `qt-*` semantic classes

**`qt-*` semantic classes:** themes depend primarily on these. If you'd add a new Tailwind class, add it to a `qt-*` utility instead, then apply that.

## Undefined `qt-*` classes (lint gate)

**A `qt-*` class that resolves to nothing is invisible to every check but a human eye**, so `npm run lint` runs `scripts/check-qt-classes.mjs` as a third gate (after ESLint and the spelling sweep). It fails on an undefined utility in the `qt-bg-`/`qt-text-`/`qt-border-`/`qt-shadow-` families, and on any `qt-*` token carrying a variant prefix: Tailwind generates variants only for utilities it knows about, and anything inside `@layer utilities` is invisible to it, so `hover:qt-bg-muted` is an undefined class name, not "`qt-bg-muted`, on hover." Write every state form out by hand, escaped, in [`app/styles/qt-components/_utilities.css`](../../../app/styles/qt-components/_utilities.css). A bare class in `app/` / `components/` markup must be defined in app CSS, be a catalogued theme hook or state, or be listed in the script's `MARKERS` with a reason (stale markers fail too). `lint:fix` does **not** run this gate.

## Undefined CSS variables (lint gate)

**A `var(--name)` that names nothing is just as invisible**: the whole declaration goes invalid and the browser inherits. `npm run lint` runs `scripts/check-css-vars.mjs` as a fourth gate over `app/**/*.css` — every property must be declared in app or bundled-theme CSS, set from TS (`'--name'`), or be a hook `var(--hook, <fallback>)` whose fallback resolves. The real tokens are `--color-*` (complete colours — never `hsl(var(--color-*))`) and the `--qt-*` variables in `_variables.css`; shadcn names (`--primary`, `--border`) and `--qt-primary` / `--qt-border` / `--qt-text-primary` do not exist.

## The narrow layout's CSS

**All narrow CSS lives in `app/styles/qt-components/_narrow.css`**, imported last from `_index.css` so it wins its ties. Its one width is `NARROW_MAX_WIDTH` (639 pixels, `lib/layout/breakpoints.ts`, read by code through `useNarrowLayout()`): `@media (max-width: 639px)` for the shell, and `@container qt-salon (max-width: 639px)` inside a chat (`.qt-chat-layout` declares `container: qt-salon / inline-size`, which in current browsers also makes it the containing block of a `position: fixed` descendant, as `qt-homepage-grid` found: portal such things to `<body>`). `__tests__/unit/styles/narrow-breakpoint.test.ts` fails if a query in the file names any other width, if a container query names another container, or if the file stops being imported last. Its classes (`qt-narrow-menu-button`, `qt-narrow-drawer-scrim`, `qt-collapsed-nav-label`, `qt-narrow-pane-switch`, `qt-narrow-composer-tools-button`, `qt-narrow-composer-tools-sheet`) are catalogued hooks with specimens; its variables are `--qt-narrow-drawer-width` and `--qt-narrow-scrim-bg` in the token registry (left-sidebar group), and `--qt-app-height`, set from TS on `<html>` while narrow.

## Generated variable files

**`app/styles/_theme-defaults.css` (semantic `--theme-*`) and `app/styles/qt-components/_variables.css` (component `--qt-*`) are generated** from the theme token registry (`lib/themes/registry/`, one file per group; choices such as density in `choices.ts`). Add or change a default there, then `npm run generate:theme-variables`; `npm run lint` fails while they disagree. `DEFAULT_THEME_TOKENS` is read from the registry. Hand-written root rules live in `_base.css`. `npx tsx scripts/theme-snapshot.ts --check` (and its Jest test) is the guard that a theme-CSS change moved no resolved value — colours compare by rendered RGBA, so an equal formula passes; record new names with `--add`.

## The compiled `qt-*` layer

**The compiled qt-* layer is not a file.** `scripts/lib/qt-components-css.mjs` compiles `app/styles/qt-components/` with Tailwind against the shared token map (`app/styles/theme-tokens.css`) in memory, and its one consumer is Calliope's styled-by table (`lib/themes/assist/styled-by.generated.json`, via `scripts/lib/styled-by-sources.ts`). After any change under `app/styles/qt-components/` (or to the token map), run `npm run generate:theme-styled-by`; `npm run lint` (`check-theme-references`) fails while the table is stale. Also consider the specimen gallery and the bundled themes.

## Bundle format

**Bundle format (`.qtap-theme`)** is primary: declarative zip archives (JSON tokens, CSS, fonts, images), no build tools. **Version 2** (`formatVersion: 2`) is the only format loaded: validated, resolved, scoped and compiled server-side by `lib/themes/engine/` (pure; files read by `lib/themes/theme-bundle.ts`), and the client injects the compiled CSS as is. A version 1 bundle or a plugin's theme is **refused, never registered** (`lib/themes/refused.ts`): listed on the Appearance card with an uninstall button (bundles only), refused at install before anything is written, and the active theme falls back to the default with one notice. Nothing is auto-deleted.

## The icon registry

**An app icon is a name in `lib/icons/registry.ts`** (`ICON_REGISTRY`, `IconName`, `isIconName`; core layer, no imports, so server code such as the navigation and settings registries and the theme bundle reader may read it too). Components draw one with `<Icon name>` (`components/ui/icon.tsx`). `app/styles/qt-components/_icons.css` is generated from the registry (`npm run generate:icon-css`; lint fails while it is stale). A theme overrides an icon by its name, so a name is permanent once themes can target it. The full list is [ICON_INVENTORY.md](../ICON_INVENTORY.md).

## Bundled and installed themes

6 bundled themes (Art Deco, Earl Grey, Great Estate, Madman's Box, Old School, Rains) ship as bundle dirs in `themes/bundled/`. Installed bundles live at `<dataDir>/themes/<themeId>/` (index `themes-index.json`). Registries support remote browse/install with Ed25519 verification.

## Architecture

**Architecture:** registry singleton `lib/themes/theme-registry.ts` (sources `default`/`bundle`, plus the refused list); loader `lib/themes/bundle-loader.ts`; archives validated, extracted and packed only by `lib/themes/bundle-archive.ts` (app and CLI alike, under the app's path rules); registry client `lib/themes/registry-client.ts`; crypto `lib/themes/crypto.ts`; the manifest and tokens documents are Zod in `lib/themes/engine/document.ts`, published as `public/schemas/qtap-theme.schema.json` / `qtap-theme-tokens.schema.json` (`npm run generate:theme-schemas`); asset/font routes under `app/api/themes/`. Authoring guide [THEME_DEVELOPMENT.md](../THEME_DEVELOPMENT.md); token reference [THEME_TOKENS.md](../THEME_TOKENS.md) is generated (`npm run generate:theme-tokens-doc`), and `scripts/check-theme-references.ts` fails lint while it or the schemas are stale.

## Drafts, the preview and the client engine

**Drafts, the preview and the client engine (Calliope's Atelier).** A theme draft is the folder `Themes/<id>/` in Quilltap General, and `lib/themes/drafts/` is the one door to it (text through `writeDocument`, other files through `storeMountFile`, reads through `readDocument` / `readDocumentBytes`); nothing else spells the location, and the chunker, embedding scheduler and blob normalisation skip it. **A draft keeps its original images; an install carries WebP** (`lib/themes/convert-images.ts`, at install only). Install goes through the ordinary bundle install and then bumps the draft's patch version. **A preview reaches the DOM only through the theme provider's preview slot** (`setPreview`) — never an injected stylesheet beside it. Client code imports the engine only through `lib/themes/engine/client.ts` (no Node built-ins, PostCSS or logger — a test walks its imports). Every descendant rule a theme compiles (custom CSS, icon overrides) is wrapped in the `@scope` boundary from `engine/boundary.ts`, so a nested element wearing another theme (the Atelier panel, preview cards) is untouched — never emit a bare `[data-theme="id"] X` rule. Contrast pairs live in `lib/themes/registry/contrast.ts`, measured by `checkContrast`; failures are warnings, but `npm run lint` holds the default and bundled themes to every pair (`scripts/check-theme-contrast.ts --check`, exceptions in `themes/bundled/contrast-exceptions.json`, kept empty). Routes `/api/v1/theme-drafts`. **A token value is parsed or formatted only by `lib/themes/engine/values/`** (null for anything not fully understood, which the editor then leaves as written) and type-checked only by `engine/type-check.ts`; **a tokens document is edited only by pure functions** — `lib/themes/editor-model.ts` and `engine/primitives.ts` — which the editor's components call, never building a document themselves.

## Draft operations

**A draft's manifest and files change only through named operations** (`lib/themes/drafts/operations.ts`, uploads checked and named by `uploads.ts`; `?action=` on `/api/v1/theme-drafts/[id]`). Each takes the `manifestRevision` it read (a content hash of `theme.json`; stale → 409) and the server rewrites `theme.json` — **never a client-built manifest**, and the tokens `PUT` no longer carries name or description. **What uses what is `bundleFileUsage`** (`lib/themes/engine/usage.ts`): the one source for the set the asset and font routes serve a draft, the files marked unused (left out at install), and whether a file may be removed — never re-derive it. Two dependencies, one importer each: `fontkit` (reading a font's tables) only in `lib/themes/font-info.ts`, `wawoff2` (TTF/OTF → WOFF2, at install only; the draft keeps its originals) only in `lib/themes/convert-fonts.ts`. The stylesheet saves like `tokens.json` — whole text, its own content-hash `stylesRevision` on the `PUT`, stale → 409 — and is attached and detached by `set-styles-file` / `clear-styles-file`; scoping stays on the server. A draft is created only by `createDraft` (blank or a copy) or `importDraft` (a `.qtap-theme`, checked by `bundle-archive.ts` as an install would, always a new draft under a free id), both through `writeNewDraft`.

## The code editor

**Highlighted source is edited only in `components/code-editor/`** (Lexical plain text + `@lexical/code-prism`, JSON and CSS): the theme editor's CSS section and Document Mode's `.json` / `.css` branch (`app/salon/[id]/components/document-editor-kind.ts`, textarea past 100,000 characters) both use it. It must hand back exactly the bytes it was given — tabs, line endings, final newline — emit nothing on open, own its text and emit debounced changes (no per-keystroke whole-document state). Never add a second highlighting editor beside it.

## Specimens and the inspector

**A new hook needs a specimen; the inspector reads stylesheets only on selection.** Every hook in `lib/themes/hooks/` has an entry in `components/theme-specimens/specimens/` drawing the element by spreading `el` (instances from `specimenInstances`); `coverage.test.tsx` fails on a hook without one, a stale one, or an instance selector that matches nothing. Specimens make no request and write nothing, and the gallery (`theme-specimens` tab) only reads the preview. Inspect mode (`components/theme-inspect/`: `InspectProvider`, pure `model.ts`, `dom.ts`, `report.ts`) walks classes on pointer move and reads the stylesheets only when an element is chosen — never on pointer move; its listeners are window capture listeners, all removed when it is off; it never reads text content; its layer wears the house default. What may not be inspected is marked `data-inspect-ignore` (a `data-inspect-target` inside reopens it). The editor and gallery reach it only through registered bridges (`registerEditor` / `registerGallery`).

## The CLI's engine

**The CLI carries the app's engine.** `npx quilltap themes` validates, installs and exports through `packages/quilltap/lib/theme-engine.generated.js`, bundled from `lib/themes/` by `npm run build:cli-theme-engine`; lint fails (`--check`) while it is stale, so rebuild it after any change to the engine or `bundle-archive.ts`. `quilltap themes create <name>` writes `blankThemeBundle` (`lib/themes/blank-bundle.ts`) — the same files the Atelier's `createDraft` writes for a blank draft — so a new theme starts one way from either door; never hand-write a second blank bundle.
