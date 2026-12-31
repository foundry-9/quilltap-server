/**
 * The one-time vault wardrobe refresh on a database born after the cutover.
 *
 * Fresh-instance dogfood (4.14.1): the first-startup seed imports Lorian's and
 * Riya's wardrobes into their vaults, and then this task — never yet run on the
 * new database — projected the empty legacy `wardrobe_items` table over every
 * vault, deleting them. Every sample character opened its first chat with no
 * clothes. With no legacy rows at all, the refresh now marks itself done and
 * leaves the vaults alone; with rows, it projects them as before.
 *
 * And the catch-up pass (#761): a character the first pass skipped for having
 * no vault, given one since, has its rows added to that vault at the next
 * start, and only then is it recorded as projected.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

let db: any
jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn())
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: () => db }))
jest.mock('@/lib/wardrobe/vault-sync', () => ({ projectVaultWardrobe: jest.fn(async () => undefined) }))
let characters: Array<{ id: string; characterDocumentMountPointId: string | null }>
let vaultItems: Record<string, Array<{ id: string; title: string }>>
jest.mock('@/lib/wardrobe/vault-readers', () => ({
  readCharacterVaultWardrobe: jest.fn(async (mountPointId: string) => {
    const items = vaultItems[mountPointId]
    return items ? { items, duplicatePaths: new Set(), duplicates: [], pathById: new Map() } : null
  }),
}))
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({ characters: { findAllRaw: async () => characters } }),
}))

import { refreshVaultWardrobe } from '@/lib/startup/refresh-vault-wardrobe'
import { projectVaultWardrobe } from '@/lib/wardrobe/vault-sync'

let dir: string

beforeEach(() => {
  jest.clearAllMocks()
  characters = [{ id: 'lorian', characterDocumentMountPointId: 'vault-lorian' }]
  vaultItems = {}
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-wardrobe-refresh-'))
  db = new Database(path.join(dir, 'main.db'))
  db.exec(`CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT)`)
  db.exec(`CREATE TABLE "wardrobe_items" (
    "id" TEXT PRIMARY KEY, "characterId" TEXT, "title" TEXT, "description" TEXT, "types" TEXT,
    "componentItemIds" TEXT, "appropriateness" TEXT, "isDefault" INTEGER,
    "migratedFromClothingRecordId" TEXT, "archivedAt" TEXT, "createdAt" TEXT, "updatedAt" TEXT)`)
})

afterEach(() => {
  db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const flag = () =>
  (db.prepare(`SELECT "value" FROM "instance_settings" WHERE "key" = 'wardrobe_folder_migrated_v1'`).get() as
    | { value: string }
    | undefined)?.value

const projected = () => {
  const row = db
    .prepare(`SELECT "value" FROM "instance_settings" WHERE "key" = 'wardrobe_folder_projected_characters_v1'`)
    .get() as { value: string } | undefined
  return row ? (JSON.parse(row.value) as string[]) : undefined
}

function addRow(id: string, characterId: string | null, title: string) {
  db.prepare(`INSERT INTO "wardrobe_items" VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, characterId, title, null, '["top"]', '[]', null, 0, null, null,
    '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
  )
}

describe('refreshVaultWardrobe', () => {
  it('leaves the vaults alone and marks itself done when the legacy table is empty', async () => {
    const result = await refreshVaultWardrobe()
    expect(projectVaultWardrobe).not.toHaveBeenCalled()
    expect(result.refreshed).toBe(0)
    expect(flag()).toBe('true')
  })

  it('still projects legacy rows on an upgraded database', async () => {
    db.prepare(`INSERT INTO "wardrobe_items" VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'w1', 'lorian', 'Pale linen shirt', null, '["top"]', '[]', null, 1, null, null,
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
    )
    const result = await refreshVaultWardrobe()
    expect(projectVaultWardrobe).toHaveBeenCalledWith(
      'vault-lorian',
      'lorian',
      [expect.objectContaining({ id: 'w1', title: 'Pale linen shirt', isDefault: true })],
    )
    expect(result.refreshed).toBe(1)
    expect(flag()).toBe('true')
    expect(projected()).toEqual(['lorian'])
  })

  it('does not record a character it skipped for having no vault', async () => {
    characters.push({ id: 'riya', characterDocumentMountPointId: null })
    addRow('w1', 'lorian', 'Pale linen shirt')
    addRow('w2', 'riya', 'Travelling cloak')

    const result = await refreshVaultWardrobe()

    expect(result.skipped).toBe(1)
    expect(flag()).toBe('true')
    expect(projected()).toEqual(['lorian'])
  })

  it('does nothing once it has run', async () => {
    db.prepare(`INSERT INTO "instance_settings" VALUES ('wardrobe_folder_migrated_v1', 'true')`).run()
    const result = await refreshVaultWardrobe()
    expect(result.alreadyDone).toBe(true)
    expect(projectVaultWardrobe).not.toHaveBeenCalled()
  })

  describe('catch-up, once the first pass has run', () => {
    beforeEach(() => {
      db.prepare(`INSERT INTO "instance_settings" VALUES ('wardrobe_folder_migrated_v1', 'true')`).run()
      db.prepare(`INSERT INTO "instance_settings" VALUES ('wardrobe_folder_projected_characters_v1', '["lorian"]')`).run()
      addRow('w1', 'lorian', 'Pale linen shirt')
      addRow('w2', 'riya', 'Travelling cloak')
      addRow('w3', null, 'Shared scarf')
    })

    it('leaves a character alone while it still has no vault', async () => {
      characters.push({ id: 'riya', characterDocumentMountPointId: null })

      const result = await refreshVaultWardrobe()

      expect(projectVaultWardrobe).not.toHaveBeenCalled()
      expect(result).toMatchObject({ alreadyDone: true, caughtUp: 0, skipped: 1 })
      expect(projected()).toEqual(['lorian'])
    })

    it('adds the rows to a vault made since, keeping what the vault already holds, and records the character', async () => {
      characters.push({ id: 'riya', characterDocumentMountPointId: 'vault-riya' })
      vaultItems['vault-riya'] = [{ id: 'hand-made', title: 'Something added by hand' }]

      const result = await refreshVaultWardrobe()

      expect(projectVaultWardrobe).toHaveBeenCalledTimes(1)
      expect(projectVaultWardrobe).toHaveBeenCalledWith(
        'vault-riya',
        'riya',
        [expect.objectContaining({ id: 'hand-made' }), expect.objectContaining({ id: 'w2', title: 'Travelling cloak' })],
        expect.objectContaining({ duplicatePaths: expect.any(Set), pathById: expect.any(Map) }),
      )
      expect(result.caughtUp).toBe(1)
      expect(projected()).toEqual(['lorian', 'riya'])
    })

    it('records, without writing, a character whose vault already holds its rows', async () => {
      db.prepare(`DELETE FROM "instance_settings" WHERE "key" = 'wardrobe_folder_projected_characters_v1'`).run()
      characters.push({ id: 'riya', characterDocumentMountPointId: 'vault-riya' })
      vaultItems['vault-lorian'] = [{ id: 'w1', title: 'Pale linen shirt' }]
      vaultItems['vault-riya'] = [{ id: 'w2', title: 'Travelling cloak, since renamed' }]

      const result = await refreshVaultWardrobe()

      expect(projectVaultWardrobe).not.toHaveBeenCalled()
      expect(result.caughtUp).toBe(0)
      expect(projected()).toEqual(['lorian', 'riya'])
    })

    it('does not record a character whose vault write failed', async () => {
      characters.push({ id: 'riya', characterDocumentMountPointId: 'vault-riya' })
      ;(projectVaultWardrobe as jest.Mock).mockRejectedValueOnce(new Error('store offline'))

      const result = await refreshVaultWardrobe()

      expect(result.errors).toBe(1)
      expect(projected()).toEqual(['lorian'])
    })

    it('reads nothing once every owning character is recorded', async () => {
      db.prepare(`DELETE FROM "wardrobe_items" WHERE "characterId" = 'riya'`).run()

      await refreshVaultWardrobe()

      expect(projectVaultWardrobe).not.toHaveBeenCalled()
    })
  })
})
