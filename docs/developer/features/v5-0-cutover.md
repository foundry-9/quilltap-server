# 5.0 spec 4 — Cutover

**Status:** Proposed 2026-12-21, written against `HEAD` = 1d9cf53c1 (4.21.0-dev.15). C1 run and C2 landed 2026-12-23 (§9). Part of the [5.0 set](v5-0.md); run by [the runbook](v5-0-runbook.md). Needs [spec 1](v5-0-server.md), [spec 2](v5-0-angular.md) and every lane of [spec 3](v5-0-surfaces.md).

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
- **The shell's contract is unchanged**: the entry, the working directory, replaceable native modules, `QUILLTAP_SHELL` and `QUILLTAP_SHELL_CAPABILITIES`, the `window.quilltap` bridge, `/api/v1/system/navigation`. [standalone-cache-shell-contract.md](complete/standalone-cache-shell-contract.md) and [native-share-shell-contract.md](complete/native-share-shell-contract.md) are re-read against the result and corrected where they name a file that moved.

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


## 10. Follow-ups after 5.0

Each is filed as an enhancement issue when C6 is done, not before.

- **Phones and tablets** (#710), re-read against the Angular app.
- **Vitest for the server's tests**, so one runner serves the whole repository.
- **Process-wide state.** With one production bundle, the hand-rolled `globalThis` pins can become `processSingleton` calls, and the allowlist's reasons can be simplified. `processSingleton` itself stays for the dev reload.
- **A request body limit** for JSON routes, which has never existed.
- **A typed client** generated from the contract registry for the 28 operations that have no response type.
- **Angular-native data** (`httpResource`) if TanStack Query ever becomes a burden. Not planned.
