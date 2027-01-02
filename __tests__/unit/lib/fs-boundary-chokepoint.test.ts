/**
 * The filesystem boundary (release checklist item 1).
 *
 * Feature code never reaches for `fs` itself: it goes through the file
 * provider (`lib/file-storage/`), the document core (`lib/documents/core/`),
 * the mount-index store primitives, or `lib/paths.ts`. Only the modules below
 * — provider implementations, store backends, and infrastructure that must
 * touch the disk — may import `fs` / `fs/promises` (or their `node:` forms),
 * whether by `import`, `require` or dynamic `import()`.
 *
 * The list is a ratchet:
 *  - a new importer fails the first test. Route the code through the right
 *    provider; add it here only if it *is* a provider or disk infrastructure,
 *    under the heading that says why.
 *  - an entry that no longer imports `fs` fails the second test. Delete it,
 *    so the allowance cannot be reused by accident.
 *
 * Scope matches the checklist: `lib/`, `server/` and `packages/`, except the CLI
 * (`packages/quilltap/`), tests, and build output.
 */

import { readSourceFiles } from '../../helpers/source-tree'

const SCAN = {
  roots: ['lib', 'server', 'packages'],
  // `.mts` as well: the dev entry (`server/dev.mts`) is server code like any other.
  extensions: ['.ts', '.tsx', '.mts'],
  exclude: ['packages/quilltap/', /\.d\.m?ts$/, /(^|\/)(dist|build)\//],
}

const FS_IMPORT =
  /from\s+['"](node:)?fs(\/promises)?['"]|require\(\s*['"](node:)?fs(\/promises)?['"]\s*\)|import\(\s*['"](node:)?fs(\/promises)?['"]\s*\)/

