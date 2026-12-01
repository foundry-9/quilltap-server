/**
 * @jest-environment node
 *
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
 * Scope matches the checklist: `lib/`, `app/` and `packages/`, except the CLI
 * (`packages/quilltap/`), tests, and build output.
 */

import fs from 'fs'
import path from 'path'

const ROOT = path.resolve(__dirname, '../../..')

const SCAN_ROOTS = ['lib', 'app', 'packages']
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.next', '__tests__'])
const SKIP_PREFIXES = ['packages/quilltap/']

const FS_IMPORT =
  /from\s+['"](node:)?fs(\/promises)?['"]|require\(\s*['"](node:)?fs(\/promises)?['"]\s*\)|import\(\s*['"](node:)?fs(\/promises)?['"]\s*\)/

const ALLOWED_FS_IMPORTERS = new Set<string>([
  // ── Path provider and containment ────────────────────────────────────────
  'lib/paths.ts',
  'lib/paths/resolve-inside.ts',

  // ── Generic file provider (local backend) and its watchers ───────────────
  'lib/file-storage/backends/local/index.ts',
  'lib/file-storage/scanner.ts',
  'lib/file-storage/watcher.ts',
  'lib/files/recursive-watcher.ts',
  'lib/files/walk.ts',

  // ── On-disk document stores (Scriptorium filesystem / Obsidian backends) ─
  'lib/doc-edit/path-resolver.ts',
  'lib/doc-edit/reindex-file.ts',
  'lib/mount-index/base-path-availability.ts',
  'lib/mount-index/conversion.ts',
  'lib/mount-index/converters/docx-converter.ts',
  'lib/mount-index/converters/markdown-converter.ts',
  'lib/mount-index/converters/pdf-converter.ts',
  'lib/mount-index/converters/txt-converter.ts',
  'lib/mount-index/file-ops.ts',
  'lib/mount-index/folder-ops.ts',
  'lib/mount-index/persistent-target.ts',
  'lib/mount-index/read-file.ts',
  'lib/mount-index/reindex.ts',
  'lib/mount-index/scan-runner.ts',
  'lib/mount-index/scanner.ts',
  'lib/mount-index/store-file.ts',
  'lib/mount-index/sync/apply-disk.ts',
  'lib/mount-index/sync/manifest.ts',
  'lib/mount-index/sync/walk-disk.ts',
  'lib/mount-index/watcher.ts',
  'lib/pascal/custom-tools.ts',
  'lib/tools/handlers/doc-edit/file-management-handlers.ts',
  'lib/tools/handlers/doc-edit/text-handlers.ts',

  // ── Database engine, instance lock and encryption ────────────────────────
  'lib/database/backends/sqlite/instance-lock.ts',
  'lib/database/backends/sqlite/physical-backup.ts',
  'lib/database/config.ts',
  'lib/startup/daily-db-optimize.ts',
  'lib/startup/db-encryption-converter.ts',
  'lib/startup/db-encryption-state.ts',
  'lib/startup/dbkey.ts',
  'app/api/v1/system/unlock/route.ts',

  // ── Backup and restore (archives, staging) ───────────────────────────────
  'lib/backup/backup-service.ts',
  'lib/backup/restore/archive-guard.ts',
  'lib/backup/restore/archive.ts',
  'lib/backup/restore/json-stream.ts',
  'lib/backup/restore/restore.ts',
  'lib/backup/temporary-storage.ts',
  'app/api/v1/system/backup/[id]/route.ts',
  'app/api/v1/system/restore/route.ts',

  // ── Background-job host (child process, staging dirs) ────────────────────
  'lib/background-jobs/host/job-dispatcher.ts',
  'lib/background-jobs/host/processor-host.ts',

  // ── Startup, versioning, logging, bundled content ────────────────────────
  'lib/startup/materialize-cloud-files.ts',
  'lib/startup/plugin-initialization.ts',
  'lib/startup/version-guard.ts',
  'lib/logging/transports/file.ts',
  'lib/help/help-doc-sync.ts',
  'lib/prompts/sample-prompts-loader.ts',
  'lib/embedding/reapply-profile.ts',
  'lib/validation/qtap-schema-validator.ts',
  'app/api/v1/chats/[id]/qtap-target/route.ts',
  'app/api/v1/system/directories/handler.ts',

  // ── Plugins (install, load, registry) ────────────────────────────────────
  'lib/plugins/dynamic-loader.ts',
  'lib/plugins/installer.ts',
  'lib/plugins/manifest-loader.ts',
  'lib/plugins/registry-client.ts',
  'lib/plugins/route-loader.ts',
  'packages/plugin-utils/src/host-rewrite.ts',

  // ── Themes (Calliope bundles, assets, fonts, drafts) ─────────────────────
  'lib/themes/bundle-archive.ts',
  'lib/themes/bundle-loader.ts',
  'lib/themes/convert-fonts.ts',
  'lib/themes/convert-images.ts',
  'lib/themes/crypto.ts',
  'lib/themes/drafts/service.ts',
  'lib/themes/registry-client.ts',
  'lib/themes/theme-bundle.ts',
  'app/api/themes/assets/[...path]/route.ts',
  'app/api/themes/fonts/[...path]/route.ts',
  'app/api/v1/themes/[themeId]/route.ts',
  'app/api/v1/themes/route.ts',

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
])

function isSourceFile(name: string): boolean {
  return (
    /\.(ts|tsx)$/.test(name) &&
    !name.endsWith('.d.ts') &&
    !/\.(test|spec)\.(ts|tsx)$/.test(name)
  )
}

function walk(relDir: string, out: string[]): void {
  const abs = path.join(ROOT, relDir)
  if (!fs.existsSync(abs)) return
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`
    if (SKIP_PREFIXES.some((p) => `${rel}/`.startsWith(p))) continue
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(rel, out)
    } else if (entry.isFile() && isSourceFile(entry.name)) {
      out.push(rel)
    }
  }
}

function findFsImporters(): string[] {
  const files: string[] = []
  for (const root of SCAN_ROOTS) walk(root, files)
  return files
    .filter((rel) => FS_IMPORT.test(fs.readFileSync(path.join(ROOT, rel), 'utf-8')))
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
