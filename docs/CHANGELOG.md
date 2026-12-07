# Quilltap Changelog

## Recent Changes

### 4.17-dev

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
