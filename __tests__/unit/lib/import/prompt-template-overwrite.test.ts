/**
 * An import that overwrites a prompt template writes the new text onto the
 * person's own row (refactor 5.1, S11.P6). It used to delete that row and then
 * create another, so a template the schema or the database refused left
 * nothing, and a good one came back under a new id.
 *
 * On a real table: the refusals are the schema's and SQLite's own.
 */

import '../../../helpers/real-instance-mocks'

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance'
import { getRepositories } from '@/lib/repositories/factory'
import { getRawDatabase } from '@/lib/database/backends/sqlite/client'
import { importPromptTemplates } from '@/lib/import/quilltap-import/import-configuration'
import type { ImportOptions } from '@/lib/import/quilltap-import/types'
import type { PromptTemplate } from '@/lib/schemas/types'

const NAME = 'Harbor Master'

let instance: RealInstance
let mine: PromptTemplate

const repo = () => getRepositories().promptTemplates
const named = async (name: string) => (await repo().findUserCreated()).filter((row) => row.name === name)

/** The template as a file carries it, under another instance's id. */
function incoming(more: Record<string, unknown> = {}): PromptTemplate {
  return {
    id: crypto.randomUUID(),
    name: NAME,
    content: 'You keep the harbor and its log.',
    isBuiltIn: false,
    tags: [],
    createdAt: '2020-01-01T00:00:00.000Z',
    updatedAt: '2020-01-02T00:00:00.000Z',
    ...more,
  } as unknown as PromptTemplate
}

async function bringIn(file: PromptTemplate, conflictStrategy: ImportOptions['conflictStrategy'] = 'overwrite') {
  const warnings: string[] = []
  const counts = await importPromptTemplates(
    [file], { conflictStrategy, includeMemories: false, includeRelatedEntities: false }, warnings,
  )
  return { counts, warnings }
}

beforeAll(async () => {
  instance = await startRealInstance('qt-prompt-template-overwrite', { template: true })
}, 240_000)
afterAll(async () => { await instance?.stop() })

beforeEach(async () => {
  getRawDatabase()!.exec('DELETE FROM prompt_templates')
  mine = await repo().create({
    name: NAME, content: 'You keep the harbor.', description: 'My own words', category: 'COMPANION',
    modelHint: 'CLAUDE', isBuiltIn: false, tags: [],
  })
})
afterEach(() => {
  jest.restoreAllMocks()
  getRawDatabase()!.exec('DROP TRIGGER IF EXISTS refuse_insert; DROP TRIGGER IF EXISTS refuse_update')
})

describe('a template that is refused leaves the existing one as it was', () => {
  it.each([
    ['empty content', { content: '' }],
    ['no content at all', { content: undefined }],
    ['a description over the limit', { description: 'x'.repeat(501) }],
  ])('%s', async (_what, damage) => {
    const { counts, warnings } = await bringIn(incoming(damage))

    expect(await named(NAME)).toEqual([mine])
    expect(counts).toEqual({ imported: 0, skipped: 0 })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(NAME)
  })

  it('a write the database refuses', async () => {
    getRawDatabase()!.exec(`
      CREATE TRIGGER refuse_insert BEFORE INSERT ON prompt_templates BEGIN SELECT RAISE(ABORT, 'disk is full'); END;
      CREATE TRIGGER refuse_update BEFORE UPDATE ON prompt_templates BEGIN SELECT RAISE(ABORT, 'disk is full'); END;
    `)
    const { counts, warnings } = await bringIn(incoming())

    expect(await named(NAME)).toEqual([mine])
    expect(counts.imported).toBe(0)
    expect(warnings).toEqual([expect.stringContaining('disk is full')])
  })
})

describe('a good template', () => {
  it('replaces the text and keeps the id', async () => {
    const { counts, warnings } = await bringIn(incoming({ description: 'From the file' }))

    expect(await named(NAME)).toEqual([expect.objectContaining({
      id: mine.id, createdAt: mine.createdAt, content: 'You keep the harbor and its log.', description: 'From the file',
    })])
    expect(counts).toEqual({ imported: 1, skipped: 0 })
    expect(warnings).toEqual([])
  })

  it('leaves nothing of the old one where the file has nothing', async () => {
    await bringIn(incoming())

    const [row] = await named(NAME)
    expect([row.description ?? null, row.category ?? null, row.modelHint ?? null]).toEqual([null, null, null])
  })

  it('never makes the person\'s own template a built-in', async () => {
    await bringIn(incoming({ isBuiltIn: true }))
    await bringIn(incoming({ name: 'Lamplighter', isBuiltIn: true }))

    expect((await named(NAME)).map((row) => row.id)).toEqual([mine.id])
    expect(await named('Lamplighter')).toHaveLength(1)
  })

  it('is left out under skip and stands beside the old one under duplicate', async () => {
    expect((await bringIn(incoming(), 'skip')).counts).toEqual({ imported: 0, skipped: 1 })
    expect(await named(NAME)).toEqual([mine])

    expect((await bringIn(incoming(), 'duplicate')).counts).toEqual({ imported: 1, skipped: 0 })
    expect(await named(NAME)).toEqual([mine])
    expect(await named(`${NAME} (imported)`)).toHaveLength(1)
  })
})

it('does not report a template that was deleted meanwhile as overwritten', async () => {
  const find = repo().findUserCreatedByName.bind(repo())
  jest.spyOn(repo(), 'findUserCreatedByName').mockImplementationOnce(async (name) => {
    const row = await find(name)
    getRawDatabase()!.exec('DELETE FROM prompt_templates')
    return row
  })
  const { counts, warnings } = await bringIn(incoming())

  // Written or named as a failure, never neither.
  expect(counts.imported).toBe((await named(NAME)).length)
  expect(counts.imported + warnings.length).toBe(1)
})