const ALLOWED_FS_IMPORTERS = new Set<string>([
  // ── Path provider and containment ────────────────────────────────────────
  'lib/paths.ts',
  'lib/characters/archive-bundles.ts', // archive bundles and their bundle.json sidecars under files/ (refactor 4.17 Phase 11); migrations need it synchronously
  'lib/paths/resolve-inside.ts',
  'lib/paths/disk-roots.ts', // realpath of the folders no answer may name

  // ── Generic file provider (local backend) and its watchers ───────────────
  'lib/file-storage/backends/local/index.ts',
  'lib/file-storage/scanner.ts',
  'lib/files/atomic-write-core.ts', // the atomic-write door's body (atomic-write.ts binds the logger)
  'lib/files/json-store.ts', // the door for a JSON state file (theme-files.ts builds on it, and uses fs only for cache removal/sweep)
  'lib/files/staged-swap.ts', // the door for staged `.staging` / `.previous` folder swaps and recovery
  'lib/files/recursive-watcher.ts',
  'lib/files/walk.ts',

  // ── On-disk document stores (Scriptorium filesystem / Obsidian backends) ─
  'lib/doc-edit/path-resolver.ts',
  'lib/mount-index/base-path-availability.ts',
  'lib/mount-index/conversion.ts',
  'lib/mount-index/converters/docx-converter.ts',
  'lib/mount-index/converters/markdown-converter.ts',
  'lib/mount-index/converters/pdf-converter.ts',
  'lib/mount-index/converters/txt-converter.ts',
  'lib/mount-index/disk-write.ts', // the door for a write over a file of a store
  'lib/mount-index/file-ops.ts',
  'lib/mount-index/folder-ops.ts',
  'lib/mount-index/folder-store-index.ts', // whether a file about to be written has other names on disk
  'lib/mount-index/folder-members.ts', // lstat of two spellings of a folder, to tell whether they are one, and directory listings, to tell which folders a row stands for
  'lib/mount-index/indexed-place.ts', // lstat along a path, to tell a symbolic link from another spelling
  'lib/mount-index/persistent-target.ts',
  'lib/mount-index/names-on-disk.ts', // the names of a file on disk, those the index leaves out included
  'lib/mount-index/hard-link-names.ts', // whether two index entries are one file on disk
  'lib/mount-index/unindexed-file-policy.ts', // the frontmatter of a file on disk that its index entry does not answer for
  'lib/mount-index/move-file-on-disk.ts',
  'lib/mount-index/same-disk-file.ts',
  'lib/mount-index/read-file.ts',
  'lib/mount-index/scanner.ts',
  'lib/mount-index/store-file.ts',
  'lib/mount-index/store-leftovers.ts', // lstat of the files that cut-off saves left
  'lib/mount-index/sync/apply-disk.ts',
  'lib/mount-index/sync/manifest.ts',
  'lib/mount-index/sync/walk-disk.ts',
  'lib/mount-index/watcher.ts',
  'lib/pascal/custom-tools.ts',
  'lib/tools/handlers/doc-edit/file-management-handlers.ts',
  'lib/tools/handlers/doc-edit/text-handlers.ts',

  // ── Database engine, instance lock and encryption ────────────────────────
  'lib/database/backends/sqlite/instance-lock.ts',
  'lib/database/backends/sqlite/instance-lock-core.ts',
  'lib/database/backends/sqlite/mount-index-file.ts', // whether the file is there, before the driver could make it (S15.P22)
  'lib/database/backends/sqlite/physical-backup.ts',
  'lib/database/backends/sqlite/snapshot.ts',
  'lib/database/config.ts',
  'lib/startup/daily-db-optimize.ts',
  'lib/startup/db-encryption-converter.ts',
  'lib/startup/db-encryption-state.ts',
  'lib/startup/dbkey-file.ts',
  'server/routes/v1/system/unlock/route.ts',

  // ── Backup and restore (archives, staging) ───────────────────────────────
  'lib/backup/backup-service.ts',
  'lib/backup/restore/archive-guard.ts',
  'lib/backup/restore/archive.ts',
  'lib/backup/restore/json-stream.ts',
  'lib/backup/restore/restore.ts',
  'lib/backup/temporary-storage.ts',
  'server/routes/v1/system/backup/[id]/route.ts',

  // ── Startup, versioning, logging, bundled content ────────────────────────
  'lib/startup/materialize-cloud-files.ts',
  'lib/startup/version-guard.ts',
  'server/dev-supervisor.ts', // npm run dev: watches the files whose change restarts the development server
  'lib/startup/phases/server.ts', // the provision-db-key and encrypt-databases phases (moved from instrumentation.ts in S10.P11)
  'lib/logging/transports/file.ts',
  'lib/help/help-doc-sync.ts',
  'lib/embedding/reapply-profile.ts',
  'server/routes/v1/chats/[id]/qtap-target/route.ts',
  'server/routes/v1/system/directories/handler.ts',

  // ── Plugins (install, load, registry) ────────────────────────────────────
  'lib/plugins/installer.ts',
  // The one plugin loader: a fresh load drops what Node cached from a plugin's
  // folder, and Node caches by real path. Synchronous, and bundled into the CLI's
  // plugin kit, so it takes realpathSync itself (#951).
  'lib/cli-core/plugins/load-module.ts',
  'lib/plugins/manifest-loader.ts',
  'lib/plugins/registry-client.ts',
  'lib/plugins/route-loader.ts',
  // The SDK's runtime probes the container for the host gateway; its /testing
  // entry reads a plugin's manifest.
  'packages/plugin-sdk/src/runtime/host-rewrite.ts',
  'packages/plugin-sdk/src/testing/index.ts',
  // The CLI's plugin kit reads a plugin folder it is asked to check, and the
  // build.mjs it writes for a new plugin imports node:fs (template text).
  'lib/cli-core/plugins/check.ts',
  'lib/cli-core/plugins/templates/index.ts',

  // ── Themes (Calliope bundles, assets, fonts, drafts) ─────────────────────
  'lib/themes/bundle-archive.ts',
  'lib/themes/bundle-loader.ts',
  'lib/themes/convert-fonts.ts',
  'lib/themes/convert-images.ts',
  'lib/themes/crypto.ts',
  'lib/themes/drafts/service.ts',
  'lib/themes/registry-client.ts',
  'lib/themes/theme-bundle.ts',
  'lib/themes/theme-files.ts', // shared registry cache removal and sweep under themes/.cache/
  'server/routes/themes/assets/[...path]/route.ts',
  'server/routes/themes/fonts/[...path]/route.ts',
  'server/routes/v1/themes/[themeId]/route.ts',
  'server/routes/v1/themes/route.ts',

  // ── Terminals (Ariel) ────────────────────────────────────────────────────
  'lib/database/repositories/terminal-sessions.repository.ts',
  'lib/terminal/pty-manager.ts',
  'lib/terminal/shell-init.ts',
  'lib/terminal/types.ts',
  'lib/tools/handlers/terminal-handler.ts',

  // ── The Almanack and self-inventory (report on the instance's own disk) ──
  'lib/tools/almanack/phase1-premises.ts',
  'lib/tools/almanack/phase2-machinery.ts',
  'lib/tools/handlers/self-inventory/builders.ts',

  // ── The Angular app's build, served as static files (5.0 port) ───────────
  'server/http/static.ts', // lists the build once at start and streams a listed file; no request path is joined to a directory
])

function findFsImporters(): string[] {
  return readSourceFiles(SCAN)
    .filter(({ text }) => FS_IMPORT.test(text))
    .map(({ rel }) => rel)
    .sort()
}

describe('filesystem boundary', () => {
  const importers = findFsImporters()

  it('finds the known importers (the scan is wired up)', () => {
    expect(importers).toContain('lib/file-storage/backends/local/index.ts')
    expect(importers).toContain('lib/paths.ts')
  })

  it('no module outside the allowlist imports fs', () => {
    const offenders = importers.filter((rel) => !ALLOWED_FS_IMPORTERS.has(rel))
    expect(offenders).toEqual([])
  })

  it('every allowlist entry still imports fs (remove stale entries)', () => {
    const found = new Set(importers)
    const stale = [...ALLOWED_FS_IMPORTERS].filter((rel) => !found.has(rel)).sort()
    expect(stale).toEqual([])
  })

  it('the pattern catches every import form', () => {
    for (const line of [
      "import fs from 'fs'",
      "import { promises as fs } from 'node:fs'",
      "import fs from 'fs/promises'",
      'import * as fs from "node:fs/promises"',
      "const fs = require('fs')",
      "const { readFile } = await import('node:fs/promises')",
    ]) {
      expect(FS_IMPORT.test(line)).toBe(true)
    }
    expect(FS_IMPORT.test("import path from 'path'")).toBe(false)
    expect(FS_IMPORT.test("import { fsync } from './fs-helpers'")).toBe(false)
  })
})
