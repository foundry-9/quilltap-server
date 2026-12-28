/**
 * A document that does not say it is a Quilltap export, version 1.0, is
 * refused before anything is imported, on every way in: the preview, the run
 * (a JSON body or an upload), and a direct caller of the import service.
 */

import { getServerSession } from '@/lib/auth/session'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

jest.mock('@/lib/embedding/embedding-job-scheduler', () => ({ scheduleRefit: jest.fn() }))
jest.mock('@/lib/embedding/embedding-service', () => ({ getDefaultEmbeddingProfile: jest.fn(async () => null) }))
jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueEmbeddingGenerate: jest.fn() }))
jest.mock('@/lib/import/queue-chat-renders', () => ({ queueImportedChatRenders: jest.fn() }))
jest.mock('@/lib/system-tools/ai-import', () => ({ handleAIImportStream: jest.fn() }))
jest.mock('@/lib/system-tools/delete-data', () => ({ handleDeleteData: jest.fn(), handleDeleteDataPreview: jest.fn() }))

import { POST } from '@/server/routes/v1/system/tools/route'
import { executeImport, previewImport } from '@/lib/import/quilltap-import-service'

const TAG = { id: '11111111-1111-4111-8111-111111111111', name: 'Harbour', createdAt: '2026-05-04T10:00:00.000Z', updatedAt: '2026-05-04T10:00:00.000Z' }
const data = { tags: [TAG] }
const manifest = { format: 'quilltap-export', version: '1.0', exportType: 'tags' }
const SENTENCE = 'Invalid export file format. Expected quilltap-export v1.0 format.'

const REFUSED: Array<[string, unknown]> = [
  ['no manifest', { data }],
  ['version 2.0', { manifest: { ...manifest, version: '2.0' }, data }],
  ['another format', { manifest: { ...manifest, format: 'chara_card_v2' }, data }],
  ['a manifest that is a list', { manifest: [], data }],
  ['nothing in it', {}],
]

let repos: FakeRepositories

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' } } as never)
  repos = useFakeRepositories({
    users: { findById: async () => ({ id: 'user-1' }) as never },
    tags: { findById: async () => null, findByName: async () => null, findAll: async () => [], create: async (tag) => tag as never },
  })
})

const url = (action: string) => `http://localhost:3000/api/v1/system/tools?action=${action}`
const sendJson = (action: string, body: unknown) =>
  POST(new Request(url(action), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
const options = { conflictStrategy: 'skip' }

function upload(action: string, text: string) {
  const form = new FormData()
  form.set('file', new File([text], 'harbour.qtap'))
  form.set('options', JSON.stringify(options))
  return POST(new Request(url(action), { method: 'POST', body: form }))
}

describe.each(REFUSED)('a document with %s', (_label, exportData) => {
  it('is a 400 from the run, and nothing is imported', async () => {
    const res = await sendJson('import-execute', { exportData, options })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(SENTENCE)
    expect(repos.mocks.tags.create).not.toHaveBeenCalled()
  })

  it('is a 400 from the preview', async () => {
    const res = await sendJson('import-preview', { exportData })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(SENTENCE)
  })

  it('is refused for a caller that has no route in front of it', async () => {
    const run = { conflictStrategy: 'skip', includeMemories: false, includeRelatedEntities: false, dates: 'now' } as const
    await expect(executeImport('user-1', exportData as never, run)).rejects.toThrow(SENTENCE)
    await expect(previewImport(exportData as never)).rejects.toThrow(SENTENCE)
    expect(repos.mocks.tags.create).not.toHaveBeenCalled()
  })
})

it.each(['null', '[]', '{"data":{}}'])('an uploaded file holding %s is a 400 from the run', async (text) => {
  const res = await upload('import-execute', text)
  expect(res.status).toBe(400)
})

it('a document with the right manifest is imported', async () => {
  const res = await sendJson('import-execute', { exportData: { manifest, data }, options })
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ success: true, imported: { tags: 1 } })
  expect(repos.mocks.tags.create).toHaveBeenCalledTimes(1)
})
