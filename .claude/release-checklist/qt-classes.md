# Release checklist: `qt-*` Theme Utility Classes

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, audit and fix modes, testing and commits apply.

**Goal:** New UI components must use `qt-*` theme utility classes rather than raw Tailwind, so themes can restyle them. Where you'd reach for a new Tailwind class, add a `qt-*` utility and apply that instead. This step checks that components *use* `qt-*` classes; the **ui** step checks what those classes render.

## Scope

```bash
LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
git diff --name-only "${LAST_TAG}"..HEAD -- 'app/**/*.tsx' 'components/**/*.tsx' '*.tsx' | grep -vE '__tests__|\.test\.|\.stories\.' | sort -u
```

## Audit (read-only)

1. In each new/changed component, look at `className` values for hard-coded Tailwind that should be a semantic `qt-*` class — especially colors, backgrounds, borders, surfaces, and typography that themes need to control:
   ```bash
   git diff "${LAST_TAG}"..HEAD -- '*.tsx' | grep -nE '^\+.*className=' | grep -vE 'qt-'
   ```
2. For each, name the existing `qt-*` utility that fits, or say that a new one is needed and what it should be called.
3. Remember the deliberate exception: `<img>` stays `<img>` — don't propose Next.js `<Image>`; sources come from APIs Next can't pre-resolve.

## Fix

1. Apply the existing `qt-*` utility, or add the new one and use it.
2. **Propagate significant `qt-*` changes** (per [themes.md](../../docs/developer/rules/themes.md)): the specimen gallery (`components/theme-specimens/`, a specimen per hook), Calliope's styled-by table (`npm run generate:theme-styled-by` after a change under `app/styles/qt-components/`), and the bundled themes in `themes/bundled/`.
3. Run `npx tsc`. If layout or theming changed, say which surfaces — the **ui** step looks at them in the browser.

## Report

List components reviewed and each Tailwind→`qt-*` conversion (`file:line`), proposed or applied. Note new `qt-*` utilities and where they were propagated.
