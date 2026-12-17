# Quilltap Changelog

## Recent Changes

### 4.20-dev

#### Features

- Diagrams are drawn outside the Salon (#704). A closed `mermaid`, `dot`, `graphviz` or `svg` fence in a Markdown file is drawn in the Scriptorium's file preview (the modal and Document Mode's view-only pane), in Document Mode's new reading view, and in help topics, with the same toolbar, lightbox and could-not-draw fallback as in the Salon, always in the Clean style. One door decides: `renderDiagramFence` / `readCodeFence` in `components/chat/diagrams/DiagramFence.tsx`, now the only importer of `DiagramBlock` (grep-test `diagram-fence-chokepoint.test.ts`); `MessageContent`'s `pre` override calls it with no change in behavior. `FilePreviewText`'s Markdown branch moved to `components/files/FilePreview/MarkdownDocumentView.tsx`. The help reader loads the door with `next/dynamic` only for a page that has a diagram fence (`hasDiagramFence`), so other pages load none of the diagram code. Other `MessageContent` users (Brahma, the help chat, Calliope's assistant, the thinking block) still draw nothing.
- Document Mode's Markdown toolbar has a **Read** toggle (the eye) beside Source. Read shows the document rendered read-only through `MarkdownDocumentView` (loaded with `next/dynamic` only when Read is on), re-rendering as the content changes. Read and Source are exclusive; entering Read flushes pending edits (`onFlushSave`); formatting buttons are disabled (`FormattingToolbar`'s new `showRead` / `onToggleRead`); no gutter or attention marker is drawn; wikilinks render unresolved. A `doc_focus` request waits for the editor, as in Source, because `DocumentFocusPlugin` mounts only with the rich editor. The choice is per open document and not saved. New classes `qt-doc-reading-view` and `qt-formatting-button-read`.

#### Release process

- CI on `main` and `bugfix` no longer fails after a release. Starting a new version line (`4.20.0-dev.0`, `4.19.1-bugfix.0`) changes the version the build stamps into every bundled plugin, but the release steps did not rebuild the bundles, so lint's stale-bundle check and four plugin version tests failed on every push until something rebuilt them. `/tag-for-release` now runs `npm run build:plugins` with each new-line stamp and commits `plugins/dist`, and says how to resolve `plugins/dist` when a bugfix release merges back into main. The bundles on main are rebuilt for 4.20.0.

- New `scripts/npm-unpublish-prereleases.sh` unpublishes old `quilltap` CLI prereleases from npm (`dev` or `bugfix`, optional `all` and `--keep`). It is run by hand in a terminal: it presses ENTER at npm's browser-approval prompt through `expect`, so each unpublish needs only the browser approval, and it reports npm-policy refusals separately. `/remove-old-dev-tags` now hands its npm step to the user with this script instead of running `npm unpublish` itself, which failed with `EOTP`.

#### Docs

- The `### 4.19.0` section is now `docs/changes/CHANGELOG_V4.19.md`, unchanged. `docs/CHANGELOG.md` holds 4.20-dev only.
- Help: `help/diagrams.md` has a "Where Diagrams Are Drawn" section and a rewritten "The diagram looks like plain code" answer; `help/scriptorium.md` documents the reading view; `help/file-search-preview.md` notes diagrams in Markdown previews. `docs/developer/rules/help-docs.md`: a help page may use a diagram only to supplement prose that is complete without it. `docs/developer/rules/frontend.md` documents the diagram fence door.
- Roadmap: drawing diagrams in the Scriptorium preview, a Document Mode reading view and help topics is filed as #704 and listed under Next. The "Diagrams, iteration 2" item under Later keeps server rendering, saving and the repair suggestion.
- Spec for places and coordinates, the first step toward maps (`docs/developer/features/places-and-coordinates.md`): a position is absolute (`lat`/`lon` on a globe, Earth by default) or relative (`x`/`y` from a named place's origin), with optional timeline, heights, `z` and velocity; a place declares a frame (plane or globe, unit, rotation); Atlas entries and scenarios carry an optional `place` block in frontmatter. Designed, not built. The roadmap's Maps item links it.
