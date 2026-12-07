# Quilltap Changelog

## Recent Changes

### 4.17-dev

#### Docs: the 4.16.0 changelog moved to `docs/changes/`

- The `### 4.16.0` section is now `docs/changes/CHANGELOG_V4.16.md`, unchanged. `docs/CHANGELOG.md` holds 4.17-dev only.

#### Docs: the Refactor 4.17 specs

- **Fourteen refactor specs and their index** are in `docs/developer/features/` (`refactor-4-17.md` and `refactor-4-17-*.md`), from a whole-tree audit on 2026-12-07. They cover one plugin SDK and loader, first-party plugins built in-tree, one instance core for the server and the CLI, the CLI's surface, the profile kernel, one instance-settings store and one inheritance rule, one identity for a stored file with a Library browser, data-model leftovers, the API's contract as data, server layering, shared utilities, workspace navigation, dialogs and wording, and gates. The index records the owner's sixteen decisions, a suggested order, and what was examined and left alone. No code changed.
- **The audit's 61 bugs are filed** as #470–#530 (1 High, 25 Medium, 35 Low).
- **A runbook and a `/refactor-4-17` command** carry the set out. `docs/developer/features/refactor-4-17-runbook.md` puts the specs' 134 phases in one queue of fourteen stages, with what each row needs, the issues it closes, the choices put to the owner before each stage, the steps only the owner can take and the release rules; it is also the ledger of what has landed. `.claude/commands/refactor-4-17.md` is the procedure: one row at a time, each handed to a subagent and checked against its spec, with a stop for the owner at each stage's checkpoint, each commit on `main`, each migration and each publish. The index's "Suggested order" is now a summary of the runbook.
- `ROADMAP.md` lists the set, and `update-documentation.md` lists the new files.
