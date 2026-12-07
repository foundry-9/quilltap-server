# Quilltap Changelog

## Recent Changes

### 4.17-dev

#### Dialogs keep typed work; confirmations can name their button (#516)

- **A stray click no longer throws away a dialog's draft** (#516). `BaseModal` takes `dirty`: while it is true, a backdrop click is ignored, and Escape and the header close button ask "Discard changes" / "Keep editing" (a danger confirmation) before calling `onClose`. The dialog's own Cancel is unchanged and still discards; `busy` wins; without `dirty` a dialog closes as before. `WizardModal` forwards it.
- **Nine dialogs pass `dirty`**, computed from the draft against its opening value: the character system-prompt editor, the connection profile editor (a provider preselected on opening counts as part of the opening value), the Settings prompt-template editor, the subprompt editor, the character page's scenario editor, the wardrobe item editor, the whisper dialog, Create Ad-hoc NPC and Create Project (an `onInput` flag, its fields being uncontrolled). Each lost its draft on a backdrop click before. Create Ad-hoc NPC's hand-built header close button is now the shell's, so it asks too. `DisguiseDialog` passes `dirty={false}`.
- **`showConfirmation` has an options form**: `{ body, confirmLabel, cancelLabel?, tone? }` (`ConfirmOptions`; `ConfirmFn` and `ConfirmTone` are exported from `lib/alert.tsx`). The string form is unchanged. `AlertDialog` takes `confirmLabel`, `cancelLabel` and `tone`; `tone: 'danger'` draws the new `DestructiveActions` footer (`components/ui/DestructiveActions.tsx`): Cancel focused, the verb in `qt-button-destructive` with `aria-busy`. Existing callers move onto it in a later phase.
- **Lint: a modal with an input must declare `dirty`.** `scripts/check-modal-shell.mjs` gains `findDraftViolations`: a file under `app/` or `components/` that renders `<BaseModal` or `<WizardModal` and holds an `<input`, `<textarea`, `<select` or `…Editor` element must pass `dirty` to every such modal. The 71 files failing today are listed in `MODAL_DRAFT_BASELINE`; an entry that passes or is gone fails as stale.
- Docs: new `help/dialogs-and-messages.md` (Getting Started), `help/roleplay-templates-settings.md`, `docs/developer/rules/frontend.md`. Tests: `BaseModal-dirty.test.tsx`, one backdrop test per converted dialog, and the danger tone in `alert.test.tsx`.

#### CLI: store writes need the running server (#502, #530)

- **`quilltap docs` no longer writes to folder-backed stores while the server is down.** The offline fallback for `write`, `delete`, `mkdir`, `move` and `copy` went to `fs` directly: a copy was a hard link, `copy --force` onto the same file or a case variant deleted it (#502), and no store-state rule or atomic write applied (#530). It is removed (`requireServerForDb`, `loadMountBasePath`, `fsAbsolute`, `directFsFileOp`, every `mode: 'direct'` result). With no server answering, these verbs change nothing and exit with status 6.
- **Every `docs` verb that needs the server exits 6 the same way** when none answers: also `write --base64`, `read --base64`, `link`, `rmdir`, `mvdir`, `scan`, `reindex`, `embed` and `grep --semantic`, through one helper, `exitServerUnreachable(verb, port)`. They used to exit 1 with differing messages. With a server answering, nothing changes. Reads still work offline.
- Docs: `docs --help`, `help/cli-docs.md`, the CLI README, `docs/developer/CLI.md` and `docs/developer/rules/document-stores.md`. Test: `packages/quilltap/lib/__tests__/docs-writes-need-server.test.js`.

#### Plugins: safe install and upgrade; startup only checks for updates (#477)

- **A failed or refused plugin install or upgrade no longer removes the working copy** (#477). The installer used to delete the plugin folder before downloading and again on every failure, including "requires a newer Quilltap", so a failed upgrade, including the one startup ran by itself, left the plugin uninstalled. Install and upgrade are now one function, `installPlugin(packageName, { version? })`: it extracts into `<npm>/.staging/`, checks the package there (name, manifest, Quilltap compatibility, main file), swaps it in by rename with the old copy held in `<npm>/.previous/`, and reloads the plugin system. If the new version fails to load, the old copy is restored and the error reads "Kept version X: …". A swap left half-done by a crash is restored, and leftover staging folders are deleted, at the start of every plugin load (startup and forced rescans; not in the job child). Installs run one at a time.
- **Install takes a version.** `POST /api/v1/plugins?action=install` passes `version` through (it was accepted and ignored); without it the registry's `latest` is installed. The Upgrades view installs the version it showed.
- **Startup no longer upgrades plugins.** The `plugin-updates` phase now schedules a read-only update check that runs after plugins load, in the background, and only when npm-installed plugins exist. `GET /api/v1/system/plugins?action=upgrades` returns `{ ready, pending, notify, check: { checkedAt, available, needsNewerQuilltap } }`, and the client shows one notice that updates are waiting, pointing to Settings > Plugins > Upgrades.
- **The Upgrades view marks versions that need a newer Quilltap.** The update check reads each offered version's `manifest.json` from its tarball and applies the current compatibility check; a failing version shows "Needs a newer Quilltap" with the range it asks for, and its Upgrade button is disabled.
- **`PLUGIN_AUTO_UPDATE` is removed**, with no replacement. Nothing installs by itself any more.
- A plugin module that fails to load is now recorded in the plugin initialization result's `errors`, not only logged; the installer's rollback reads it.

#### Docs: the 4.16.0 changelog moved to `docs/changes/`

- The `### 4.16.0` section is now `docs/changes/CHANGELOG_V4.16.md`, unchanged. `docs/CHANGELOG.md` holds 4.17-dev only.

#### Docs: the Refactor 4.17 specs

- **Fourteen refactor specs and their index** are in `docs/developer/features/` (`refactor-4-17.md` and `refactor-4-17-*.md`), from a whole-tree audit on 2026-12-07. They cover one plugin SDK and loader, first-party plugins built in-tree, one instance core for the server and the CLI, the CLI's surface, the profile kernel, one instance-settings store and one inheritance rule, one identity for a stored file with a Library browser, data-model leftovers, the API's contract as data, server layering, shared utilities, workspace navigation, dialogs and wording, and gates. The index records the owner's sixteen decisions, a suggested order, and what was examined and left alone. No code changed.
- **The audit's 61 bugs are filed** as #470–#530 (1 High, 25 Medium, 35 Low).
- **A runbook and a `/refactor-4-17` command** carry the set out. `docs/developer/features/refactor-4-17-runbook.md` puts the specs' 134 phases in one queue of fourteen stages, with what each row needs, the issues it closes, the choices put to the owner before each stage, the steps only the owner can take and the release rules; it is also the ledger of what has landed. `.claude/commands/refactor-4-17.md` is the procedure: one row at a time, each handed to a subagent and checked against its spec, with a stop for the owner at each stage's checkpoint, each commit on `main`, each migration and each publish. The index's "Suggested order" is now a summary of the runbook.
- `ROADMAP.md` lists the set, and `update-documentation.md` lists the new files.
