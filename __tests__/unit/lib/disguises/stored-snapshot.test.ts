/**
 * @jest-environment node
 *
 * A stored disguise snapshot is read tolerantly (#445): a key the schema does
 * not know is dropped rather than failing the whole snapshot (which would
 * read the seat as undisguised), while writing stays strict.
 */

import { DisguiseSnapshotSchema, StoredDisguiseSnapshotSchema } from '@/lib/schemas/disguise.types'

const SNAPSHOT = {
  disguiseId: 'd1111111-1111-4111-8111-111111111111',
  name: 'Count Orlov',
  takenAt: '2026-12-02T00:00:00.000Z',
}

describe('StoredDisguiseSnapshotSchema', () => {
  it('reads a snapshot with an unknown key, dropping the key', () => {
    const parsed = StoredDisguiseSnapshotSchema.safeParse({ ...SNAPSHOT, laterField: 'from a newer build' })
    expect(parsed.success).toBe(true)
    expect(parsed.success && 'laterField' in parsed.data).toBe(false)
    expect(parsed.success && parsed.data.name).toBe('Count Orlov')
  })

  it('still refuses a snapshot missing what a reader needs', () => {
    expect(StoredDisguiseSnapshotSchema.safeParse({ name: 'Count Orlov' }).success).toBe(false)
  })

  it('leaves the writing schema strict', () => {
    expect(DisguiseSnapshotSchema.safeParse({ ...SNAPSHOT, laterField: 'x' }).success).toBe(false)
  })
})
