/**
 * The real characters repository over an in-memory database, for a suite that
 * asks what a character's row says. The rest of the container stays with
 * `fakeRepositories`:
 *
 *     const rows = characterRows()
 *     const repos = useFakeRepositories({ characters: rows.stubs, … })
 *     rows.add({ name: 'Ottoline', defaultImageId: LINK })
 *
 * The suite must leave `@/lib/database/manager` mocked (`jest.setup.ts` mocks
 * it): the raw queries are pointed at this database. Call `close()` after each
 * test.
 */

import path from 'path'
import { randomUUID } from 'crypto'
import type { Database as DatabaseType } from 'better-sqlite3'
import { rawQuery } from '@/lib/database/manager'
import { SQLiteCollection } from '@/lib/database/backends/sqlite/backend'
import { CharactersRepository } from '@/lib/database/repositories/characters.repository'
import { classifySchemaColumns, generateDDL } from '@/lib/database/schema-translator'
import { CharacterRowSchema } from '@/lib/schemas/types'
import type { Stubs } from './fake-repositories'

// `better-sqlite3` is mocked by name; the real driver loads by path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'))

const THEN = '2026-11-01T00:00:00.000Z'

export interface CharacterRowInput {
  name: string
  defaultImageId?: string | null
  /** The images of the per-chat avatars, or the column's own text. */
  overrides?: string[] | string
  /** A store that holds nothing: the character's vault cannot be read. */
  vaultId?: string | null
}

export function characterRows() {
  const db: DatabaseType = new Database(':memory:')
  for (const sql of generateDDL('characters', CharacterRowSchema)) db.exec(sql)
  const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns('characters', CharacterRowSchema)
  const collection = new SQLiteCollection(db, 'characters', jsonColumns, arrayColumns, booleanColumns, [], [])
  const repository = new CharactersRepository()
  jest.spyOn(repository as never, 'getCollection').mockResolvedValue(collection as never)
  jest.mocked(rawQuery).mockImplementation((async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params)) as never)

  const stubs: Record<string, unknown> = {}
  for (let proto = Object.getPrototypeOf(repository); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (!(name in stubs) && (name.startsWith('find') || name === 'update')) {
        stubs[name] = (...args: unknown[]) => (repository as unknown as Record<string, (...a: unknown[]) => unknown>)[name](...args)
      }
    }
  }

  return {
    db,
    repository,
    stubs: stubs as Stubs['characters'],
    /** Insert a character; answers its id. */
    add({ name, defaultImageId = null, overrides = [], vaultId = null }: CharacterRowInput): string {
      const id = randomUUID()
      const text = typeof overrides === 'string'
        ? overrides
        : JSON.stringify(overrides.map((imageId) => ({ chatId: randomUUID(), imageId })))
      db.prepare(
        `INSERT INTO characters (id, name, defaultImageId, avatarOverrides, characterDocumentMountPointId, partnerLinks, tags, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, '[]', '[]', ?, ?)`,
      ).run(id, name, defaultImageId, text, vaultId, THEN, THEN)
      return id
    },
    /** What a character's two picture columns hold now. */
    picturesOf(id: string): { defaultImageId: string | null; avatarOverrides: string } {
      return db.prepare('SELECT defaultImageId, avatarOverrides FROM characters WHERE id = ?').get(id) as never
    },
    /** From here on every read of the table fails, as it does on a damaged database. */
    breakReads(): void {
      db.exec('DROP TABLE characters')
    },
    close: () => { db.close() },
  }
}
