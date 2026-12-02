/**
 * @jest-environment node
 *
 * The disguise file (disguises spec, "The disguise file and its family"):
 * frontmatter for the short fields, four fixed headings for the prose; the
 * heading rules, a file of plain prose, empty fields staying empty, unknown
 * keys dropped.
 */

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/repositories/factory', () => require('@/__tests__/helpers/inventory-fake-store').factoryModule())
jest.mock('@/lib/mount-index/database-store', () => require('@/__tests__/helpers/inventory-fake-store').databaseStoreModule())
jest.mock('@/lib/mount-index/folder-paths', () => require('@/__tests__/helpers/inventory-fake-store').folderPathsModule())
jest.mock('@/lib/instance-settings', () => require('@/__tests__/helpers/inventory-fake-store').instanceSettingsModule())
jest.mock('@/lib/mount-index/tiered-mount-pool', () => require('@/__tests__/helpers/inventory-fake-store').tieredPoolModule())
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))

import { GENERAL_MP, pathsIn, putDoc, resetStore, state } from '@/__tests__/helpers/inventory-fake-store'
import { logger } from '@/lib/logger'
import {
  parseDisguiseBody,
  parseDisguiseFile,
  scanDisguiseFolder,
  serializeDisguiseBody,
} from '@/lib/disguises/vault-readers'
import { createDisguiseInMount, serializeDisguiseRecord } from '@/lib/disguises/vault-writes'
import { isDisguiseDocumentPath, isUnderDisguisesFolder } from '@/lib/disguises/folders'
import type { DisguiseRecord } from '@/lib/schemas/disguise.types'

const ID = 'd1111111-1111-4111-8111-111111111111'
const STAMP = '2026-12-02T00:00:00.000Z'
const mount = { mountPointId: GENERAL_MP, scope: 'general' as const, characterId: null }

const record = (fields: Partial<DisguiseRecord> = {}): DisguiseRecord => ({
  id: ID,
  name: 'Count Orlov',
  aliases: ['the Count', 'Orlov'],
  pronouns: { subject: 'he', object: 'him', possessive: 'his' },
  age: 54,
  physicalPrompts: { headAndShoulders: 'A grey-bearded man with a monocle' },
  humanoid: true,
  outfit: ['Evening dress'],
  imageFileId: null,
  metadata: { era: 'jazz' },
  archivedAt: null,
  createdAt: STAMP,
  updatedAt: STAMP,
  identity: 'A Russian count of uncertain fortune.',
  description: 'Courtly, a little too attentive.\n\n- bows\n- kisses hands',
  physicalDescription: 'Tall, grey-bearded, a monocle on a ribbon.',
  wearerNotes: 'Roll your Rs. Never mention Minsk.',
  folder: '',
  ...fields,
})

beforeEach(() => {
  resetStore()
  jest.clearAllMocks()
})

describe('paths', () => {
  it('takes .md files under Disguises/ at any depth, never under images/', () => {
    expect(isDisguiseDocumentPath('Disguises/Count Orlov.md')).toBe(true)
    expect(isDisguiseDocumentPath('Disguises/Nobility/Russian/Count Orlov.md')).toBe(true)
    expect(isDisguiseDocumentPath('Disguises/images/abc/x.md')).toBe(false)
    expect(isDisguiseDocumentPath('Notes/Count Orlov.md')).toBe(false)
  })

  it('isUnderDisguisesFolder folds ASCII case and covers pictures', () => {
    expect(isUnderDisguisesFolder('Disguises')).toBe(true)
    expect(isUnderDisguisesFolder('disguises/images/a/b.webp')).toBe(true)
    expect(isUnderDisguisesFolder('/DISGUISES/x.md')).toBe(true)
    expect(isUnderDisguisesFolder('Notes/Disguises/x.md')).toBe(false)
    expect(isUnderDisguisesFolder('DisguisesOld/x.md')).toBe(false)
    expect(isUnderDisguisesFolder('')).toBe(false)
    expect(isUnderDisguisesFolder(null)).toBe(false)
  })
})

