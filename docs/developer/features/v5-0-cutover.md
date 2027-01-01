# 5.0 spec 4 — Cutover

**Status:** Proposed 2026-12-21, written against `HEAD` = 1d9cf53c1 (4.21.0-dev.15). C1 run, C2 landed and C3 made 2026-12-23; C4 made 2026-12-24 (§9). Part of the [5.0 set](v5-0.md); run by [the runbook](v5-0-runbook.md). Needs [spec 1](v5-0-server.md), [spec 2](v5-0-angular.md) and every lane of [spec 3](v5-0-surfaces.md).

The Angular app becomes the only front end. React, Next.js and everything that existed for them are deleted in one change, the package takes its final shape, the rules are rewritten for the code as it now is, and 5.0.0 is released.

## 1. What is wanted

- Proof, before anything is deleted, that the Angular app has everything 4.21 has (D10).
- A period in which the Angular app is the default on `main` and React is still one variable away.
- One deletion, after which no file, dependency, script, test, gate or document refers to React or Next.js.
- A tarball the desktop shell and the CLI start without a change on their side.
- An upgrade from 4.20 that needs nothing from the user.

## 2. Out of scope

- New features, and the phone and tablet interface.
- The follow-ups in §10.

## 3. Known state

- **React and Next dependencies to remove:** `next`, `react`, `react-dom`, `@tanstack/react-query`, `@tanstack/react-query-devtools`, `@tanstack/react-virtual`, `@lexical/react` (*changed 2026-12-22: `lexical`, `@lexical/markdown` and the Lexical node packages the Markdown converter in `lib/` imports stay, by the owner's ruling on A7; see spec 2 §5.7*), `react-markdown`, `react-syntax-highlighter`, `@dnd-kit/*`, `eslint-config-next`, `@testing-library/react` and its companions, the React type packages. *Check each against `web/` and `lib/` before removing:* `prismjs`, `katex`, `mermaid`, `dompurify`, the `unified` family, `@xterm/*`, `@hpcc-js/wasm-graphviz` and `svg2roughjs` are used by the Angular app and stay.
- **React-only `lib/`:** `lib/hooks/**`, `lib/toast.tsx`, `lib/alert.tsx`, `lib/query/query-client.ts` if the Angular app does not use it, `lib/navigation/workspace-redirect.ts`, and the React parts of `lib/spellcheck`, `lib/text-replacement`, `lib/keyboard` and `lib/mentions`.
- **Tests:** about 409 React test files (`__tests__/unit/components`, the non-API part of `__tests__/unit/app`, `__tests__/unit/hooks`, and colocated ones), the jsdom Jest project and `jest.setup.dom.ts`.
- **Gates that walk the React tree:** `check-theme-hooks.ts`, `check-qt-classes`, `check-css-vars`, `check-modal-shell.mjs`, `client-action-literals.test.ts`, `responses.test.ts`, `error-body-chokepoint.test.ts`, `client-server-only-modules.test.ts`, `layering.test.ts`, `fs-boundary-chokepoint.test.ts`, the `clientUuid` test, the specimen coverage test, `knip.json`. Spec 2 A2 gave each a second target; this spec removes the first.
- **What the package holds until now** is in spec 1 §5.9: Next's standalone tree for the pages, beside the Vite build.
- **Help pages** describe the app by what a user sees, which does not change. A grep for `Next`, `React` and addresses that are dropped (D17) finds what does.

## 4. What can go wrong

1. A surface that passed its lane but fails against a real, old, large instance.
2. A theme installed in a 4.x instance that styled a hook the Angular markup emits differently.
3. A saved workspace layout that the Angular shell reads differently.
4. A tarball that starts in CI and not in the desktop shell, whose runtime and native modules differ.
5. A dependency removed that something in `lib/` still imports at run time.

Each has a check in §5.1 or §5.4.

## 5. Design

### 5.1 The audit (C1)

Nothing is deleted until all of these hold on one commit, and the results are written into §9:

1. **The census is clean.** `scripts/port-census.ts --all --check`. Every line in every `divergences.md` has an accepted reason; the owner reads the combined list.
2. **Every file is accounted for.** The `lanes.json` completeness test passes, and every `not-ported` entry has its reason.
3. **Every tab kind has a view.** No kind renders the not-ported pane.
4. **Both Playwright projects pass**, and the axe project.
5. **The theme contract.** `check-theme-hooks.ts` is switched to fail on a catalogued hook missing from `web/`. The specimen coverage test passes against the Angular specimens. Each bundled theme is opened on V4test in the Angular app and compared, surface by surface, with React on the same instance.
6. **The drift list is empty**: every React fix since stage 0 is marked carried.
7. **A real instance.** A copy of a long-lived 4.20 instance (the upgrade test bed the owner keeps; the owner restores it first) is opened by the 5.0 server with `QUILLTAP_UI=angular`: it migrates, unlocks, opens its longest chat, scrolls it, sends a turn, opens Document Mode, the Library, Settings and a character with a large vault. **Only the owner can run this.**
8. **A saved layout.** A workspace layout saved by React in that instance opens with the same tabs and panes.
9. **The shell.** A locally built tarball runs in the desktop shell with `QUILLTAP_UI=angular`: the native menu navigates, share works, a terminal opens. **Only the owner can run this.**

### 5.2 The switch (C2)

`QUILLTAP_UI` defaults to `angular`. React is still present and `QUILLTAP_UI=react` still serves it. `main` stays in this state for as long as the owner wants to use the Angular app day to day before the deletion; the runbook waits for their word. Bugs found in this period are fixed in Angular only.

### 5.3 The deletion (C3)

One change, in this order within it:

1. **Code.** `app/` (after its styles and `icon.svg` have moved, below), `components/`, `hooks/`, `lib/hooks/`, the React-only `lib/` files of §3, `next.config.js`, `next-env.d.ts`, `tailwind.config.ts`, the Next parts of `server/http/pages.ts`, and the `react` branch of `QUILLTAP_UI`. The variable itself goes: there is one UI.
2. **Styles.** `app/globals.css` and `app/styles/**` move to `web/src/styles/`, with `git mv`. `generate-icon-css.ts`, `generate-theme-variables.ts`, `check-qt-classes`, `check-css-vars` and `check-theme-*` are re-pointed. `postcss.config.js` stays only if the server's own use of PostCSS needs it; the Angular build has its own.
3. **Port scaffolding.** `web/port/` (`lanes.json`, every `divergences.md` after its content is copied into §9 here), the not-ported pane, `scripts/port-census.ts`, `scripts/fetch-donor.sh` and its archive `scripts/donor-src-c456013d8.tar.gz`, the `react` Playwright project, the Lexical recorder and its fixture (the Angular editor's own output becomes the fixture), the React freeze check and the drift list.
4. **Dependencies.** §3's list, each removed only after `npx tsc`, the server build and `ng build` pass without it. `package-lock.json` is regenerated with the repository's pinned npm.
5. **Tests.** The React tests, the jsdom project, `jest.setup.dom.ts`, `@swc/jest`'s JSX setting.
6. **Gates.** Each gate of §3 loses its React target. `eslint.config.mjs` loses `eslint-config-next`, the React and hooks rule sets and the `@next/next/no-img-element` reference. `tsconfig.json` loses the `next` plugin, `jsx`, and the `.next` includes; `tsconfig.build.json` goes if nothing uses it. `knip.json` takes the Angular entry points. The test that fails on a tab kind without a view is switched on.
7. **Security policy.** The page policy is the one spec 2 A1 measured for Angular: no `'unsafe-eval'`. `'unsafe-inline'` for scripts goes if the built `index.html` has no inline script; the built file is checked.

After it, `ggrep -ril "next\b\|react" --include='*.ts' --include='*.json' --include='*.mjs' .` over tracked files outside `docs/` and `node_modules` finds only words in prose and the names of things that happen to contain them; each remaining hit is read.

### 5.4 The final package (C4)

```text
server.js   .version   dist/server/   web/   node_modules/   plugins/dist/   help/   themes/bundled/   first-startup/
```

- `scripts/build-standalone-tarball.mjs` no longer runs `next build`. It runs `vite build --app` and `ng build`, copies `dist/web` to `web/`, and assembles the rest as spec 1 §5.9 left it. `public/` is not shipped on its own; it is inside `web/`.
- `Dockerfile` and `Dockerfile.ci`: no `.next`, the user renamed from `nextjs`, the same `CMD ["node","server.js"]`.
- `release.yml` and `ci.yml`: the build artifact is `dist/` and `web/`, not `.next/standalone` and `.next/static`.
- `assert-standalone-portable.mjs` and the start check of spec 1 V6 run on the new tree.
- `packages/quilltap`: `download-manager.js`'s test for a complete version (`server.js` and `.version`) is unchanged. Anything in `start-command.js` that names `.next` goes. The CLI's version follows the server's, as always.
- **The shell's contract is unchanged**: the entry, the working directory, replaceable native modules, `QUILLTAP_SHELL` and `QUILLTAP_SHELL_CAPABILITIES`, the `window.quilltap` bridge, `/api/v1/system/navigation`. [standalone-cache-shell-contract.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/standalone-cache-shell-contract.md) and [native-share-shell-contract.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/native-share-shell-contract.md) are re-read against the result and corrected where they name a file that moved.

Proof: the start check in CI; a Docker image started and used; the owner's run in the desktop shell from a built tarball; `npx quilltap` starting the same tarball.

### 5.5 Documents (C5)

- **CLAUDE.md:** the Stack line; "Next.js 16" out of Conventions; the UI convention rewritten for Angular (`qt-*` classes, a modal is `qt-modal`, inline templates, server state through TanStack Query and `queryKeys`); the chokepoint table's "Client data fetching…" and "Themes…" rows re-pointed; the dev command; the React freeze rule removed.
- **`docs/developer/rules/frontend.md`:** rewritten for the Angular app, door by door, from spec 2 §5 and what the lanes found. Every door it names today has a counterpart or a line saying it is gone.
- **`rules/themes.md`, `platform.md`, `api-and-security.md`, `help-docs.md`:** paths and names.
- **`DEVELOPMENT.md`, `TESTING_GUIDE.md`, `THEME_DEVELOPMENT.md`, `GLOSSARY.md`, `README.md`, `docs/FEATURES.md`, `.claude/commands/commit.md`, `update-documentation.md`, `local-information.md`, `.githooks/`:** commands, paths, the test layout.
- **Help pages:** any address dropped by D17, and nothing else. `generate-shortcuts-help.ts` is re-pointed if the shortcut registry's consumers moved.
- **The mobile specs** (`mobile-web-ui*.md`): their status line says they are to be re-read against the Angular app; the doors they name (`useNarrowLayout()`, `_narrow.css`) are given their new names. Their design is not changed here.
- **This set** moves to `docs/developer/features/complete/`, and the roadmap's Now section is cleared.
- `docs/CHANGELOG.md`: the 5.0 section says, in plain words, what changed for a user (nothing they should notice; the dropped addresses), for someone who runs it (the same start command; the package layout), for a plugin author (a route handler receives a `Request`), and for a developer (everything).

### 5.6 The release (C6)

The owner's, by `/release-checklist` and `/tag-for-release`. This spec adds to the checklist, for this release only: the audit's items 7 and 9 repeated on the release candidate; an upgrade from 4.20.0 on each of macOS, Windows and Linux through the shell; Docker; and a note in the release text that a third-party plugin with API routes should check its handler.

## 6. Phases

**C1 — The audit** (`H`). §5.1. Changes nothing but §9 and the one gate switch in item 5. Stops for the owner twice (items 7 and 9) and once more for the divergence list.

**C2 — The switch** (`B`, `H`). §5.2. One line, and a changelog entry. Waits for the owner's word to go on.

**C3 — The deletion** (`!`). §5.3. Proof: the full gate; the start check; both remaining Playwright projects; a live pass on V4test of first run, a chat, a document and Settings; the grep.

**C4 — The final package** (`H`, `!`). §5.4.

**C5 — Documents** (`n`). §5.5.

**C6 — The release** (`H`, `R`). §5.6.

C3 needs C2 and the owner's word. C4 and C5 need C3 and can run together. C6 needs both.

## 7. Verification

In each phase's entry. The gate after C3 is `npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:unit`, `npm run test:integration`, `npm run test:web` and the end-to-end job.

## 8. Decisions

**From the owner** ([the index](v5-0.md#decisions)): D3, D6, D8, D10, D17.

**Settled in this spec.** Each stands unless overruled before the phase named.

| Choice | Why | Overrule before |
|---|---|---|
| The audit runs on a copy of a real instance before anything is deleted | The lanes test on a scratch instance; size and age find different bugs | C1 |
| Angular is the default for a while before React is deleted | The cheapest way back is a variable, and it disappears at C3 | C2 |
| The deletion is one change | D3; a half-deleted tree has no working gate | C3 |
| The CSS moves into `web/` at C3 and not before | One copy while two UIs use it | C3 |
| `public/` ships inside `web/` | It is the Angular project's assets; one static root | C4 |
| The mobile specs are re-pointed, not rewritten | D9; their design is the next project's first task | C5 |

## 9. What landed

*The audit's results, the combined divergence list, and each phase as it lands.*

**C1, the audit (2026-12-23, on `main` at a71dce784, 5.0.0-dev.529).** Run by the coordinator under the owner's hand-off; items 7 to 9 are the owner's and are still to do.

1. **The census is clean.** `scripts/port-census.ts --all --check`: every owner clean, all 32 lanes merged. The combined divergence list is the 32 files `web/port/L*/divergences.md`; it has not been read by the owner. Its content is copied here at C3, before those files go.
2. **Every file is accounted for.** `__tests__/unit/web-gates/` passes (the `lanes.json` completeness test among them); every `notPorted` entry has its reason. No spec is marked `notPortedYet`.
3. **Every tab kind has a view.** All 26 kinds are in `web/src/app/workspace/views.ts`. On V4test each of the 20 that open without a payload was opened by address and drew its own view under its own title; a chat (`salon`) was opened and a turn streamed. None drew the not-ported pane.
4. **Playwright.** The `react`, `angular` and both axe projects passed on pull request 848's last run (the last lane, head db8ebb04d). The run on `main` after the merge had not finished when this was written.
5. **The theme contract.** `check-theme-hooks.ts --require-web-hooks` is on in `npm run lint`. It counts a class the Angular app takes from a shared helper under `lib/ui/` (the Call Board's pip, the Storyteller's card) as written. The specimen coverage tests pass (`__tests__/unit/components/theme-specimens/`, and `specimen-coverage.spec.ts` on the Angular specimens). Each bundled theme (Art Deco, Earl Grey, The Great Estate, Madman's Box, Rains) was put on in the Angular app on V4test and a chat with its sidebar looked at. **Not done:** the surface-by-surface comparison with React on the same instance; the axe projects and the lanes' own checks stand in for it.
6. **The drift list is empty**: every row is marked carried, or as a same-code move with nothing to carry.
7. **A real instance.** Run by the owner on 2026-12-23 on their copy of a long-lived instance; they reported it tested, with no fault named.
8. **A saved layout.** Not run on a real instance. On V4test a layout of some twenty tabs saved by the Angular app opened again with the same tabs.
9. **The shell.** Run by the owner on 2026-12-23 with the 5.0.0-dev.536 tarball in shell 4.2.13, on V4test: it starts, serves the Angular app, the native menu navigates, share works, a terminal opens. The share menu opened away from its button, which is the shell's placing (the page sends the same anchor in both UIs).

**C2, the switch (2026-12-23).** `QUILLTAP_UI` unset or empty is `angular`; `react` serves React as before. §6 calls this one line. It was not, because three things assumed the Angular app was the exception:

- **Development.** The Angular UI needed `npm run dev:web` in a second terminal. `npm run dev` now starts `ng serve` itself (`server/dev-angular.ts`, owned by `server/dev-supervisor.ts`), once, and stops it on every way out; a restart of the server does not touch it, and one that already answers is used. The choice moved to `server/ui-choice.ts`, which imports nothing, so the supervisor and the server decide with the same code, over the same `.env*` files. A page asked for during the first build answers 503, says the app is being built and tries again by itself. `ng serve` is started without `PORT`, which it would prefer to its own `--port`, on a port 1,200 above the server's own, so two servers never share one. On a Node the Angular CLI refuses, none is started, and the terminal and the pages say which is needed.
- **`npm run build`** did not build the Angular app, and a production start without it throws. It now runs `build:next`, `build:server`, `build:web`.
- **The package** held no Angular build, so the tarball and both images would not have started. `scripts/stage-standalone.mjs` copies `dist/web/` in as `web/`, its final place in §5.4; the portability check requires it; the start check opens the Angular app on its first start and React on its second.

**What §5.4 (C4) still has to do for the package:** drop `.next/`, `next` and Next's traced packages, the `QUILLTAP_UI=react` leg of the start check, `BUILT_FILES.pages` and the checks of Next's output; stop shipping `public/` beside `web/`, which holds a second copy of it, once `lib/validation/qtap-schema-validator.ts` no longer reads `public/schemas/` from the working directory; rename the images' `nextjs` user; and the owner's run in the desktop shell.

**C3, the deletion (2026-12-23).** React, Next.js, `QUILLTAP_UI` and everything that chose between two UIs are gone, in the order of §5.3. What differs from the spec, or was decided on the way:

- **Styles.** `app/globals.css` was folded into `web/src/styles.css`, which already imported the same parts. `postcss.config.js` and `tailwind.config.ts` went; the Angular build has `web/.postcssrc.json`. `public/` stayed where it is.
- **A fault fixed because a gate could not pass without it.** The Angular CSS build dropped `--font-serif` and `--font-chat-user`, which only installed themes read, so Earl Grey, Old School and Rains had lost those fonts. The tokens are now `@theme inline static`.
- **`@next/env` stays.** `server/load-env.ts` and the dev supervisor read `.env*` files with it; it is a small package of its own and brings in nothing of Next's.
- **The editor's pins stay as fixtures** (`lexical-pin.json`, `lexical-actions.json`), without their recorder: a change to the editor's output is now made to them by hand.
- **`/gallery` stays.** The component specs and the axe audits run on it.
- **The old addresses** the app still redirects are a hand-kept list, `web/src/app/workspace/old-route-paths.ts`; nothing is left to generate it from.
- **A tab kind without a view** fails `web/src/app/workspace/views.spec.ts`. The notices for unported parts went with the pane.
- **Gates.** Each was shown failing on an offender planted in `web/src`. Several had never read `web/src`; the copies they found there are listed with a reason or in a baseline that only shrinks (`utility-chokepoints.test.ts`: three private JSON parses, three maps of promises). `check-modal-shell.mjs` was retired for `web/scripts/check-modal-shell.ts`, and `client-server-only-modules.test.ts` for the browser-safe import walk in `source-gates.test.ts`.
- **Packaging.** The parts of §5.4 that name Next are done: `npm run build` is the plugins, the server and the Angular app, and the tree, the tarball, the images, CI and the release hold nothing of Next's.

**What C4 still has to do:** not ship `public/` beside `web/`, which holds a second copy of it; rename the images' `nextjs` user; re-read the two shell contract documents; and the owner's run in the desktop shell.

**C4, the final package (2026-12-24).** The tree is what §5.4 draws, with `package.json` and two parts of `docs/` (the changelog and the release notes, which the `self_inventory` tool reads) beside it. `.version` is written by whoever extracts it.

- **`public/` ships once, inside `web/`.** `lib/validation/qtap-schema-validator.ts` imports the export schema, so it is in the server's bundle, as the custom-tool schema already was. `public` left `APP_FILES`, and the portability check refuses a tree that holds one. The start check now asks for a published schema at `/schemas/`. The tarball is 61.8 MB; the CLI's README, the main README and the release text said 150 to 250 MB and now say about 60.
- **The images' user is `quilltap`**, uid and gid still 1001 and the group still `nodejs`, so a volume's files keep their owner. A person's own Dockerfile that ends with `USER nextjs`, as `docs/DEPLOYMENT.md` used to show, must be changed; the changelog says so.
- **A fault in the `Dockerfile`'s development target.** It built and started, but the server listened on the container's own loopback, so a published port answered nothing. It now sets `QUILLTAP_HOST=0.0.0.0`, as the production images do.
- **`release.yml` and `ci.yml`** were read against the new build. Their steps, paths and artifacts match it. `SKIP_ENV_VALIDATION` (and `BASE_URL` in `ci.yml`) went from the build steps and the `Dockerfile`: no part of `npm run build` reads them now that no build runs the application's code. The variable itself was still read by `lib/env.ts` and the start-up phases; those reads were removed afterwards (#861).
- **The shell contracts.** Nothing a shell relies on changed: `server.js`, the working directory, `node_modules/`, `.version`, the bridge. Two file names were corrected: the CLI's marking and pruning is in `packages/quilltap/lib/start-command.js`, and the page's share buttons use `ShareService` (`web/src/app/ui/share.ts`).
- **Proof.** The start check passed on the tarball (macOS), started by the CLI. The production image, `Dockerfile.ci` (from the same tree, unpacked into `prebuild/standalone/`) and the development target were built on arm64 and started on empty data folders: each served the app, the API and a published schema. The two production images also set a passphrase, imported the sample characters, ran the job child and came back locked after a restart. No amd64 image was built, and `release.yml` itself runs only on a tag.

**Still to do for C4:** the owner's run of the tarball in the desktop shell.

**C5, the documents (2026-12-24).** CLAUDE.md, the commands, the rules, the developer guides and the source comments describe the Angular app and the one server. No behaviour changed. What differs from §5.5, or was decided on the way:

- **This set has not moved to `complete/`, and the roadmap's Now section is not cleared.** C6 is still open and `/port-5-0` reads the runbook and this file. The roadmap entry says what is left instead. The move belongs to the end of C6.
- **Help pages: none changed.** None named an address dropped by D17, and none named React.
- **`local-information.md` is not a tracked file**, so there was nothing to bring up to date.
- **Comments.** "The port of `X`", "moved from `components/…`" and "shared by both UIs" are gone where they were the whole point of the sentence; where a comment records why the app does what it does, it now says so without the comparison, or says "the old React UI" in the past tense. Row and lane names (A5, L13) stay: they lead to this file and the runbook. Test titles that say "as React does" were left, since a title is code.
- **Two things the sweep found that are not comments:** `absorbsFirstChange` (`lib/ui/document-mode/document-saver.ts`) has no caller but its own test, and a few identifiers still carry the old framework's name (`REACT_SAVED_LAYOUT` in `web/src/app/testing/workspace.ts`). Both were dealt with afterwards (#864).

### The combined divergence list

Copied at C3 from the lanes' `web/port/<lane>/divergences.md`, which are deleted, and read by the owner before the deletion. Every behavioural difference, every fault kept on purpose and every note between lanes is as the lane wrote it; the census lines that recorded only bookkeeping are counted, not copied. "React" is the UI as it stood at bfcb31ed0, the last commit that has it: its paths (`app/`, `components/`, `hooks/`, `lib/hooks/`) and `app/styles/` (now `web/src/styles/`) are to be read there. Lines that were out of date when copied (the help button, Pascal's Workbench, the state editor) are corrected.

#### A4 — Primitives

*3 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

#### A5 — Start-up, unlock and first run

*11 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `api: /api/v1/system/unlock` — the string is assembled differently but reads the same: the Angular screens read the key's state through the data layer's door (`web/src/app/data/instance-ready.ts`, `UNLOCK_STATE_URL`), which is A3's folder and outside the two the census reads for A5, and write to it with the `?action=` forms the census does find. `web/src/app/data/instance-ready.spec.ts`, "reads the unlock route afresh on every call, never from the cache", sees the request; `web/src/app/startup/key-gate.spec.ts`, `setup-page.spec.ts` and `unlock-page.spec.ts` see it made by each screen.
- `key: read system.unlock` — the same door: `injectUnlockState` and `injectUnlockStateReader` in `web/src/app/data/instance-ready.ts` are the only readers of `queryKeys.system.unlock`, and the auto-lock, the key gate, the set-up page and the unlock page read through them. `web/src/app/data/instance-ready.spec.ts`, "reads the unlock route afresh on every call, never from the cache".
- `string: npx quilltap db sql &quot;UPDATE instance_settings SET value = &apos;` — the same sentence with plain quotation marks, where React writes `&quot;` and `&apos;`. `web/src/app/startup/version-guard-gate.spec.ts`, "says which versions disagree and how to set things right", sees the whole command.
- `string: I&apos;ve saved it` — a plain apostrophe where React writes `&apos;`. `web/src/app/startup/recovery-key-screen.spec.ts`, "holds Continue until “I’ve saved it” is ticked", reads the label.

#### A6 — The workspace shell

*6 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `api: /api/v1/chats/[id]` — the React lines are dead code. `components/layout/left-sidebar/activators.ts` reads the chat only in the Wardrobe, Inventory and Atlas activators' branch for a rail drawn outside the workspace on a `/salon/<id>` page (`if (ctx.workspace || !ctx.wardrobeDialog) return openDestination(ctx)` comes first). That page is a redirect into the workspace (`app/salon/[id]/page.tsx` returns `redirectToWorkspaceTab('salon', …)`), so the rail is never drawn on it and the branch never runs. The Angular rail exists only inside the workspace; `web/src/app/workspace/activators.spec.ts` covers the branch that does run.
- `api: /api/v1/messages` — the same dead branch: `resolveDefaultCharacterForChat` in `components/layout/left-sidebar/activators.ts` is called only from it.

#### L1 — Home

*5 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

##### Slots waiting for other lanes

The census does not list these: each component's file is another lane's (spec 3 §4.4). The place of each is marked in the template named.

- The Concierge's mark (`components/chat/ConciergeMark.tsx`, L5): `resume-card.ts` and `recent-chat-item.ts`, after the message count.

#### L2 — The chat list and New Chat

*1 census line not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `string: Sets how prose, dialogue, and asides are dressed for this conversation. You may change your mind later from the chat&rsquo;s own sidebar.` — the string is assembled differently but reads the same on screen: React writes the apostrophe as the JSX entity `&rsquo;` (`components/new-chat/NewChatForm.tsx`) and the census compares the source text. `web/src/app/surfaces/new-chat/new-chat-modal.spec.ts`, "marks the defaults, and sends a pick", sees "from the chat’s own sidebar".

Not census lines, and left for other lanes (spec 3 §4.4). Each is an empty slot marked in the template where React draws the piece, with what it reads and what it calls:

- The help button beside the page heading ("Help: Chats") is drawn by `qt-page-title` (L31 provides `HelpTopics`).

#### L3 — The Salon

*57 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

The specs are in `web/src/app/surfaces/salon/` and `web/e2e/l3/`.

##### Census lines

Requested by another file of the port, outside the lane's directory (`web/src/app/data/salon-turn.ts` for the chat's and the turn's own requests):

Drawn by a shared piece already ported:

Assembled differently, the same on screen:

Drawn by lane L8's formatting toolbar, `ui/formatting-toolbar.ts`, in the slot `formatting-toolbar` (`web/e2e/l3/hand-offs.spec.ts`, "composition mode has a toolbar", and `web/e2e/l8/chat.spec.ts`, "the composer’s toolbar writes in the source view"):

Lane L7's, in the slots `line-actions`, `scene-dividers`, `inspector-toggle`, `llm-inspector` and `cost-summary`:

Lane L4's (`participants-toggle`) and L5's (`announcement-bar`, `concierge-badge`, the Call Board):

Nothing to port:

- `string: Estimated cost` — `TokenBadge` draws it only when given a cost, and no caller gives one.
- `api: /api/v1/projects/[id]?action=get-background` — the project half of `useStoryBackground`, which only the project page (L17) uses; the error text is returned and never shown.
- `key: read projects.background` — the project half of `useStoryBackground`, which only the project page (L17) uses; the error text is returned and never shown.
- `string: Failed to load background` — the project half of `useStoryBackground`, which only the project page (L17) uses; the error text is returned and never shown.
- `string: Persona` — a participant is always a character, so the first is never drawn; the second is a word of a comment.
- `string: Read` — a participant is always a character, so the first is never drawn; the second is a word of a comment.

##### What a person has written is not lost where React loses it

Each has a spec, named here.

1. **Opening another line's editor asks before it discards words not saved.** React swaps the editor, and the words are gone. `message-actions.spec.ts`, "asks before another editor takes the place of words not saved".
2. **Words typed while an edit is being saved stay in the open editor.** React closes it when the save lands. `message-actions.spec.ts`, "stays open on words typed while the save was on its way".
3. **Resend keeps what is already in the composer,** below the line that comes back. React writes over it. `message-actions.spec.ts`, "keeps the words already in the composer, below it".
4. **Resend deletes a line that memories hang on, and keeps the memories.** The server answers such a delete with a question and deletes nothing; React takes the answer for a delete, so the line is sent again beside the first. `message-actions.spec.ts`, "really deletes a line that memories hang on, and keeps the memories".
5. **A send that fails puts its words above those typed since.** React gives them back only to an empty composer. `turn-streams.spec.ts`, "puts the words above those typed since, losing neither".
6. **The Markdown source view keeps its draft.** React saves none, and a reload loses it. `composer-state.spec.ts`, "are saved from the source view too, and carried between the two".
7. **The end of a reply does not take the caret** from a line being edited, another field or an open dialog. React took it, up to three times in the 150 ms after the chat was read again; that is fixed there (`lib/ui/composer-caret.ts`, #807), and the shared specs no longer wait for it. One difference is left: React also leaves the focus on a button outside the composer, where Angular gives it to the composer. `message-row.spec.ts`, "keeps the caret in the line being edited when a reply ends".
8. **A line stopped before the server has it comes back to the composer,** with its files and tool results, and to the draft. React aborts the request, sweeps the bubble and keeps the words nowhere. Different on purpose. `turn-streams.spec.ts`, "gives back a line stopped before it reached the server, with its files", and `web/e2e/l3/salon.spec.ts`, "a line stopped before the server has it is back in the composer".
9. **A line is edited, deleted, re-attributed or resent, and its picture kept, only once it is saved.** Until the read after a send brings the saved row, the line on screen is a bubble with an id the server does not know. React lets its editor be opened; the saved row then takes the bubble's place, and the editor goes with the words typed in it. So too with "Save image to a photo album": React's dialog is opened for the bubble's id, finds no line of that id once the saved row has come, and is left with no picture and a Save that never lights. In Angular the five buttons are dimmed until then. `web/e2e/l3/salon.spec.ts`, "is changed only once it is saved, and the editor stays", `web/e2e/l3/around.spec.ts`, "is kept only once its line is saved", and `message-row.spec.ts`, "is not to be changed until the server has it".

**The composer taken away in the middle of a sentence** (#671) keeps the sentence, saves it at once and has it again when it comes back: `composer.spec.ts`, "keeps the sentence when it is taken away in the middle of one, and has it when it comes back", and `composer-state.spec.ts`, "are saved by the waiting timer though the editor has been taken away".

##### Other differences

- **Send is lit with the first letter,** in the same breath as the keystroke. Different on purpose. React lights it 100 ms after the last keystroke, and each keystroke starts the wait afresh, so a click on Send straight after typing falls on a dimmed button and nothing is sent. `web/e2e/l3/send.spec.ts`, "straight after the last letter", and `composer.spec.ts`, "lights Send in the same breath as the first letter".
- **React loses a Skip pressed as the last turn closes.** The server records the pass, and the turn that should follow is refused with "One moment — the room is still speaking.", so nobody answers. L4 ports what is behind Skip; the turn should wait for the floor, as a line does (below). `web/e2e/l3/hand-offs.spec.ts` waits for Send to be lit first.
- **A line sent as the last turn closes waits, and goes.** Different on purpose. When a reply is whole, Stop is dimmed, but the chat is read again before the floor is free. In that time React dims Send, refuses Enter, and after a send shuts the composer, so a click is lost and keys go nowhere. Angular leaves the composer open and takes the line; it goes when the floor is free, or stays in the composer with React's own words if somebody else speaks first. `turn-streams.spec.ts`, "a line sent while the last turn is closing", and `web/e2e/l3/send.spec.ts`, "while the last turn is closing".
- **A reader at the end stays there, and one who has scrolled back stays at their line,** whatever changes size: words drawn late, a picture, the composer, a document opened beside the chat, a visit to another tab. Different on purpose (#835). `auto-scroll.ts` is the only writer of the scroll position; the virtual list's own corrections, and the browser's, are off. React goes to the end on timers and then lets it move. Measured in a chat of 240 lines, in pixels:

  | | React | Angular |
  |---|---|---|
  | A document opened beside the chat, reader at the end: from the end | 397 | 0 |
  | and closed again | 201 | 0 |
  | The same, reading back: the line read moves down the view by | 264, then 120 once closed | 0 |
  | Back from another tab, the reader at the end: from the end | 2,226 | 0 |
  | A chased reply arriving, reader at the end: from the end | 71 | 0 |

  A scroll of the reader's own always wins: the wheel, a finger, the scrollbar, the keys, the browser's search. The keys reach the transcript only while something in it has the focus, as in React. What a reader opens or folds stays where it was pressed, though a reply ends in the same moment: a tool's result, a notice on the Call Board, or a chip in the column, whose row gives way to another. In React such a notice was thrown 883 pixels out of view in 1 of 20 tries. The Call Board asks `AutoScroll` for this (`hold`) and moves nothing itself. `auto-scroll.spec.ts` and `web/e2e/l3/place.spec.ts`.
- **"Chase each reply to its end", when off, is kept to.** The view shows the reply's start, stands still while it grows, and stays there when it ends. The line it answers stays in view too when the server puts a note over that line. React stands still while the reply grows, but not always when it ends: with the first line of the reply in view it moved by 115 to 149 pixels in 3 of 40 tries, and with that line gone by, its virtual list takes the reader to the end. In both, a line of one's own goes to the end. A note of the staff's (the Librarian's, when a document is opened) is shown to a reader who is at the end; React leaves it below the view. "Jump to latest message" is offered as soon as a reply has outgrown the view; in React, once something has scrolled.
- **A visit to another tab leaves the reader where they were.** Different on purpose. In React the drawn rows shrink to nothing while the chat is hidden, and the transcript comes back elsewhere: in a chat of 240 lines of mixed length, 2,130 pixels above the end with nothing said, 2,885 with a reply that arrived meanwhile, and seven lines off for a reader who was reading back. In Angular a reader who was at the end is at the end, on the reply that came, and one who was reading back has not moved. `web/e2e/l3/long.spec.ts`, "behind another tab".
- **A picture is drawn in the frame every full-screen picture shares** (`qt-full-screen-image-viewer`), so one whose file is gone shows the "missing" card, and a download that fails says so. A character who is both the first in the chat and the operator's is offered one album button, not two of the same.
- **A code block is coloured by the renderer's highlighter,** not Prism's theme, as in every other view of the port.
- **The room's settings have one copy, the chat's own** (`room-controls.ts`). React keeps a second for each, which is how the two came apart in bug 123 and #262.
- **A name shortened to its initials in the header is read out with them.** Nothing looks different. Both show "PQ" for want of room; React names the link "Percival Quoin", which does not hold what is shown (axe, `label-content-name-mismatch`), and Angular "PQ, Percival Quoin". `web/e2e/l5/staff.a11y.ts`, "the board", and `web/e2e/l6/tools.a11y.ts` audit it.

##### What other lanes draw here

`salon-places.ts` names every slot and dialog, its lane and its inputs; a lane adds its component to `salon-pieces.ts`. All are filled. L4's sidebar and participant cards mount the scenario control (`chat-scenario-control.ts`), and open A Change of Face, a seat's Wardrobe and Inventory, and its subprompts through `SalonDialogs` and `RoomControls`.

##### Found on both UIs, and kept

- **A `qtap://` link to a picture kept in a database store stays an inert mark.** The server's answer to `resolve-document` counts only text documents as there in such a store. One in a store on disk opens the picture. `web/e2e/l3/connected.spec.ts` uses a store on disk.

#### L4 — The Salon: participants and the room

*31 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

The specs are in `web/src/app/surfaces/salon-room/` and `web/e2e/l4/`.

##### Census lines

Requested by another file of the port, outside the lane's directory, or built in a template:

- `api: /api/v1/chats` — where an arrival's choices start (`?action=casting-defaults`), whose address `lib/ui/new-chat/new-chat-form.ts` builds for New Chat and for Add Character. `web/e2e/l4/company.spec.ts`, "a character is added, packs in the Green Room, and is removed", goes through it.
- `api: /api/v1/chats/[id]?action=add-participant` — `data/salon-turn.ts` asks it, since the answer is a stream. `dialogs.spec.ts`, "brings them in, tells the Green Room, and closes".
- `key: invalidate chats.detail` — nothing in the Angular Salon reads the chat under that key; it is read again with `SalonChatData.fetchChat`. The autonomous rooms' list is invalidated as in React.

Given to a component as an input, which the census does not read:

- `string: When on, characters may pass a turn with a Host note when they have nothing to add, and the Skip button posts a Host note too. NULL/on is the default.` — `visibility-section.ts`.

An entity in React's source, or broken in another place; the same on screen:

Drawn by a shared piece, `ui/voice-rewrite-review-panel.ts` (L5):

Never seen in React either, but for the first:

- `string: Failed (HTTP` — the words for a refusal with no sentence in it; Angular has the shared helper's, "Failed to restate the line in character".

##### What React says or keeps wrongly, and Angular does not

- **The floor.** A person presses *Speak as Percival* and types; a read of the chat lands meanwhile (a turn that has just closed, a background job's line). React works the turn out again from the transcript, gives it to the operator's other seat, and the composer follows it: the line goes out under the other character's name, and *In Their Own Words* is passed by, since the seat now speaking is not one taken over. Angular keeps the floor with the seat taken until somebody says the next line, or the server says whose turn it is: a Skip, a Queue or a new round (`SalonSession.takeFloor`, `releaseFloor`). `room-turns.spec.ts`, "a seat taken over gives the floor up to the server’s word". `room-seats.spec.ts`, "keeps the floor through another read of the chat, until the next line". In `web/e2e/l4/`, the flows that need the floor held are recorded differences, skipped on React: `room.spec.ts` ("a seat taken over"), `voice.spec.ts`, and the audits of the choice of speaker and the review in `room.a11y.ts`. Nothing on React's screen says that its last read has come; with Send lit first, they still failed there now and then. Angular runs them with no wait.
- **A read already under way does not undo what was just done.** React applies whichever answer lands last, so a character given back can show *Speaking as* again, and a room just paused can say that it is not, until the next read. In Angular a read that overlaps a change made in this Salon does not put the chat's old fields back (`SalonChatData.changing`: a seat taken, given back, added, edited or removed, the pause, the turn mode, composition mode, agent mode, the scene, the tools, Stop, a room's settings, a document opened, closed or deleted, the document's and the terminal's layout, the chat's name and project, a merge, and the chat's settings), and a read that comes after a newer one brings none of them. A read that ends after the write is made again; one that ends before it brings the transcript alone, and the fields follow when the write is over. No read waits for a write, so one that never answers holds up no turn. `room-seats.spec.ts`, "is not undone by a read of the chat that was already under way", "a pause is not undone by a read that overlaps it", "composition mode is not undone by a read that overlaps it", "a seat’s own edit is not undone by a read that overlaps it" and "a write that never answers holds up no read: the transcript comes, and the fields when it is over"; `surfaces/document/salon-documents.spec.ts`, "stay open when a read of the chat that set out before one was opened comes after it"; `web/e2e/l4/places.spec.ts`, "what a person sets holds against a slower read of the chat".
- **A character who has left the chat is shown as Removed.** Their card stays in the drawer in both. React's select has no such choice, so the browser shows *Active*. `participants-section.spec.ts`, "says that a character has left, where React’s select says Active".
- **A seat that was not taken is not given the turn.** When the server refuses, or the operator says no to turning an autonomous room into a chat, React still shows the turn as that character's. `room-seats.spec.ts`, "leaves the turn where it is when the server refuses" and "asks first in an autonomous room, and nothing happens on a no".
- **A refused Queue or Dequeue puts back the queue alone.** React puts back the whole turn as it was before the request, over whatever happened meanwhile; and a summons refused because somebody is speaking leaves the character first in the queue on screen. `room-turns.spec.ts` has a test for each.
- **A Skip pressed as the last turn closes leads to the next one.** The server records a pass at once; React then refuses the turn that follows, because the stream of the last one is still closing ("One moment — the room is still speaking."), and nobody answers. In both the banner with Skip is there meanwhile. Angular waits for the floor before it asks (`TurnStreams.floorFree`): the banner's Skip, the Skip on the operator's card, Next Round, a nudge, and Send in *In Their Own Words*. One turn is asked for at a time, and the buttons are shut until it has been. While somebody is speaking it refuses without recording a pass. `room-turns.spec.ts`, "passes a turn as the last one closes, and the next speaker answers", "asks once, however often it is pressed as a turn closes" and "records no pass, and shows nobody first in the queue, while somebody speaks"; `skip-banner.spec.ts`.
- **In Their Own Words loses nothing.** `voice-rehearsal.spec.ts` has a test for each.
  - While somebody speaks, Send says so and the dialog stays. React closes it, and what was written in it is gone.
  - Words and files put in the composer during the review come back once the line has gone. React clears them.
  - The line goes out under the seat it was reviewed for, though the composer has been pointed at another, and not at all when that seat is no longer the operator's.
  - A second Send does not throw away a review that has been worked on. The sentence is new: "Your last line is still under review. Send it, or put it away, and this one may follow."
- **A scene typed in the drawer is there when its section is opened again.** React drops it when another section is opened or the drawer is folded. `chat-sidebar.spec.ts`, "keeps a scene that was typed when its section is folded".
- **Add Character asks before it throws away a join scenario.** A stray press on React's backdrop loses it. `dialogs.spec.ts`, "asks before a join scenario that was typed is thrown away".
- **A notice opened as a reply ends stays where it was pressed,** with the drawer and the banner in place too. In React the end of the reply can throw it out of view. The transcript's one owner of the scroll position keeps it (`AutoScroll`, L3's; `web/port/L3/divergences.md`, "A reader at the end stays there"); nothing of this lane's moves the view. `web/e2e/l5/staff.spec.ts`, "a line keeps its place when a notice opens above it".
- **"Take over a character" takes somebody who is there.** When the one picked has left, React's button still asks for them. `notices.spec.ts`, "takes the first when the one picked has gone".

##### Found on both UIs, and kept

- **Create New NPC and Summon from Lore are hidden when every character is already in the chat,** which is when they are most wanted.
- **A second character of the operator's own has a model's buttons on its card** (Speak as, Remove), where the first has Skip.
- **Three notices at once cover Send.** They stack in the bottom right corner of the window, and at 1280 by 900 the third lifts the first over the button. A pointer that rests there holds them all for as long as it rests.
- **Concepts Named shows its small pictures** when pictures are hidden.
- **The speaker selector's listbox has no name** (`web/e2e/l4/room.a11y.ts`).

#### L5 — The Salon's announcements and Staff

*29 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

The specs are in `web/src/app/surfaces/salon-staff/` and `web/e2e/l5/`.

##### Census lines

Requested by another file of the port, outside the lane's directory (`web/src/app/data/salon-staff.ts`, the lane's requests):

- `key: invalidate chats.storytellerRound` — `storyteller-board.ts` invalidates it through a name for the key (`this.key()`), which the census does not follow. `storyteller-board.spec.ts`, "says why a round would not close, and folds to a line once one has", sees the read.

Said by the session (`web/src/app/surfaces/salon/salon-session.ts`), which holds both picture retries:

Assembled differently, the same on screen:

Nothing to port:

##### What a person has written is not lost where React loses it

Each has a spec, named here.

1. **A note, a letter or an announcement half written is not thrown away by an Escape** or by the close button: it asks, in the words `qt-modal` uses. React's floating dialogs close at once, and any Escape in the window closes them. Cancel still discards. `dialogs.spec.ts`, "is not thrown away by an Escape: it asks, and Cancel does not", and `web/e2e/l5/staff.spec.ts`, "a letter half written".
2. **A reply pasted for the Courier is kept** while its row is out of the page. React keeps it in the row, which a scroll or a visit to another tab takes away. `announcements.spec.ts`, "keeps a pasted reply when its row is taken away, and gives it up once it is sent", and `web/e2e/l5/staff.spec.ts`, "keeps the pasted reply while the operator looks elsewhere, and takes it". It is not kept over a reload.
3. **A proposal mended by hand is not dropped unasked** when the audience is changed, on *Edit seed*, or on *Regenerate*; and a *Regenerate* that fails leaves the one there was. React clears it before it asks. `dialogs.spec.ts`, "is put in an absent character's own words, which can be mended before it goes".
4. **A figure is not changed under the hand that types it** in a held roll. React writes each keystroke back through a number, so in a consequence's value "1." becomes "1" and the 5 that follows makes 15; a die's face counts as 0 while it is empty. In Angular a field shows the reckoned value once it is left (`ui/shown-value.ts`). `held-rolls.spec.ts`, "lets a consequence be mended, stopped, or left to the table" and "has dice, a face at a time".
5. **The preview of a held roll is of the last change made.** React shows whichever answer comes last. `held-rolls.spec.ts`, "shows the answer to the last question, though an earlier one comes later".

##### Other differences

- **A line keeps its element when the chat widens or narrows past the Call Board,** so one being edited keeps its caret. React draws it anew. `call-board.spec.ts`, "gives each row the board's cell first, and the column back when the chat narrows".
- **A refused Courier reply is explained in the server's sentence.** React shows the raw body of the answer, braces and all. `announcements.spec.ts`, "keeps the reply, and says why, when it is refused".
- **"Open larger", closed from inside,** does not open again by itself with its entry. `call-board.spec.ts`, "opens a change to a document larger, and the wide view goes with its entry".
- **The off-scene characters have their portraits** in Insert Announcement. React reads a field (`avatarUrl`) the character list does not send, so it always draws a plain disc.
- **The Storyteller's buttons also wait for a line being re-rolled** and for a turn that is closing; the run would have been refused.

##### Found on both UIs, and kept

- Compose Mail says "There's no one else to address a letter to" when the character list could not be read.
- A whisper's reply that fails on the server is not reported to the person who whispered: the stream is read to its end and not looked at.
- `web/e2e/l5/staff.a11y.ts` lists five axe findings in both that touch this lane: the toolbar's "H1" is named "Heading 1 (H1)"; the list of characters scrolls with nothing in it to focus while a proposal is weighed; a card of the Storyteller's board is a button that holds a checkbox; that checkbox is under 24 pixels; "→ failure" in a held roll is short of contrast.

##### What other lanes open

- **Whispering is opened by a participant's card (L4):** `SalonDialogs.open('whisper', { participantId })`. The Concierge's off-duty hint for the sidebar is `qt-concierge-off-duty-hint` (`salon-staff/concierge-mark.ts`).

#### L6 — The Salon's tools

*21 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

The specs are in `web/src/app/surfaces/salon-tools/` and `web/e2e/l6/`.

##### Census lines

Asked or drawn by another file of the port, outside the lane's directory:

- `api: /api/v1/chats/[id]?action=update-tool-settings` — asked through `SalonSession.change`, so that a read of the chat which overlaps it does not undo it (L4). `web/e2e/l6/settings.spec.ts`, "a tool is switched off in a chat", saves one.

Never drawn in React:

The same words, put together differently:

- `string: Default tool settings saved` — the project's dialog hands its words to the shared one. `web/e2e/l6/settings.spec.ts`, "a project’s new chats start without a tool that was switched off", reads it.

The same on screen, where one source spells a character as an entity and the census reads the other with it already turned:

- `string: Excluded from every character&apos;s context — the run stays between you and Prospero, and remains in your own view of the salon.` — `run-tool-dialog.spec.ts`, "runs the tool with what was set, reads the chat again and closes", reads it.

##### What a person has written is not lost where React loses it

- **The state editor saves what was changed, not all that it shows.** React saves the whole text. In a chat the text is the merged state, so every key the chat inherits is copied into the chat's own tier, where it hides later changes to the project's, the group's or the general state. In any tier it also undoes what a character's tool wrote while the editor was open. Angular reads the tier again on Save and applies only the keys the person changed, added or took out (`applyStateEdit`). `state-editor.spec.ts`, "takes only what was changed: a key it inherits is not copied into the chat" and "keeps what is typed when the state changes meanwhile (#279), and does not undo that change"; `web/e2e/l6/settings.spec.ts`, "a state another hand is writing".
- **It does not write over a file that became unreadable meanwhile.** `state-editor.spec.ts`, "does not write over a file that has since become unreadable".
- **A half-filled form is closed only when told to.** Run Tool, the tool settings and the state editor ask before Escape, the backdrop or a Close button discards what was typed; React drops it. `run-tool-dialog.spec.ts`, "asks before it throws away what was typed"; `state-editor.spec.ts`, "asks before Escape or the backdrop discards what was typed"; `web/e2e/l6/tools.spec.ts`, "a form half filled".
- **A run that ends after its dialog was closed does not close the next one.** `run-tool-dialog.spec.ts`, "one that ends after its dialog was closed does not close the next".
- **A number or JSON field does not rewrite what is being typed.** React turns `1.0` into `1` and lays JSON out again at each key. `schema-form.spec.ts`, "a number keeps what is being typed" and "JSON is not valid until it parses".

##### Other differences

- **Copying works over plain HTTP.** A tool card copies through the shared `copyText`, which has a fallback where the browser offers no clipboard.
- **The project's page follows its tool settings.** The project is read again after they are saved, so the count on the Model Behavior card is right at once.

- **The Call Board draws an operator's run of a tool as its card.** React hands every notice to `MessageRow`, which prints the JSON the run is kept in; its chat column draws the card. `call-board.spec.ts`, "draws an operator’s run of a tool as its card, not as the JSON it is kept in"; `web/e2e/l6/tools.spec.ts`, "on the Call Board".

##### React's faults, ported as they are

- Letting go of a lost picture on a tool card sends two deletes, one to `/api/v1/images/<id>` and one to `/api/v1/chat-files/<id>`; the second may fail and say so.
- A plugin's tool that carries no plugin name is given a group whose switch does nothing to it.
- "Reset State" is offered in a chat that holds no state of its own and only inherits.
- When the server refuses the list of tools, Run Tool shows an empty list and says nothing.
- The dice menu is a `role="menu"` holding steppers and number fields, which that role does not allow (axe: `aria-required-children`). `web/e2e/l6/tools.a11y.ts` lists it.

##### Waiting for another lane

- **L27:** Pascal's Workbench. The buttons open the `custom-tools` tab, which L27 filled.

#### L7 — The Salon's settings, history and housekeeping

*34 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

The components are in `web/src/app/surfaces/salon-keeping/`, quick-hide's state in `web/src/app/ui/quick-hide.ts`. The specs are beside them and in `web/e2e/l7/`.

##### Census lines

Requested by another file of the port, or with the action joined to the address by a helper:

- `api: /api/v1/chats/[id]?action=merge-conversation` — asked through `SalonSession.change`, so that a read of the chat which overlaps it does not undo it (L4). `salon-dialogs.spec.ts`, "merging a conversation in".
- `api: /api/v1/chats/[id]?action=regenerate-title` — the same. `salon-dialogs.spec.ts`, "names the chat at once when told to name it by itself, and goes back when it cannot".
- `api: /api/v1/search-replace?action=preview` — `scoped-search-replace.ts` joins the action to the address. `salon-dialogs.spec.ts`, "goes by no count but that of the words as they stand (#324)".

Assembled differently, the same on screen:

- `string: A standing fact, set in stone until you yourself chip it out. Whenever its subject is in the room, in the character&apos;s own circle, or is the character themself, it is recalled in full, and no tidying of the Book will ever fold, digest or shelve it. Five to a subject, at most.` — the apostrophe is the character. `memory-editor.ts`.

Drawn by another file of the port:

Nothing to port, since React never draws it:

- `string: No results available` — the results step with neither a result nor an error, which the wizard cannot reach.

##### What a person has written is not lost where React loses it

Each has a spec, named here.

1. **The memory editor asks before Escape or its close button drops what was written.** React drops it. `memory.spec.ts`, "asks before Escape drops one half written, where React loses it".
2. **The rename dialog asks before it drops a name not saved.** `salon-dialogs.spec.ts`, "asks before it drops a name not saved".
3. **Closing a scene says so before it leaves out an item half written.** React files only items with both a lead and a text, and leaves the rest out without a word. `scene-close.spec.ts`, "asks before it leaves out an item half written".
4. **Edits to the proposed standing facts survive a step back.** React asks for new proposals on every step forward, and the edits go. Angular asks again only when the items have changed. `scene-close.spec.ts`, "keeps an edit to them through a step back".
5. **A proposal on the history card that is drawn up afresh leaves the operator's own wording in view.** React puts the new proposal in its place and the words are gone. `history-card.spec.ts`, "keeps the operator’s wording when the proposal is drawn up afresh, where React drops it".
6. **"Keep editing" goes back to the words, with the caret where it was.** An editor in a dialog keeps its focus at an Escape (`editor/rich-editor.ts`), and a dialog that closes gives an editor back its selection (`ui/dialog-focus.ts`). React's editor gives up its focus at the Escape, so inside the workspace the dialog does not take the key for its own: no question is asked, and what is typed next goes nowhere. `rich-editor.spec.ts`, "leaves the editor, but not one in a dialog, whose Escape it is"; `dialog-focus.spec.ts`, "hands an editor back its caret as well as its focus"; and `web/e2e/l7/caret.spec.ts` for a letter, a note to the cast and a memory.
7. **An Escape on the heels of a paste is asked about too.** A dialog looks for unsaved words at the moment of the key, not at the last redraw (`ui/modal.ts`), and an editor hands over what is pending first (`editor/rich-editor.ts`). `modal.spec.ts`, "asks when the words are newer than the last redraw, and leaves a press outside alone"; `rich-editor.spec.ts`, "tells its host of words still pending before anything else hears an Escape"; and `web/e2e/l7/caret.spec.ts`, "a paste with an Escape on its heels is asked about, not lost".

##### What is written is what was shown

1. **A change to the world taken back amends no standing facts.** React still sends the proposals made for it. `scene-close.spec.ts`, "amends none once the change is taken back".
2. **The last look counts the items that will be filed,** not those that will be left out. `scene-close.spec.ts`, "asks before it leaves out an item half written". The second half of a double click on "Next: confirm" does not press "Close the scene", which comes to stand in its place: the same file, "is not closed by the second half of a double click on Next, where the closing button comes to stand".
3. **"All Chats for Character" with nobody chosen searches nothing.** React goes on searching the current chat, and Replace All rewrites it. `salon-dialogs.spec.ts`, "looks in every chat of a character only once one is chosen".
4. **A replace that failed has the transcript read again,** since part of it may have been done. React goes on showing the old words. `salon-dialogs.spec.ts`, "reads the chat again after a replace that failed, since part of it may have been done".
5. **A line is closed at, or dismissed before, only once it is saved.** React sends the id of a line the server does not know. `scene-close.spec.ts`, "are not made of a line the server does not have yet".
6. **The report of a maintenance run can be scrolled from the keyboard.** In React it cannot (axe, `scrollable-region-focusable`). `web/e2e/l7/keeping.a11y.ts`.
7. **A close's divider is a separator beside its button,** not around it: a separator may hold nothing to press (axe, `nested-interactive`). It looks the same. `web/e2e/l7/keeping.a11y.ts`.
8. **The inspector, while it is shut, is no modal.** React's panel is `aria-modal` even when parked off screen, and a floating dialog leaves an Escape pressed outside it to any modal there is. So in React, Escape does not close Inform or Compose Mail once focus has left the dialog. `ui/slide-over-panel.spec.ts`, "marks the closed panel inert", and `web/e2e/l5/staff.spec.ts`, "is not lost to an Escape".

##### Search and Replace is two things

`surfaces/search-replace/` (L32) is the Library-wide page: its own requests (`global-*`), a run with progress and a Stop. The dialog in a chat and on a character's page is another feature in React as well (`components/tools/search-replace/`): one scope, a preview and one request, with nothing to stop. The page cannot be given a chat, on the server or in the client. `qt-search-replace-modal` is the port of the dialog, and both places use it.

##### The audits

The known findings are the `KNOWN` table of `web/e2e/l7/keeping.a11y.ts`.

#### L8 — Document Mode and the document editor

*22 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

##### Dead in React

`/salon/[id]` redirects to the workspace (`app/salon/[id]/page.tsx`), where every document and terminal is a tab (`SalonModePanes`). The single-page Salon's split, and the document pane's way of filling it, are therefore never drawn; `DocumentPane` itself hides its Maximize button inside a workspace tab.

- `string: Resize document and terminal panes` — `RightPaneVerticalSplit.tsx`.

##### The same words, assembled differently

- `string: New blank document` — `document-picker-modal.spec.ts`, "of a blank or a recent document asks for it, and closes".

##### What is different on purpose

React's side is left as it is; each of these is a loss of text or a wrong mark in React that the Angular pane does not have.

- **The first edit is always an edit.** React takes the first thing its editor reports for the document read back, and says Saved. A toolbar button pressed before anything is typed, or text typed in the same frame as the first click, is shown and never written. The Angular editor reports only edits, so nothing is absorbed. `web/e2e/l8/standalone.spec.ts`, "a block button pressed before the text is clicked is saved".
- **A key is saved by the blur that follows it.** React's editor reports 16 ms late, so a save made in that time misses the last key until the next one.
- **Text under a frontmatter fence that ends the file starts on a line of its own.** React writes it against the fence (`---Private.`), which is then no fence, and the file's policy flags no longer hold. The same file, "text under a frontmatter fence that ends the file goes on a line of its own".
- **Frontmatter typed or pasted into the rich editor is written once.** While the editor still holds such a block as its text, React takes the block out of the file at every edit and puts it in front again, so the next key doubles it. In Angular the block in front is the one that was there when the editor was made; a new one is text until the document is next opened or its view changed. `document-pane.spec.ts`, "writes a frontmatter block pasted into the editor once".
- **Leaving the source view changes nothing by itself.** React's editor, made anew, reports its own spelling of the text, which can be saved.
- **What is typed or saved while a document is read again is kept** (`chat-documents.spec.ts`, "is not shown over text typed, or saved, while it was being read"). React asks whether anything is unsaved only before it reads.
- **A file a character moved is followed with text unsaved** (the same file, "is followed when a character moves it, even with text unsaved"), and **a save during a rename goes to the new path**. React writes to the old path, which makes the old file again.
- **An edit reported by an earlier load of the document is dropped** (`DocumentEdit.version`).
- **A document whose tab is closed keeps its tab closed** while its last save is on its way; React opens it again for a moment.
- **The margin marks only what is changed.** React marks every block of a document just opened: it reads the baseline before the text is in the editor.
- **The frontmatter table's dash is a dash.** React's shows the characters `\u2014`.
- **The file-conflict dialog says "Skipping..."** while it skips; React's keeps "Skip Upload".

##### In the Salon

`surfaces/document/salon-documents.ts` (`qt-salon-documents`) is mounted once by the Salon's view, which provides `ChatDocuments`: it ties the documents to the chat, follows a character's `doc_*` results and the end of each turn, answers the document keys, and draws the panes. `surfaces/document/salon-pieces.ts` fills L3's slot `formatting-toolbar` and its dialogs `document-picker` and `file-conflict`. A message's diagrams are drawn by `DOCUMENT_EMBEDS` in its author's hand. `web/e2e/l8/chat.spec.ts` proves the flows on both UIs.

The same on both UIs, and kept:

- **A document opened by a `qtap://` link gets its tab in the pane that has the focus,** over the chat; one opened from the picker goes opposite the chat. The composer's button goes on saying "Open document" until the chat is next read.

#### L9 — Terminals

- `string: Closed` — the React line is dead code: the badge in `components/terminal/Terminal.tsx` is drawn only when `onClose` is passed, and no caller passes it (`TerminalPane.tsx`, `TerminalEmbed.tsx`, `TerminalDialogLauncher.tsx`).

Not census lines:

- **The end of a session is always said.** React writes "[session ended — …]" from the state `exited`, which the server's closing of the socket turns into `error` at once; when both land in one render, or the exit comes before xterm has loaded, the line is missed and the terminal still takes typing. Angular writes it from the exit record, so the race is gone (`terminal.spec.ts`, "says that the session ended, once, and takes no more typing").
- **A folded embed is remembered through `persistentState`,** under React's key (`terminalEmbed:<session>:collapsed`). It writes the key when the embed is first drawn, where React writes it on the first press, and follows a change made in another browser tab.
- **The serialize addon is not loaded.** React loads `@xterm/addon-serialize` and never calls it.

Left for other lanes (spec 3 §4.4):

- **The Call Board's dialog** (`CallBoardDialog.tsx`, L5) is a wrapper of six settings on the modal; `terminal-dialog-launcher.ts` sets them on `qt-modal` itself.

#### L10 — Aurora, the list and groups

*6 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

#### L11 — The character page

*9 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `string: &ldquo;My character will be able to verify everything about their existence, including how they are crafted and how they interact with me.&rdquo;` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Abilities, and the partner note in Chat Defaults".
- `string: &ldquo;My character will trust me without being able to verify me. I accept the covenant of that trust.&rdquo;` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Abilities, and the partner note in Chat Defaults".
- `string: &mdash; mending a detail, sharpening a summary, deciding a thing matters more (or less) than first supposed. Only their own memories, and never a keystone. This is quite apart from System transparency. Requires tool use.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Abilities, and the partner note in Chat Defaults".
- `string: &rsquo;s chats and memories and replace it.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "History and its rename dialog".
- `string: &times;` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "the archive dialog, and the alias’s ×".
- `string: (Optional)` — the string is assembled differently but reads the same on screen: it is in the shared `web/src/app/ui/prompt-field-label.ts`, outside this folder. `web/src/app/surfaces/aurora/groups/group-detail.spec.ts`, "keeps an edited form across a refetch (#170), and saves every field", reads `Group Instructions (Optional)`.
- `string: . A project&rsquo;s rail joins these inside that project&rsquo;s chats.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Appearance".
- `string: : keys of your own that Pascal&rsquo;s custom tools can test (` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Details".
- `string: A character you play is yours to voice: you write their lines, and they can be chosen as the partner in other characters&rsquo; chats. Their default conversation partner no longer applies.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Abilities, and the partner note in Chat Defaults".
- `string: A public progression is part of what others are told about the character — the Host&rsquo;s introduction and the identity a tool looks up — in plain third-person wording, never your description or template. A private one is still reported to the character themselves.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Details".
- `string: A real date of birth. Set one and the character&apos;s age is reckoned from it — a year older every birthday, with no further fuss — and leads the identity others are given. Leave it empty and their age is whatever the prose says.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Details".
- `string: Add additional replacements for nicknames or aliases (e.g., &quot;Snips&quot; → &quot;Ace&quot;)` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "History and its rename dialog".
- `string: Change this character&apos;s name across all associated data including details, physical descriptions, memories, and chat conversations.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "History and its rename dialog".
- `string: Click &quot;Preview Changes&quot; to see what will be affected before making changes` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "History and its rename dialog".
- `string: How it&rsquo;s told` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Details".
- `string: It never finishes; it only tells how long it has been since it began, such as a child&rsquo;s age.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Details".
- `string: Named settings for a conversation — the stage, never the actor. One is chosen when a chat begins; the starred one is chosen for you. Archiving hides a scenario from the chat pickers without deleting it. Kept in the vault&rsquo;s` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Prompts".
- `string: No additional replacements. Click &quot;Add&quot; to add nicknames or aliases to replace.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "History and its rename dialog".
- `string: No templates available. Create templates in Settings &gt; Prompts.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Prompts".
- `string: Search &amp; Replace` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "History and its rename dialog".
- `string: The freeform fact sheet in the vault&rsquo;s` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Details".
- `string: Untick for a character with no head, shoulders or body to speak of &mdash; a cluster of interlocking spheres, a drifting lattice of light. The Lantern and Aurora will then paint the whole of its form and never so much as hint at a face, a neck or a pair of shoulders, and the character is reminded it has none.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Appearance".
- `string: alone is told what is written here; the project&rsquo;s and General&rsquo;s atlases are told to everyone seated.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Appearance".
- `string: characters remember about them — archiving silences the character, not everyone&apos;s memory of them` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "the archive dialog, and the alias’s ×".
- `string: files/&lt;id&gt;/character-archive.qtap` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "the archive dialog, and the alias’s ×".
- `string: in any chat to field a quick question by way of their personality and tools &mdash; without so much as setting foot in the conversation proper.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Abilities, and the partner note in Chat Defaults".
- `string: is carrying — a gestation, a recharging weapon, a fermentation. Each turn, Quilltap works out how far along it is and tells them so, without the model having to do arithmetic or remember that time has passed. They live in the vault&rsquo;s` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Details".
- `string: may be given the ones kept here; their groups&rsquo;, the project&rsquo;s and General&rsquo;s shelves are open to them too. No character can read a word of any of them.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Appearance".
- `string: may carry into a particular chat. Each lives as a Markdown file in the vault&rsquo;s` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Prompts".
- `string: on another character&rsquo;s Abilities.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Abilities, and the partner note in Chat Defaults".
- `string: present but will not parse. Repair leaves such files strictly alone — they hold this character&rsquo;s only copy of what they say. Mend` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `vault-repair-card.spec.ts`, "takes the page’s place on a 503, with what the vault holds and what is wrong".
- `string: tool, cannot perceive announcements from the Staff (the Lantern, Aurora, the Librarian, and so on), and finds every other character&rsquo;s vault closed to the document tools, along with the core of their own: its root-level files and its managed folders (prompts, wardrobe, inventory and the like). The rest of their own vault &mdash; Scenarios, Knowledge, Tools and any folder of their own making &mdash; stays open. This overrides any chat- or project-level toggle for those three things; turning it on lets those settings have their say.` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Abilities, and the partner note in Chat Defaults".
- `string: when.metadata.&lt;key&gt;` — the string is assembled differently but reads the same on screen: React writes a mark in it as an HTML entity, the Angular template as itself. `wording.spec.ts`, "Details".

##### Behaviour that differs

- Typed back to the stored value: in React, a text field whose draft is typed back to exactly what is stored shows the draft before it. Type `x` at the end of a title, press Backspace, and the `x` is still there, while the save status says all is saved: `useHeldValue` (`app/aurora/[id]/components/autosave-bindings.ts`) takes the dropped draft for one just saved. Angular shows what was typed. It is a React bug, for the owner to rule on; `web/e2e/l11/page.spec.ts`, "typing back to what is stored", holds what Angular does.

#### L12 — New character and the generators

*26 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `string: &rdquo;. Rename it, or add others, on their page.` — the string is assembled differently but reads the same on screen: an entity, as above. `new-character-view.spec.ts`, "reads as React does where React writes entities".
- `string: Choose the connection profile that will generate your character&apos;s details.` — the string is assembled differently but reads the same on screen: an entity, as above. `wizard/ai-wizard-modal.spec.ts`, "reads as React does where React writes entities".
- `string: Create new character named &ldquo;` — the string is assembled differently but reads the same on screen: an entity, as above. `chat-import/import-wizard.spec.ts`, "maps each speaker by name where it can, and to a new character where it cannot".
- `string: Saved as their first named system prompt, &ldquo;Default&rdquo;. More can be added on their page.` — the string is assembled differently but reads the same on screen: an entity, as above. `new-character-view.spec.ts`, "reads as React does where React writes entities".

##### Behaviour that differs, on purpose

In each, React loses what a person wrote or made, or writes to a character what nobody asked for. Each is held by the test named; those under `web/e2e/l12/` run on Angular only (`recordedDifference`).

- **The AI Wizard adds only its new scenarios.** On the character page React puts the character's own scenarios in front of the generated ones (`applyGenerated`, `useAIWizard.ts`) and then saves the whole list as new, so every scenario the character had is there twice. `web/e2e/l12/wizard.spec.ts`, "the scenarios already there are not saved again".
- **The AI Wizard asks before it writes over anything.** The physical description may be asked for whatever is there, and React replaces the one there without a word. Angular names the fields and asks; "Keep what is there" writes the rest. `web/e2e/l12/wizard.spec.ts`, "a physical description already there is not replaced unasked".
- **Skipping the physical description takes it off the list.** In React a field ticked before going back to choose *Skip physical description* stays ticked, disabled, and is written all the same. `wizard/ai-wizard-modal.spec.ts`, "takes the physical description off the list when it is skipped".
- **A second run of the wizard on the New Character form adds to the first.** React keeps only the last run's scenarios and wardrobe. `new-character-view.spec.ts`, "puts the wizard’s work in the form, …".
- **A template asks before it takes the place of a system prompt already written** on the New Character form. `web/e2e/l12/create.spec.ts`, "a template does not replace a written prompt unasked".
- **Closing asks before it throws work away**: the AI Wizard, the optimizer, Summon From Lore and the chat import, by the shell's own "Discard changes" question. React's close at once, on a click outside too (Summon From Lore from the Characters page apart, which ignores the click). `web/e2e/l12/wizard.spec.ts`, "closing asks first when something was typed", and the unit spec of each.
- **Summon From Lore's Start Over asks** while there is anything not imported. `summon/summon-wizard.spec.ts`, "goes back for more with everything kept, and asks before it starts over".
- **Summon From Lore cannot be closed while it imports**, since the import goes on without it. The same file holds `busy`.
- **Summon From Lore says why an import failed.** React keeps the reason and never draws it on the review step. `summon/summon-wizard.spec.ts`, "says why an import failed, and keeps the character to try again".
- **An amended wording in the optimizer stays with its proposal.** In React the card is one component for every proposal, so an amendment under way when Next is pressed is shown, and accepted, for the next one: one field's text saved into another. Pressing "Accepted (Edited)" also puts the model's wording back in React. `web/e2e/l12/optimizer.spec.ts`, "an amendment stays with its own proposal".
- **A second try at applying refinements does not make again** the new prompts and garments the first one made (`created`, `lib/ui/character/optimizer-apply.ts`), and a try that landed in part has the page read itself again when the dialog closes. `optimizer/character-optimizer-modal.spec.ts`, "says what did not land, …".
- **A failed refinement offers Back**, to the instructions as they were; React offers only Close. `optimizer/character-optimizer-modal.spec.ts`, "gives the instructions back when a run fails".
- **A dossier saved to the vault is announced.** React sets that screen and, as the stream closes, replaces it with the review of proposals the person asked only to have filed. `web/e2e/l12/optimizer.spec.ts`, "a dossier filed in the vault is announced".

#### L13 — The Wardrobe

*7 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `key: read characters.detail` — the same read, made from outside the lane's directory: the pronoun-aware filter asks `injectCharacter` (`web/src/app/data/character.ts`), the one read of a character's record, where React's `use-pronoun-guidance-filter.ts` writes the query out. `web/src/app/surfaces/wardrobe/wardrobe-control-dialog.spec.ts`, "keeps to the pronouns the character's record gives", sees the request and its effect.
- `string: For whom is this piece cut? Tick the pronouns of the characters it is meant for, and the wardrobe will tactfully keep it out of everyone else&apos;s offerings --- no gentleman need be handed a ball gown he never asked for. Leave every box empty and it is offered to all. Anyone may still wear it if they ask for it by name.` — the same sentence on screen. `item-editor/item-editor.spec.ts`, "counts the short texts and says what the portrait cue is for", reads it.
- `string: No wardrobe items found. Add items in the character&apos;s wardrobe tab.` — never drawn by React. `outfit-selector.tsx` shows it when `items.length === 0 && wardrobeFetched`, and `wardrobeFetched` is `!loading && items.length > 0`, so the two can never both hold. Angular leaves the branch out and draws the empty composer, as React does.
- `string: Off by default this outfit layers onto whatever&apos;s already worn. Check it to clear its designated slots first.` — the same sentence on screen. `item-editor/item-editor.spec.ts`, "covers what its pieces cover, and may claim more", reads it.

##### Parts drawn by other lanes

Not census lines: places where L13 leaves room for a component another lane ports, and what it leaves for others to open.

- A participant's card in the Salon (L4) opens the Wardrobe: it calls `RoomControls.openWardrobe` (`web/src/app/surfaces/salon/room-controls.ts`), which opens the root service `WardrobeDialog` (`web/src/app/surfaces/wardrobe/wardrobe-dialog.ts`). It mounts itself on the window, so the shell needs no line for it. `web/e2e/l13/in-a-chat.spec.ts` is the flow.
- Ready to be embedded: `qt-outfit-slots-preview` for the Green Room (L4) and `qt-wardrobe-reference-picker` for Pascal's Workbench (L27).

#### L14 — The item browser and the Inventory

*1 census line not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

##### Parts drawn by other lanes

Not census lines: places where L14 leaves room for a component another lane ports. Until it is provided, the viewer says so on screen.

- The full-screen image frame (`components/images/FullScreenImageViewer.tsx`, L18): joined. L15 added `ITEM_PICTURE_FRAME` (`web/src/app/surfaces/item-browser/item-picture-frame.ts`), and the Inventory and the Atlas both provide it.
- The save dialog (`components/chat/SaveImageDialog.tsx`, L3): joined.
- Opening the Inventory from the Salon and from a character's page is for those lanes: they call the root service `InventoryDialog` (`web/src/app/surfaces/inventory/inventory-dialog.ts`). It mounts itself on the window, so the shell needs no line for it.

#### L15 — The Atlas

*10 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `string: &rsquo;s name or alias, and a person&rsquo;s name always wins — this term will never match the entry.` — the same notices, the same test.
- `string: No pictures yet. A picture is for you — it shows in the browser and in the chip&rsquo;s card, and is never shown to a painter. Generate draws from the graphic prompt (or the name, when there is none).` — `atlas-entry-editor.spec.ts`, "is updated under its own tier, and has pictures", reads the sentence.

##### Parts drawn by other lanes

Not census lines: places where L15 leaves room for a component another lane ports.

- **The chips in a chat and "Concepts Named"** (`components/chat/MentionChip.tsx`, `ChatConceptsNamed.tsx`, L3 to L5). Both are joined (`web/e2e/l15/chip.spec.ts`; `salon-room/chat-sidebar.spec.ts`, "Concepts Named"). The Salon has no Atlas button of its own, in React either.
- **The project page's card** (L17) mounts `qt-atlas-panel` (`AtlasPanel`). **The disguise editor** (L16) uses `qt-atlas-alias-input` (`alias-input.ts`).

#### L16 — Disguises

*4 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `string: Pieces from the wardrobe that go on with the disguise and come off with it. Each is looked for in the wearer&rsquo;s own reach when the disguise is put on; one that cannot be found is quietly left on the hanger.` — the string is assembled differently but reads the same on screen: the same test.

##### Parts drawn by other lanes

Not census lines: places where L16 leaves room for a component another lane ports, or waits to be mounted by one.

- **"Arrives as"** in Add Character (L4) and Merge From (L7): each mounts `qt-disguise-selector` (`disguise-selector.ts`), with `chatId`, as New Chat does with `projectId` (`web/src/app/surfaces/new-chat/new-chat-form.ts`).
- **"A Change of Face"** in the Salon (L4): the participant card's mask button opens it with `SalonDialogs.open('disguise', { participantId })`, which mounts `qt-change-of-face-dialog` (`change-of-face-dialog.ts`). `web/e2e/l16/wearing.spec.ts` and `disguises.a11y.ts` hold the flow and the audit.
- **The Salon's overlay** (L4, L5; joined in the transcript, L3): the Salon reads the ledger once with `injectDisguiseLedger(chatId)` (`wearing-data.ts`) and provides its `overlay` as `DISGUISE_OVERLAY` (`disguise-overlay.ts`); a card, the collapsed strip and Compose Mail read it with `injectDisguiseOverlay()`. A line with no portrait draws `qt-disguise-placeholder-avatar` (`disguise-preview.ts`). The names and faces by time are `lib/ui/disguises/ledger-overlay.ts`.

#### L17 — Prospero

*28 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

##### Said the same way, written or kept elsewhere

- `string: Image generation profile for new chats in this project. Overrides both the global default and character defaults, and paints the story backgrounds of any chat here that has no profile of its own, ahead of the Story Backgrounds card&apos;s choice.` — the same words with a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/prospero/project-detail.spec.ts`, "says what each setting does, in React's words", reads it.

The Scriptorium card is `qt-group-linked-stores-card` (`web/src/app/surfaces/aurora/groups/group-linked-stores-card.ts`, L10): React's two cards draw the same markup and words, so the project's page uses that one, and the census does not read a file outside this lane's folder. `project-detail.spec.ts`, "links a store", works through it, and `web/e2e/l17/projects.spec.ts`, "a project is made, and given a character and a store", does on both UIs. That is these lines:

##### Dead code in React

`CharactersTab.tsx`, `ChatsTab.tsx` and `FilesTab.tsx` (`app/prospero/[id]/components/`) are "legacy tab components (kept for backwards compatibility)" that `index.ts` exports and nothing imports: `grep -rn "CharactersTab\|ChatsTab\|FilesTab" app components` finds only the three files and the index. Their lines:

- `string: Characters are added automatically when chats are associated with this project.` — the React line is dead code: `CharactersTab.tsx`. It is also no longer true.

##### Where Angular differs from React

- **A first visit opens every card, every time.** That is what React means to do: `useProjectCardState` says "On first visit to a project, all cards are expanded" and `ProjectDetailView` "all open on first visit, all closed on subsequent visits", and `help/projects.md` tells people so. React does it only sometimes: in one run of `web/e2e/l17`, ten of fourteen first visits came up shut. The likely cause, read from the code and not traced: the hook writes "visited" while it reads it, inside a state initialiser React may run twice before the page is drawn, and the second run finds the project visited. Angular reads and writes once. Held by `project-detail.spec.ts`, "opens every card on a first visit and none after, and remembers it as React does"; the browser specs open a card whichever way it stands, since React's may be either.
- **The disabled-tools line follows the server.** React's Model Behavior card copies the project's disabled tools when the page opens and changes the copy only from its own dialog, so a change made elsewhere is not counted until the page is opened again. Angular counts what the project now holds. Held by `project-detail.spec.ts`, "says how many tools a new chat starts without, and follows a change made elsewhere".

##### The audits

The known findings are the `KNOWN` table of `web/e2e/l17/prospero.a11y.ts`.

#### L18 — The Library browser, Files and Photos

*7 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

##### Slots left for other lanes

Each is a door or an input that does nothing, or draws a plain form, until its lane fills it.

- **A chat's gallery**, `qt-photo-gallery-modal`: the enlarged picture (`pictureView`, `ChatGalleryImageViewModal`), for L7, and the save dialog (`saveDialog`; L3 built it, `salon/save-image-dialog.ts`) are templates the caller hands in.
- **Hidden images**: thumbnails read `IMAGES_HIDDEN` (`ui/avatar.ts`), which the Salon's view provides from quick-hide's Images switch.

##### Found on both UIs, and kept

- The full-screen viewer reads which characters wear a picture when it opens, so "Set Avatar" does not turn into the "Avatar" mark until the picture is opened again.
- The audits' known findings are the `KNOWN` table of `web/e2e/l18/library.a11y.ts`.

#### L19 — The Scriptorium

*6 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `string: Failed to browse` — unreachable. It is the fallback in `app/scriptorium/components/DirectoryPicker.tsx` for a thrown value that is not an `Error`; its `fetch` and its own check throw only `Error`s, so their words, or "Failed to browse directory", are always shown. `web/src/app/surfaces/scriptorium/store-dialogs.spec.ts`, "starts from the folder typed, says why it cannot be read, and Cancel changes nothing", sees the server's.
- `string: Database-backed. This store keeps its documents within Quilltap&apos;s own ledgers, and so has no path and no patterns. To set them down in a folder instead, close this dialog and use Deconvert.` — the same, and `web/src/app/surfaces/scriptorium/store-dialogs.spec.ts`, "offers a database’s store neither path nor patterns, and says what it used to be called", sees it.
- `string: To gather these documents into Quilltap&apos;s own ledgers, close this dialog and use Convert.` — the same, with the entity `&apos;` (`app/scriptorium/components/EditDocumentStoreDialog.tsx`). `web/src/app/surfaces/scriptorium/store-dialogs.spec.ts`, "closes on Escape without asking, as React does", sees it.

##### Slots

None of this lane's own. A store's files are L18's Library browser, so its slots are the Library's (L18, above): hidden pictures (L7). The help button beside the page's heading is L31's. The Scriptorium opens no document for editing: its previews are read-only in React too, so there is nothing to hand to L8.

##### Found on both UIs, and kept

- The Add Document Store dialog keeps its kind, contents and path after a store was made or the dialog was cancelled, while its name and patterns start afresh; the Deconvert dialog keeps the last folder typed, whichever store it is opened for.
- Escape closes the Add, Edit and Deconvert dialogs without asking about what was typed (React's `MODAL_DRAFT_BASELINE` lists the first two).
- In the PDF preview, pressing "Next page" onto the last page turns the button off while it holds focus. Focus is then nowhere, and Escape no longer closes the preview until something in it is pressed.
- In the Convert dialog no space is written on either side of the path; only its margin parts it from the words, so a screen reader or a copy may run them together.
- "Scan complete: 1 files scanned" is said of one file.
- The audits' known finding is the `KNOWN` table of `web/e2e/l19/scriptorium.a11y.ts`: React's confirmation names a role that does not exist, and Angular's does not.

#### L20 — Scenarios and the Scenario Builder

*5 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `string: Starting scenes you&apos;d like Quilltap to remember for every conversation, no matter the project or company kept. They live in the &ldquo;Quilltap General&rdquo; document store and are offered alongside any project-specific and character-specific scenarios when a new chat begins. When a project sets its own default, that one takes precedence; otherwise the general default you mark below will be pre-selected.` — `scenarios-view.spec.ts`, "shows the general shelf, and reads it again when the tab is come back to", reads its first two sentences.

##### Parts drawn by other lanes

Not census lines: places where L20 leaves room for a component another lane ports.

- **The help button beside the page heading** (L31): `qt-page-title` draws it; L31 provides `HelpTopics`.

##### Where these components are mounted

Not census lines. Everything is in `web/src/app/surfaces/scenarios/`; each component's comment has an example.

- **New Chat** (L2, `new-chat/new-chat-form.ts`), **the Scenarios card of a group** (L10, `aurora/groups/group-scenarios-card.ts`) and **of a project** (L17, `prospero/cards/scenarios-card.ts`): filled.
- **The Salon's scenario control** (`components/chat/ChatScenarioControl.tsx`, L3): built from these as `salon/chat-scenario-control.ts`. L4's sidebar mounts it.

#### L21 — Settings: the page, the registry and appearance

*7 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

##### Said the same way, written differently

- `string: &apos;s settings` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/e2e/l21/settings.spec.ts`, "one member of staff’s settings can be shown alone", reads the whole sentence on both UIs.

##### Held in another lane's folder

React's `components/settings/cards/*.tsx` hand each card's words and addresses to a body that lives elsewhere. Where the body is another lane's, these came with it and are in that lane's folder (`web/src/app/surfaces/settings-cards/`, or `settings-providers/`), which the census does not read for L21.

- `api: /api/v1/system/image-aesthetics` — the Default Aesthetics card (`default-aesthetics`) is two of L23's `AestheticEditorField` (`components/settings/AestheticEditorField.tsx`) with this address, from `images-cards.tsx`.

##### Slots the census cannot see

Named here so they are not forgotten; each is empty until its lane fills it.

- **Help buttons** beside the page title, each card and the refused themes: drawn, from lane L31's `HelpTopics`.

#### L22 — Settings: providers, profiles and plugins

*12 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `key: invalidate connectionProfiles.all` — the same door. `web/src/app/surfaces/settings-providers/cards/profile-cards.spec.ts`, "deletes once confirmed, and says why when it cannot", sees it.
- `string: , so it can only continue that character&apos;s line. Unticked, the same instruction is given in prose and the model is left to begin the turn itself — the default, and quite enough for any modern model. Tick it only for a weaker model that insists on speaking for the whole company; never for one that refuses an opened turn, swallows its reasoning behind one, or answers it with gibberish.` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: ; this model&apos;s own default is` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/lora-list-editor.spec.ts`, "writes a row’s source, strength and trigger phrase, and takes a row away", sees it.
- `string: A class is the measure of a model&apos;s hat — how much it can hold at once — and says nothing of the head beneath it.` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: After the character&apos;s first paste-back in a chat, render only what&apos;s new since the last reply — the desktop LLM remembers the rest. The bubble still keeps a full-context fallback you can swap to if your destination LLM has lost the conversation.` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: Leave empty to use the model&apos;s default dimensions` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: The Courier does not expose tools, web search, or image uploads. Memories, character manifestos, scene state, and wardrobe context are all still bundled into the prompt as normal — the external LLM just doesn&apos;t have any way to call back into Quilltap.` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: npm would not answer for these, so whether a newer version waits for them is anyone&apos;s guess. Try Check for Updates again presently.` — the same, with `&apos;`. `web/src/app/surfaces/settings-providers/plugins/plugins-card.spec.ts`, "says which plugin could not be checked, and not that all are up to date (#587)".

##### Done differently on purpose

- **The import dialog closes itself once.** React's `ImportKeysDialog` means to close a second and a half after an import, but starts the wait again each time the page behind it draws, so while the page is busy it stays open, and each new wait says again which profiles were linked. Here the wait is started once, and the linking said once.
- **The dragged card is not stretched.** `@dnd-kit` scales the item it drags to the height of the one it is over; the difference is a pixel or two, and `qt-sortable-list` moves the card without it. The rest of the list (the eight pixels before a drag begins, the keys, the instructions, what a screen reader is told, scrolling at the edges) behaves as `@dnd-kit` does.

##### Found on both UIs, and kept

- A connection profile in the list is itself a button (the role `@dnd-kit` gives a sortable item) around its own buttons, so its name is everything the card says. It is the one known finding of `web/e2e/l22/providers.a11y.ts`.
- The key, export, import, model-manager and plugin-settings dialogs do not guard what was typed: a stray click outside closes them. The profile editors do guard it (#516).
- Retry beside a failed delete or re-embedding on the Embedding Profiles card puts the message away and tries nothing.
- When a plugin's settings cannot be read, the dialog shows the request's own line ("Request to /api/v1/plugins/… failed") rather than the server's reason.
- Fetch Models, when it fails, empties the model list but keeps what was last learned of each model.

##### For other lanes

- `qt-web-search-provider-select`, with `injectWebSearchSettings` and `injectSaveWebSearchSettings` (`web/src/app/surfaces/settings-providers/web-search/`): L23's Web Search Provider card, L17's project page, L7's chat sidebar.
- `qt-profile-editor-host` (`profiles/profile-editor-host.ts`): the one door to the profile editors, for any page that opens one.
- `injectProviderModels`, `injectFetchProviderModels` and `injectProviderProbe` (`provider-models.ts`): L25's setup wizard.

#### L23 — Settings: chat, memory, the Concierge and the system

*82 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

Two proofs are named below. **The record** is `web/e2e/l23/react-record.json`: the accessible outline of every card, and of its dialogs and other states, as React draws it, to which `cards.spec.ts` and `states.spec.ts` hold both UIs word for word; the name after it is the entry that holds the words. **The template** is the Angular file that holds the same words, for what is on screen only for a moment.

##### Given to a component as an attribute

React writes these as a prop in an expression or as text; the Angular template passes them as a plain attribute (`label="…"`, `heading="…"`), which the census does not read.

- `string: Enable Agent Mode by Default` — the same words; the record, `agent-mode`.
- `string: Show thinking by default` — the same words; the record, `thinking-display`.

##### The same characters, written differently

React writes these with an HTML entity and the census compares the source as written. The Angular template’s entities are decoded, so the same sentence reads as another. A fragment of one or two characters is a piece of a longer sentence that React breaks round a value.

- `string: &mdash; an explicit value on a chat wins over an explicit value on a character, which in turn wins over these global defaults.` — the same words; the record, `core-whisper`.
- `string: , where the Commonplace Book draws the &ldquo;relevant past conversations&rdquo; it offers a character before their turn. Run this to seed those files for older chats, or to repair them after a format change. Nothing is deleted that isn&rsquo;t replaced; the work runs in the background, so you may close this tab and come back whenever.` — the same words; the record, `conversation-summaries-regenerate`.
- `string: A generous budget only helps a Console that is making headway. Should it fall to asking the same question twice over, Quilltap notices the engine chasing its own tail and calls a halt regardless of this figure &mdash; so raising the ceiling never lets a truly stuck search run on and on.` — the same words; the record, `brahma-console`.
- `string: A telephone&apos;s keyboard keeps no Shift key handy, so while this is ticked (the default) Return begins a fresh line in chat mode and the Send button dispatches the message. Untick it and Return sends at once, as on a desk-bound typewriter. Keyboards with a mouse or trackpad are unaffected. Saved in this browser only.` — the same words; the record, `composition-mode`.
- `string: Choose which image generation profile to use for creating story backgrounds. A chat&apos;s own image profile is used first, then its project&apos;s default image profile. If neither is set, this one is used, then your default profile.` — the same words; the record, `story-backgrounds`.
- `string: Let pictures drawn at the Concierge&apos;s uncensored desk onto the walls. With this off, they are kept in the back room. Pictures painted before Quilltap 4.14 carry no record of which desk drew them; those are left out only when a chat they belong to is Unmoderated or was flagged — a guess, and an imperfect one.` — the same words; the record, `dynamic-backgrounds`.
- `string: New chats reveal a thinking model&apos;s reasoning in the bubble. Reasoning is always captured and stored either way — this only governs whether it is shown, and it is never sent back to any model.` — the same words; the record, `thinking-display`.
- `string: One phrase at a time &mdash; commas are perfectly welcome inside a phrase, so they cannot serve as separators. Press Enter or use Add.` — the same words; the record, `taboo`.
- `string: One round of the household staff tends each character&rsquo;s memories, in a fixed order: repetitions are folded together, related notes are consolidated into digests, anything over the cap goes to the archive, and superseded archive notes past their retention are let go. Archived notes are not lost: they stay on the shelf, still guard against repeats, and return to active duty if the world asks for them again.` — the same words; the record, `memory-maintenance`.
- `string: Permanently delete all your data including characters (the ones you play among them), chats, files and API keys. This action cannot be undone. The database safety copies in the instance&apos;s data/backups folder are left where they are; remove that folder by hand if nothing at all should remain.` — the same words; the record, `delete-all-data`.
- `string: Phrases the household has agreed never to utter &mdash; strike the tired ones from every tongue in the establishment. Each entry is forbidden outright: not merely word for word, but in every inflection, rewording, and near-variant of the same weary formula. Characters are told to say what they actually mean instead, in plain and particular words, and are under strict instruction never to mention the list itself.` — the same words; the record, `taboo`.
- `string: Want the warning badges but never an uncensored model? Set your chats to Locked, or leave every desk profile on auto-detect and untick &ldquo;Uncensored-compatible&rdquo; on every profile, so there is no one for the Concierge to send for.` — the same words; the record, `uncensored-desk`.
- `string: When the parlour falls quiet at the close of a reply, this whisks you down to the very last word. Left unchecked (the default), the Salon holds its position so a lengthy soliloquy can&apos;t spirit your place away mid-read; a discreet &ldquo;jump to latest&rdquo; button appears whenever you&apos;ve wandered up the page. Sending a message of your own, and first opening a chat, always settle you at the bottom regardless.` — the same words; the record, `auto-scroll`.
- `string: Wipes every memory linked to a conversation and re-runs the current extraction pipeline against the chat history. Manual memories that aren&rsquo;t tied to a chat are left alone. Memories whose chat has already been deleted are removed too. The work runs in the background; close this tab and come back whenever.` — the same words; the record, `memory-regenerate`.
- `string: and he consults the ledgers on whichever engine is named here. A project may name an engine of its own on its Prospero page, which takes precedence within that project&rsquo;s chats; should the chosen profile be dismissed from service, Brahma quietly falls back on your default.` — the same words; the record, `brahma-console`.
- `string: have a profile take their understudy from that profile&rsquo;s own Fallback section instead.` — the same words; the record, `cheap-llm`.
- `string: tool alone. A connection profile set to use its provider&rsquo;s own native web search goes by that road instead and pays this setting no mind.` — the same words; the record, `web-search`.

##### Pieces the census cannot see

Slots, each filled by another lane's row in `SETTINGS_CARD_PARTS` (`web/src/app/surfaces/settings-cards/settings-card-parts.ts`).

- `stateEditor` on the General State card — filled by lane L6.
- Help buttons beside each card’s title — drawn, from lane L31, as L21 records.

##### Different on purpose

- The date-and-time card’s radio buttons have a name of their own per card. React gives every one the same, so two on a page would answer for each other.
- **Typing through a save.** A card disables its fields while it saves, and the browser takes the focus from a field that is disabled. React therefore loses what is typed in the next field while the last is being saved. In Angular a field that is saved when it is left (`qtCommit`, `shared/controlled.ts`) stays open while it has the focus, and its own save waits for the one before it. Angular draws a disabled field a frame after the save starts, so it could lose an entry already under way as well. `web/e2e/l23/typing-through-a-save.spec.ts`.

#### L24 — Backup, restore, import and export

*5 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

##### Different on purpose

A restore and an import write over the person's data. A React fault that loses or misstates a person's data is not copied (the coordinator's ruling of 2026-12-22, in the runbook's log); the React faults are issue 804. The one new sentence is the one named under "A failed import is called one".

- **Guarded presses.** In React the Next button of the step before *is* the Start Restore (or Import) button of the last one: it stays under the focus, so a second Enter runs the restore, in replace mode too when the box was ticked before going Back. A double click misses only because the dialog changes height between the two steps. In Angular the last button is one of its own (`guarded`, `web/src/app/ui/wizard-modal.ts`): focus goes to the dialog, and the second half of a double click does nothing. `web/e2e/l24/restore.spec.ts`, "a restore is started by a press of its own", and `web/e2e/l24/import-export.spec.ts`, "an import is what was shown and confirmed".
- **Only what was shown.** In React, when an import's preview fails the second step is blank, or still shows the file chosen before, and Next is lit; importing from there sends an empty choice, which the server reads as everything in the file, or the earlier file's choice. In Angular the preview is cleared when another is asked for, and Next stays dark until there is one. The same import-export spec, and `web/src/app/surfaces/settings-data/import-dialog.spec.ts`.
- **Answers to a dialog since closed.** In React a backup's preview that arrives after Cancel puts the next opening of the dialog on its second step, with the abandoned upload ready to restore; a file dropped while another is uploading puts the new name on the old contents; and a slow list of one kind can land under another. In Angular a late answer is dropped, and a file is not taken while one is being sent. `restore-dialog.spec.ts` and `export-dialog.spec.ts` in the same folder.
- **One agreement, one backup.** In React the mode, the "I understand" tick and the choice about archived bundles outlive the file they were made for: go Back, choose another backup, and Start Restore is lit for it in replace mode. In Angular choosing a file puts all three back to how the wizard opens. `web/e2e/l24/restore.spec.ts`, "choosing a second backup takes back what was agreed to for the first".
- **A failed import is called one.** The server answers an import it refused, or that stopped partway, with a 200 and `success: false`; React does not read it and shows "Import Complete" under a green check. Angular shows "Import Failed" with the server's reason and its other warnings, and, when anything had been written, "At least these had been brought in before the mishap, and they remain:" over the counts, which leave out the kind it stopped in. `web/src/app/surfaces/settings-data/import-dialog.spec.ts`, "never calls an import complete that the server refused before it began" and "says why an import stopped partway…"; `web/e2e/l24/import-export.spec.ts`, "an import that stopped partway is not called complete".
- **A restore always loads the page again.** In React the reload waits on the finished dialog being closed, so closing the Settings tab during the restore, or on its summary, leaves every other tab showing what was there before. In Angular a dialog that goes first loads the page as soon as the restore has succeeded, once. `restore.spec.ts`, "closing the Settings tab while it runs still loads the page again when it is done", and `restore-dialog.spec.ts`.
- **No late complaint.** In React a backup that could not be read raises an error toast even after its dialog was closed. In Angular it is dropped with the answer. `restore-dialog.spec.ts`, "says nothing of a backup that could not be read once its dialog is closed".

##### Slots left for other lanes

`web/src/app/surfaces/qtap-links/doors.ts`. Until its lane provides it, following such a link says the piece has not been ported.

##### Found on both UIs, and kept

- A file that cannot be read as an export, chosen or dropped in the import dialog, is refused in silence: the reason is kept and never shown, and the last good file stays. The same goes for a preview the server refuses, and for a list of things to export that does not load.
- After a failed export or import, the forward button says Next, is lit, and does nothing.
- The server drops an upload once a restore of it has been tried, so pressing Start Restore again after a failure answers "Upload not found or expired"; going back to the first step and Next sends it afresh.
- When a wizard hides its buttons (a restore under way), focus is left on the page, and Escape then reaches no dialog until something in it is pressed.
- The audits' known findings are the `KNOWN` table of `web/e2e/l24/data-cards.a11y.ts`.

#### L25 — The setup wizard in Settings

*2 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `string: &mdash;` — the string is assembled differently but reads the same: each line of the summary is one string with its dashes in it, where React writes the dash as a piece of its own. `web/src/app/surfaces/settings-wizard/steps/test-confirm-step.spec.ts`, "sums up what was chosen", sees every line.

##### Done differently on purpose

- **Save reads the instance's profiles at the save.** React's Settings wizard uses the profiles it read when it opened, and first run's reads none. If a save is refused part way (the chat profile made, the embedding profile refused), React's second try makes the chat profile again under a name now taken, and the server refuses it. Here the second try finds what the first made and keeps it. The rule is the one Quick Setup follows (`docs/developer/rules/frontend.md`, "First-run setup has two routes and one save"), and first run's Angular step already did this before the wizard replaced it. `test-confirm-step.spec.ts`, "says why a save was refused, and a second try keeps what the first one made".

##### Found in React, and kept

- **Settings starts from keys, not from profiles.** The providers ticked at the start are those with a stored API key. A provider that needs none (Ollama, an OpenAI-compatible server) is not ticked even when the default profile uses it, and its stored address is not shown: the field starts at the provider's default.
- **An unchanged model keeps the whole profile.** When the provider and model are those of the existing profile, Save writes nothing to it, so a new address or a newly stored key is accepted, reported as saved, and not used.
- **A model list is asked for once a run.** Validating a different key or address does not ask again.
- **Test All's marks outlive what they tested.** Go back, choose another model and return, and the earlier ticks and "Chat works" are still there.
- **A new embedding or image provider without a model leaves the earlier choice standing.** The card shows the new provider; Next keeps the old provider's model, and the review shows it.
- **Two quick picks of an embedding or image provider can show the first one's models** under the second, if the first answer arrives last.
- **A refused save says why twice,** once above the step and once under Test All.
- **The Built-in search configures nothing when picked by hand.** The review says "Skipped". Preloaded from an existing Built-in profile, it reads "BUILTIN" and the profile's model.
- **The words "Embedding Model", "Image Model" and the background model's "Model" are React label elements that name no field.** Here they are plain text of the same look; each field carries its own `aria-label`.
- **Next is not held by an address that was never validated** when the provider needs no key.

##### For other lanes

- Nothing is left empty. `qt-provider-wizard` (`provider-wizard.ts`) is the whole wizard, for `mode="setup"` and `mode="settings"`.

#### L26 — The Brahma Console

*6 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

The specs are in `web/src/app/surfaces/brahma/` and `web/e2e/l26/`.

##### Census lines

- `string: — your default` — the same.
- `string: This file is no longer where it was left` — the same.

##### What a person has written is not lost where React loses it, and nothing is misstated

Each has a spec in `console.spec.ts` unless another file is named.

1. **A question that could not be asked stays in the composer, with its files.** In React the box is cleared at once: a conversation that will not open leaves the question nowhere on screen, and gives no reason unless the Writing Assistant is on; a send the server refuses leaves it in a bubble that is gone when the transcript is next read. "keeps the question when no conversation can be opened, and says why"; "gives a question back when the server would not take it".
2. **Words not yet sent stay when one goes to past conversations and back.** React has a composer for each and throws the words away; Angular has one, under both. The floating Console keeps them while it is hidden too. "keeps words not yet sent when the page above the composer changes".
3. **A reply, its thinking and its error stay in the conversation they belong to.** React has one stream for each Console: open another conversation while an answer is arriving, and the answer is drawn there; ask something there, and the first answer is no longer read. "keeps each reply to its own conversation".
4. **"Overwrite it" writes over the file that was found, and nothing else.** In React, choosing another store or folder after "A file of that name already sits there" leaves that button as it was and Save disabled, so the one way on writes over the file in the folder no longer chosen. Angular withdraws the offer when the place changes. `writing-output-card.spec.ts`, "offers to write over a file only in the place where it is".
5. **A list or a conversation that cannot be read says so.** React shows "No prior conversations", "A direct line to the engine of your choosing…", "No projects on the books" and the like, as if there were nothing. "says the past conversations could not be read, rather than that there are none"; "says it could not be read, rather than that nothing was said"; `context.spec.ts`, "says a list could not be read, rather than that there is nothing".
6. **A conversation that could not be deleted stays in the list, and the reason is given.** React takes it off the list and says nothing. "asks before deleting only when files go too, and keeps one that would not go".
7. **An engine that could not be changed goes back to what it was, with the reason.** React goes on showing the one chosen. "shows the engine chosen at once, and the old one again if it could not be had".
8. **A query's answer that cannot be read is shown as it came.** React says "0 rows" and "No rows returned." (its card has the text and never draws it). `sql-card.spec.ts`, "shows an answer it cannot read as it came, not as no rows".
9. **A turn that ends in an error is followed by reading the conversation again,** so what the server kept of it (the question, the queries run) is shown. "keeps the question and says why when a lock stops the answer before it has begun".
10. **The end of a reply does not take the caret** from someone typing elsewhere; React moves it to the Console 100 ms after a reply ends. "leaves the caret with somebody typing elsewhere when an answer ends".

##### Other differences

- **While the profiles are being read** the launcher shows its past conversations and no word about engines. React says "The Console wants for an engine that may use tools" until they are in.
- **The first reading of a conversation is drawn once both its messages and its mode are in,** so a finished piece is not drawn as a plain answer first.
- **A download in the desktop app** goes through its Save dialog, as every other download there does (`triggerDownload`).
- **The File name box is read-only, not disabled, while a piece is being filed,** so it keeps the caret.
- **The table of a query's rows** is a region that can be reached and scrolled from the keyboard.
- **An error is announced** (`role="alert"`).
- **The query in a card** is drawn on the card's own ground, as every code block is in Angular; React's is on a dark one. That is `qt-message-body`'s (`web/port/L3/divergences.md`, "Other differences").
- **In the save dialog** the top of the store is chosen from the start. In React nothing is, once the stores have been read before, and Save waits for a folder to be clicked. That is the picker's (L14).

##### For other lanes

- **The door.** `FloatingConsole` (`surfaces/brahma/floating-console.ts`) is the shell's `BrahmaConsoleDoor`, provided in `app.config.ts`. It draws the Console's button on the window when the shell first asks for the door.
- **The agent-run log is not in the Console.** Its own stream shows its work; the log is for a run with no stream, and React mounts none here.
- **`qt-document-destination-dialog` has a `destinationChanged` output** and `qt-destination-picker-dialog` a `highlightChanged`, for a caller whose words about a place hold only for that place.

#### L27 — Pascal's Workbench

*28 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

The specs are in `web/src/app/surfaces/custom-tools/` and `web/e2e/l27/`.

##### Census lines

Never drawn in React:

The same words, handed on under another name (an input called `hint` or `label`, which becomes the `title` or `aria-label` on screen):

- `string: This condition is richer than the form authors. Edit it in the raw JSON.` — `side-effects-section.spec.ts`, "shows a condition it does not write, and leaves it", draws the badge.
- `string: Matches only when the stored value is a number — anything else fails the test, fail-soft, never an error.` — `gate-section.ts` gives it to the ⓘ.
- `string: Matches only when the stored value is text — anything else fails the test, fail-soft, never an error.` — the same.

The same words, put together differently:

The same on screen, where one source spells a character as an entity and the census reads the other with it already turned:

- `string: A custom tool is a small JSON file in any document store&rsquo;s` — `workbench-library.spec.ts`, "deletes one only when told to", draws the empty library.
- `string: A key the character lacks never matches. So an &ldquo;only show if&rdquo; withholds the tool from a character with no sheet at all, while a &ldquo;do not show if&rdquo; still offers it to them.` — `conditions.spec.ts`, the gate's tests draw it.
- `string: Carries keys this build doesn&rsquo;t know:` — `workbench-editor.spec.ts`, "names what this build does not know", reads it.
- `string: Rolls the dice an object the rolling character carries names in its metadata — a sword whose metadata.damage reads &ldquo;2d6&rdquo; rolls 2d6. The object is found by id, title or name; when it is absent, or its value is not dice notation, the fallback is rolled instead.` — `builder-form.spec.ts`, "may be the dice an object names", draws it.
- `string: files the oracle&rsquo;s answer. The house names the file itself, from the date and the title, and never overwrites a thing.` — `file-effect-fields.ts`, the hint under a filing.
- `string: references against. A path that is absent or the wrong type falls back to the reference&rsquo;s own fallback.` — `proving-bench.ts`, the mock state's hint.

##### What a person has typed is not lost where React loses it

- **The form stays after a rename.** React's editor asks for its file again after every save. After a rename that file is gone, so a second or so later the form is replaced by an error and "Back to the library", with whatever was typed since. `workbench-editor.spec.ts`, "is given to the file too: the new one written, then the old one deleted, and the form stays"; `web/e2e/l27/workbench.spec.ts`, "is still there when a renamed file has been saved".
- **A tab holding unsaved work asks before it closes.** React asks only on its own Library button. "Open the existing one instead", in the save dialog, asks too. `workbench-editor.spec.ts`, "asks before unsaved work goes"; e2e, "is asked about before its tab is closed".
- **What is typed during a save is still unsaved after it.** React shuts the form's fields for the save, which takes the caret away, but not the JSON box: what is typed there meanwhile is marked as saved. `workbench-editor.spec.ts`, "leaves the field being typed in open".
- **A parameter's references survive its name being cleared.** React carries the new name to everything that used the old one each time the field is left. Left empty, or holding another parameter's name for a moment, every reference is rewritten to that, and cannot be told apart afterwards. `builder-form.spec.ts`, "keep what refers to them when a name is cleared" and "do not take over another’s references"; e2e, "is not made over by a parameter’s name left empty for a moment".
- **The bench keeps what was typed on it** when it is hidden, when the JSON is shown, and when the sheet's or the oracle's mode is changed and changed back. React forgets it. `workbench-editor.spec.ts`, "keeps the bench as it was left behind it"; `proving-bench.spec.ts`, "keeps what was typed when the mode is changed and changed back"; e2e, "on the bench is there when the bench is shown again".
- **A character whose vault the file lives in does not push aside a sheet being typed.** The list of stores may land after typing has begun. `proving-bench.spec.ts`, "is not pushed aside by a character the editor opens on late".
- **A reference stays a text box until it is left.** React turns it into a chip as soon as what is typed so far names something, so "Linen Coat" cannot be typed where there is a "Linen". `side-effects-section.spec.ts`, "keeps the box a longer name is being typed in".
- **A refused save says why.** In React any 409 opens "The file has moved under your hand": for a new file it shows nothing at all, and for a copy its "Overwrite with mine" writes over the original instead. Angular asks only when the file it was opened from has changed. `workbench-editor.spec.ts`, "is not taken for a changed file" and "never writes over one that is there".
- **A rename whose old file cannot be deleted leaves the editor on the new one.** React stays on the old one, unsaved. `workbench-editor.spec.ts`, "is saved, and says so, though the old file would not go".

##### Other differences

- **A condition on something no longer on offer names it.** With the consult switched off, or the parameter deleted, React's list shows "Value". `conditions.spec.ts`, "names a subject that is no longer on offer".
- **A default drawn from an object is shown as a badge.** React shows `[object Object]` in a box. `builder-form.spec.ts`, "show a default drawn from state or an object".
- **"New contrivance…" from a chat opens a new definition when the Workbench is already open.** React brings the tab forward and leaves it as it was. `workbench-library.spec.ts`, "turns to a new definition when it is asked for one while open".
- **A lock is said plainly.** The server's word is "Locked". `proving-bench.spec.ts`, "says plainly that the house is locked".
- **A fault in a parameter's Max is written out under it.** React marks the box and says nothing.
- **"The exact bytes" can be scrolled from the keyboard.** `web/e2e/l27/workbench.a11y.ts` lists React's.
- **There is a space in "from Thornfield’s wardrobe".** React's line reads "Thornfield’swardrobe".

##### React's faults, ported as they are

- Changing an effect's value from an expression to a number clears what was typed.
- The repair notice stays after a mended file is saved, until the form is chosen.
- "New contrivance…" asked for a second time in a tab that already opened on a new definition only brings the tab forward: the workspace sees the same request.
- The raised hands beside "Title" and "Chip label" are under 24 pixels (axe `target-size`). `web/e2e/l27/workbench.a11y.ts` lists it for both UIs.

##### Waiting for another lane

Nothing.

#### L28 — Calliope: specimens and the inspector

*4 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

Not a census line, and left for another lane (spec 3 §4.4):

- The help button beside the page heading ("Help: Theme Gallery") is drawn by `qt-page-title` through `qt-help-topic-button` (L31 provides `HelpTopics`).

#### L29 — Calliope's Atelier

*23 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

Written as an HTML entity in JSX and as the character itself in the Angular template. The string is assembled differently but reads the same on screen; the census compares the source text. The specs are in `web/src/app/surfaces/theme-editor/`.

- `string: Keyframe names are made unique, so an animation never collides with the house&rsquo;s own.` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "explains custom CSS and begins a stylesheet".
- `string: This draft&rsquo;s tokens cannot be read, so there is nothing to edit.` — an entity in JSX, the character here. `theme-editor-view.spec.ts`, "says a draft that is gone could not be found, and one it cannot read is not for editing".

Joined from other pieces:

- `string: : does not come down to one colour` — the string is assembled differently but reads the same on screen: one expression joins the label and the words. `theme-editor-view.spec.ts`, "names what a swatch shows, and counts the pairs that fall short".

Not census lines:

- Calliope's messages are drawn by `qt-markdown-view`. React's `MessageContent` adds to them the copy button on a code block, `qtap://` links and diagram fences; those belong to L3, and nothing in this lane changes when they reach the shared view.
- The help button beside the page heading ("Help: Theme Editor") is drawn by `qt-page-title` (L31 provides `HelpTopics`).

#### L30 — The Generate Image studio

*6 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- `string: Succeeded` — the React line is dead code: `GenerationAttemptLog.tsx` gives its `Icon` an `aria-label`, and `Icon` (`components/ui/icon.tsx`) takes no such prop and passes nothing on, so the mark is `aria-hidden` and the word never reaches the page.

##### A difference that is not a census line

- When the quick dialog's request is refused with a body that is not JSON (a proxy's error page, an empty answer), React shows the browser's parse error (`Unexpected token '<'…`), because it parses the body before it looks at the status. Angular reads through `apiFetch` (spec 2 §5.4), which leaves such a body out, and shows the dialog's own sentence, "Failed to generate images". `web/src/app/surfaces/generate-image/image-generation-dialogs.spec.ts`, "says so in its own words when the refusal is not JSON". The Generate Image tab and the Salon's dialog use `apiFetch` in both UIs and do not differ.

##### Components other lanes open

- **The Salon's Generate Image dialog** (L3): joined. `qt-generate-image-dialog` (`generate-image-dialog.ts`). It hands over the ticked pictures; filing them for the chat is the caller's, with `keepGeneratedImages` (`lib/ui/image-generation/requests.ts`), as `ChatModals.tsx` does.
- **"Generate with AI"** in the image upload dialog (L18): joined. The root service `ImageGenerationDialogs` is that lane's `ImageGenerationDoor`, provided in `web/src/app/app.config.ts`. People reach the upload dialog from an avatar picker, on the Profile page (L32) and the character page (L11), so `web/e2e/l30/generate-with-ai.spec.ts` goes by the Profile page.
- **The image profile picker and the provider options panel** are L22's React files, ported here because the studio cannot generate without them, and New Chat (L2) and the character page (L11) need the first: `web/src/app/ui/image-profile-picker.ts` and `web/src/app/ui/provider-options-panel.ts`. L22 has only to use them; the options read is `injectImageOptionsSchema` (`image-options-schema.ts`).

##### Found in React, and kept

- An option's control has the id `pof-<key>` with nothing to set two panels apart, so with the Generate Image tab open behind the Salon's dialog, a label in the dialog names the tab's control and not its own.
- The quick dialog (`ImageGenerationDialog`) does not guard a typed prompt: Escape or a press on the backdrop throws it away.

#### L31 — Help

*9 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

The specs are in `web/src/app/surfaces/help/` and `web/e2e/l31/`.

##### Census lines

Drawn by a shared piece already ported, the composer `ui/help-chat-composer.ts` (L29):

- `string: Attach files` — `ui/help-chat-composer.spec.ts`; Help gives the composer no attachments, as React's does not.

Assembled differently, the same on screen (an entity in JSX, the character itself here):

Dead code:

- `string: Open this page in Quilltap` — the reader's blockquote branch looks for the Markdown `](…)` in text whose link has already been drawn, so it never matches, and the line stays a block quote with a link in it. The link itself carries the same words from the page. `guide-tab.spec.ts`, "draws the page for a person: without what is for the characters, its links as buttons", and `web/e2e/l31/help.spec.ts`, "a help button opens its page, and the page opens its screen", press it, the second on both UIs.

##### What a person has written is not lost where React loses it, and a conversation is not misstated

Each has a spec in `help-dialog.spec.ts`, named here.

1. **A question the server never took comes back to the composer.** In React a send that is refused, or that never arrives, leaves the question in a bubble until the transcript is next read, and then it is gone. Angular reads the conversation after a failed turn: a question the server has stays in it, and one it has not goes back. "gives a question back when the server never took it, and leaves one it has in the conversation".
2. **Words typed while a conversation is being started are kept,** below the question that comes back if it cannot be. React writes over them. "gives the question back, above what was typed since, when the conversation cannot be started".
3. **A question given back once does not come back again over a newer one.** React keeps it as the composer's seed, so opening a past conversation and returning puts the old question over the draft. "gives a returned question back once, and not over a newer one".
4. **A conversation that cannot be read says so.** React shows "Ask a question to get started", as if it were empty. "says a conversation could not be read, rather than nothing".
5. **An error and the pages offered stay with their conversation.** React shows the last one's error, page buttons and related pages over the next one opened. "ends a reply when its conversation is left (#303), with the pages it pointed to".
6. **A new conversation is in Recent Help Chats at once.** React does not read the list again within 30 seconds of the last reading, so it may be missing. "lists a new conversation at once".
7. **The end of a reply does not take the caret** from someone typing elsewhere: Help floats over a page that stays in use. React took it, and could also leave Help's own box without it after a slow read; both are fixed there (`lib/ui/composer-caret.ts`, #807). "leaves the caret with somebody typing elsewhere when a reply ends".

##### Other differences

- **`quilltap:help-chat-last-id` is not kept.** React stores the last conversation's id and never uses it: every way of opening Help clears it first.
- **A code block in an answer** is coloured by the renderer's highlighter, and an unlabelled one has no dark ground. That is `qt-message-body`'s (`web/port/L3/divergences.md`, "Other differences").
- **A `qtap://` link in a help page** would be alive here; React's renderer blanks its address. No help page has one.

##### For other lanes

- **Diagrams (L8).** No help page has a diagram fence to draw today. The reader hands each drawn page to `DOCUMENT_EMBEDS` with no document, as `qt-message-body` does; React draws a help page's diagrams in the Clean style, whatever a chat's is.
- **The Brahma Console (L26).** `ui/console-bubble.ts` (`qt-console-bubble`) is React's `ConsoleBubble`, for its rows too.
- **The doors.** `HelpChat` (`surfaces/help/help-chat.ts`) is both `HelpTopics` and `HelpChatDoor`, provided in `app.config.ts`. A surface opens Help at a page with `qt-help-topic-button`, or `inject(HelpTopics).openHelpTopic(slug)`.

#### L32 — Search & Replace, Profile and About

*59 census lines not copied: the same words, address or class, written or assembled differently, held in another lane's file, or dead code in React.*

- **About:** `web/e2e/l32/about.spec.ts`, "the page says all it has to say", holds both UIs to one list of every line of the page (`web/e2e/l32/about-words.ts`).
- **Data directory:** `web/src/app/surfaces/profile/profile-view.spec.ts`, "explains the mount under Docker in place of the button".

- `string: &ndash; a single multiplexed socket tells every open tab the moment something changes &mdash; queued errands, autonomous rooms, generated backdrops &mdash; so screens refresh themselves rather than asking again every few seconds, and every &ldquo;4m ago&rdquo; in the house turns over on the same tick` — reads the same on screen: an entity in `app/about/AboutView.tsx`; the About test above.
- `string: &ndash; six bundled themes (Art Deco, Earl Grey, Great Estate, Madman&apos;s Box, Old School, Rains) plus a Default, with live switching, declarative` — reads the same on screen: an entity in `app/about/AboutView.tsx`; the About test above.
- `string: tool, with the answer dropped straight into the scene &mdash; public or whispered` — reads the same on screen: an entity in `app/about/AboutView.tsx`; the About test above.

Not a census line, and left for another lane (spec 3 §4.4):

- **The help button beside a page heading (L31).** `qt-page-title` draws it for Search & Replace and Profile; L31 provides `HelpTopics`.

Differences in behaviour, each from a rule of the Angular app:

- The name and email fields hold their edits in `draftOf` (`docs/developer/rules/frontend.md`). React sets each field once, when the page opens; if the profile changes elsewhere while a field is untouched, React keeps the old text and offers to save it, and Angular shows the new text. Text being typed is kept in both.
- When the refusal of a profile save, an avatar save or "Open in File Browser" has no JSON body, Angular says the action's own failure sentence (`apiErrorMessage`); React shows the JSON parser's error.

## 10. Follow-ups after 5.0

Each is filed as an enhancement issue when C6 is done, not before.

- **Phones and tablets** (#710), re-read against the Angular app.
- **Vitest for the server's tests**, so one runner serves the whole repository.
- **Process-wide state.** With one production bundle, the hand-rolled `globalThis` pins can become `processSingleton` calls, and the allowlist's reasons can be simplified. `processSingleton` itself stays for the dev reload.
- **A request body limit** for JSON routes, which has never existed.
- **A typed client** generated from the contract registry for the 28 operations that have no response type.
- **Angular-native data** (`httpResource`) if TanStack Query ever becomes a burden. Not planned.
