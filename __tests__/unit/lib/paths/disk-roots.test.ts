/**
 * The folders this process works in are told to the rule that keeps paths out
 * of answers, and what an earlier version stored on a store's or a file's row
 * is told without one.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { DocMountPointsRepository } from '@/lib/database/repositories/doc-mount-points.repository'
import { mapLinkFileRow } from '@/lib/database/repositories/doc-mount-link-projection'
import { registerInstanceDiskRoots, registerStoreDiskRoot } from '@/lib/paths/disk-roots'
import { PATH_STAND_IN, withoutKnownPaths } from '@/lib/public-error-text'

it('hides the instance, home, temporary and working folders by value', () => {
  const saved = process.env.QUILLTAP_HOST_DATA_DIR
  process.env.QUILLTAP_HOST_DATA_DIR = '/host-side/quill data'
  try {
    registerInstanceDiskRoots()
  } finally {
    if (saved === undefined) delete process.env.QUILLTAP_HOST_DATA_DIR
    else process.env.QUILLTAP_HOST_DATA_DIR = saved
  }
  for (const root of [os.homedir(), os.tmpdir(), process.cwd(), '/host-side/quill data']) {
    expect(withoutKnownPaths(`no ${root}/a file.md`)).toBe(`no ${PATH_STAND_IN}`)
  }
})

it('follows a store’s folder to where it really is', async () => {
  const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qt-roots-')))
  try {
    fs.mkdirSync(path.join(real, 'there'))
    fs.symlinkSync(path.join(real, 'there'), path.join(real, 'link'))
    registerStoreDiskRoot(path.join(real, 'link'))
    await fs.promises.realpath(path.join(real, 'link'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(withoutKnownPaths(`no ${real}/there/a.md`)).toBe(`no ${PATH_STAND_IN}`)
  } finally {
    fs.rmSync(real, { recursive: true, force: true })
  }
})

describe('a row an earlier version wrote', () => {
  const now = '2026-01-01T00:00:00.000Z'

  it('a store: its folder is hidden everywhere, and named only as its own', () => {
    const repo = new DocMountPointsRepository() as unknown as { validate(row: unknown): Record<string, unknown> }
    const store = repo.validate({
      id: '3f0c9a52-1c0e-4d7e-9a44-0a4d3b6f2a10', name: 'Lore', basePath: '/ledgerbooks/lore', mountType: 'filesystem', storeType: 'documents',
      includePatterns: [], excludePatterns: [], enabled: true, scanStatus: 'error', conversionStatus: 'error',
      lastScanError: "EACCES: permission denied, scandir '/ledgerbooks/lore/deep'",
      conversionError: "The path '/ledgerbooks/lore' does not exist.",
      fileCount: 0, chunkCount: 0, totalSizeBytes: 0, createdAt: now, updatedAt: now,
    })
    expect(store.lastScanError).toBe('permission denied (EACCES)')
    expect(store.conversionError).toBe("The path '/ledgerbooks/lore' does not exist.")
    expect(withoutKnownPaths('no /ledgerbooks/lore/a.md')).toBe(`no ${PATH_STAND_IN}`)
  })

  it('a file: its conversion and extraction errors', () => {
    const row = mapLinkFileRow({
      relativePath: 'a.pdf', fileType: 'pdf',
      conversionError: 'Input file is missing: /home/quill/a.pdf',
      extractionError: "ENOENT: no such file or directory, open '/home/quill/a.pdf'",
    })
    expect(row.conversionError).toBe(`Input file is missing: ${PATH_STAND_IN}`)
    expect(row.extractionError).toBe('no such file or directory (ENOENT)')
  })
})