describe('round trip', () => {
  it('serialises frontmatter, then the four sections in fixed order', () => {
    const text = serializeDisguiseRecord(record())
    expect(text.startsWith('---\nid: ')).toBe(true)
    const order = ['## Identity', '## Description', '## Physical description', '## Notes for the wearer'].map((h) => text.indexOf(h))
    expect(order.every((i) => i > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    for (const key of ['identity:', 'description:', 'wearerNotes:', 'physicalDescription:', 'folder:']) {
      expect(text).not.toMatch(new RegExp(`^${key}`, 'm'))
    }
    const back = parseDisguiseFile({ relativePath: 'Disguises/Nobility/Count Orlov.md', content: text })
    expect(back).toMatchObject({ ...record(), folder: 'Nobility', fileStem: 'Count Orlov' })
  })

  it('omits empty sections and reads them back as empty', () => {
    const text = serializeDisguiseRecord(record({ description: null, wearerNotes: '   ' }))
    expect(text).not.toContain('## Description')
    expect(text).not.toContain('## Notes for the wearer')
    const back = parseDisguiseFile({ relativePath: 'Disguises/C.md', content: text })
    expect(back?.description).toBeNull()
    expect(back?.wearerNotes).toBeNull()
    expect(back?.identity).toBe('A Russian count of uncertain fortune.')
  })

  it('keeps empty fields empty: no pronouns, no age, no body, no prose', () => {
    const bare = record({
      aliases: [],
      pronouns: null,
      age: null,
      physicalPrompts: {},
      outfit: [],
      identity: null,
      description: null,
      physicalDescription: null,
      wearerNotes: null,
    })
    const text = serializeDisguiseRecord(bare)
    expect(text).not.toContain('## ')
    const back = parseDisguiseFile({ relativePath: 'Disguises/C.md', content: text })
    expect(back).toMatchObject({
      pronouns: null,
      age: null,
      physicalPrompts: {},
      identity: null,
      description: null,
      physicalDescription: null,
      wearerNotes: null,
    })
  })
})

describe('the body', () => {
  it('folds heading case and takes text before the first heading as the identity', () => {
    const body = 'A wandering scholar.\n\n## DESCRIPTION\n\nSoft-spoken.\n\n## physical Description\n\nThin.\n'
    expect(parseDisguiseBody(body)).toEqual({
      identity: 'A wandering scholar.',
      description: 'Soft-spoken.',
      physicalDescription: 'Thin.',
      wearerNotes: null,
    })
  })

  it('reads a file of plain prose as the identity', () => {
    const text = `---\nid: ${ID}\nname: The Stranger\n---\n\nNobody knows where she came from.\n\nShe pays in gold.\n`
    const parsed = parseDisguiseFile({ relativePath: 'Disguises/The Stranger.md', content: text })
    expect(parsed?.identity).toBe('Nobody knows where she came from.\n\nShe pays in gold.')
    expect(parsed?.description).toBeNull()
  })

  it('splits only on a line that is exactly a known heading', () => {
    const body = '## Identity\n\nA count.\n### Description\n## Descriptions\n#Description\n## Description of note\n'
    const parsed = parseDisguiseBody(body)
    expect(parsed.description).toBeNull()
    expect(parsed.identity).toContain('### Description')
    expect(parsed.identity).toContain('## Description of note')
  })

  it('joins a heading that appears twice', () => {
    expect(parseDisguiseBody('## Description\n\nOne.\n\n## Description\n\nTwo.').description).toBe('One.\n\nTwo.')
  })

  it('serialises nothing for an all-empty body', () => {
    expect(serializeDisguiseBody({ identity: null, description: '', physicalDescription: '  \n' })).toBe('')
  })
})

describe('frontmatter', () => {
  it('drops unknown keys with a warn and ignores a folder key (the path wins)', () => {
    const text = `---\nid: ${ID}\nname: Orlov\nmonocle: true\nfolder: Elsewhere\n---\nBody.\n`
    const parsed = parseDisguiseFile({ relativePath: 'Disguises/Here/O.md', content: text })
    expect(parsed).not.toBeNull()
    expect((parsed as unknown as Record<string, unknown>).monocle).toBeUndefined()
    expect(parsed?.folder).toBe('Here')
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('dropped'),
      expect.objectContaining({ keys: ['monocle'], context: 'disguises' }),
    )
  })

  it('skips a note with no id, and a file that fails validation', () => {
    expect(parseDisguiseFile({ relativePath: 'Disguises/Note.md', content: '# Just a note' })).toBeNull()
    expect(parseDisguiseFile({ relativePath: 'Disguises/Bad.md', content: `---\nid: ${ID}\nname: ''\n---\n` })).toBeNull()
  })
})

describe('the folder', () => {
  it('writes one file per disguise and leaves notes alone', async () => {
    putDoc(GENERAL_MP, 'Disguises/README.md', '# Notes on disguises')
    await createDisguiseInMount(mount, record())
    expect(pathsIn(GENERAL_MP).sort()).toEqual(['Disguises/Count Orlov.md', 'Disguises/README.md'])
    const scan = await scanDisguiseFolder(GENERAL_MP)
    expect(scan.records.map((r) => r.id)).toEqual([ID])
    expect(scan.pathById.get(ID)).toBe('Disguises/Count Orlov.md')
    expect(state.docs.get(`${GENERAL_MP}::Disguises/README.md`)).toBe('# Notes on disguises')
  })
})
