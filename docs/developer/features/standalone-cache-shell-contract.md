# Standalone cache: the shell's contract

Status: **CLI side built** 2026-12-07 (quilltap-server 4.17-dev, #507). The desktop shell's side is its own work, in [quilltap-shell](https://github.com/foundry-9/quilltap-shell). This page is for whoever changes the shell's server downloader. It says how each program keeps the server it downloads so that neither deletes the other's copy. Read it on its own; it does not depend on the server's code.

## Why

The npm CLI and the desktop shell both cached the server in one folder (`~/Library/Caches/Quilltap/standalone` on macOS, `%LOCALAPPDATA%\Quilltap\standalone` on Windows, `$XDG_CACHE_HOME/quilltap/standalone` on Linux) with one `.version` file. Each deleted the folder before extracting its own version. When the two wanted different versions, every switch cost a full download, and a re-extract could delete the files of a server that was running from the folder. Each program also replaces native modules in the tree with builds for its own runtime, which one shared folder cannot hold for both.

## The contract

**Standalone cache contract.** The npm CLI and the desktop shell each run the Quilltap server from the release asset `quilltap-standalone-<version>.tar.gz`. Each keeps its own cache root and follows these rules.

1. **One root per program.** A program reads, writes and deletes only inside its own root. The CLI's is `<OS cache>/Quilltap/cli-standalone` (`quilltap/cli-standalone` on Linux). The shell chooses its own; it must not be the CLI's.
2. **One directory per version.** `<root>/<version>/` holds the extracted tree. It is complete when it holds `server.js` and `.version`, and `.version` equals the directory name. Nothing else counts as a cached version.
3. **Atomic install.** Download to `<root>/.download-<version>-<pid>.tar.gz`. Extract to `<root>/.extract-<version>-<pid>/`. Write `.version` last, then rename the extract to `<root>/<version>/`. If a complete directory is already there, keep it and delete your extract. If an incomplete one is there, rename it to `.stale-<version>-<pid>`, rename yours in, then delete the stale copy.
4. **Never remove what is running.** Before starting a server from `<root>/<version>/`, create `<root>/<version>/.in-use/<server pid>` and touch `.last-started`; remove the marker when that server exits. Never delete or replace a version directory while one of its markers names a live process.
5. **Prune after a successful start.** Keep the version just started and the two most recently started others. Delete other versions that are not in use, and any `.download-*`, `.extract-*` or `.stale-*` entry whose PID is not alive.
6. **Native modules are yours.** A program may replace modules under `<root>/<version>/node_modules/` with builds for its own runtime. Roots are not shared, so these replacements never reach the other program.
7. **Forced re-download** builds a fresh extract and swaps it in by rule 3, and refuses while the version is in use.

## The CLI's implementation

`packages/quilltap/lib/download-manager.js`: `getCacheRoot`, `versionDir`, `isVersionComplete`, `ensureStandalone` (rules 3 and 7), `markInUse` / `clearInUse` / `livePidsInUse` (rule 4) and `pruneCache` (rule 5). `packages/quilltap/bin/quilltap.js` marks the version with the launcher's own PID as soon as the version is ready, replaces that with the server's PID once the server is forked, prunes, and removes its markers when it exits. Pruning renames a version aside to `.stale-<version>-<pid>` before deleting it, so no other process sees a half-deleted version. The tests are `packages/quilltap/lib/__tests__/download-manager-cache.test.js`.

## The shell's work

1. Move the shell's cache from `…/standalone/` to a root of its own (not `cli-standalone`), and follow rules 2 to 7 there.
2. Delete the old `…/standalone/` folder once, after the move. The CLI no longer reads, writes or deletes it, so until the shell does, it stays on disk. A user without the desktop app may delete it by hand.
