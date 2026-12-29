/**
 * The two document routes never put a place on disk in an answer. Both are
 * driven here against a real folder, so the refusals and failures are the
 * filesystem's own: their messages name the path in full, and the answer must
 * not. A path the store refuses is a 400 with a plain reason; any other
 * failure is a 500 with at most the system's error code; the log has the
 * whole message.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { resolveDocEditPath } from '@/lib/doc-edit'
import { logger } from '@/lib/logger'
import { POST as routePOST } from '@/server/routes/v1/documents/route'
import {
  handleDeleteDocument,
  handleOpenDocument,
  handleReadDocument,
  handleRenameDocument,
  handleWriteDocument,
} from '@/server/routes/v1/chats/[id]/actions/documents'
import type { RequestContext } from '@/lib/api/middleware'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/api/middleware', () => ({
  createContextHandler: (handler: (req: Request, ctx: unknown) => Promise<Response>) => handler,
}))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(() => ({})) }))
jest.mock('@/lib/doc-edit', () => ({ ...jest.requireActual('@/lib/doc-edit'), resolveDocEditPath: jest.fn() }))
jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianOpenAnnouncement: jest.fn(),
  postLibrarianSaveAnnouncement: jest.fn(),
  postLibrarianRenameAnnouncement: jest.fn(),
  postLibrarianDeleteAnnouncement: jest.fn(),
  contentHiddenFromCharacters: jest.fn(() => false),
  documentHiddenFromCharacters: jest.fn(async () => false),
}))

type Verb = 'open' | 'read' | 'write' | 'rename' | 'delete'
interface Answer { status: number; error: string }

let dir: string
beforeEach(async () => {
  jest.clearAllMocks()
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-no-disk-path-'))
  await fs.writeFile(path.join(dir, 'notes.md'), 'A file.')
  await fs.mkdir(path.join(dir, 'folder.md'))
  jest.mocked(resolveDocEditPath).mockImplementation(async (_scope: unknown, rel: string) =>
    ({ absolutePath: path.join(dir, rel), scope: 'general', relativePath: rel }) as never)
})
afterEach(async () => {
  await fs.chmod(path.join(dir, 'locked'), 0o755).catch(() => undefined)
  await fs.rm(dir, { recursive: true, force: true })
})

const post = (action: string, body: unknown) =>
  new Request(`http://localhost/api/v1/documents?action=${action}`, { method: 'POST', body: JSON.stringify(body) })

const standalone = (verb: Verb, body: object): Promise<Response> =>
  (routePOST as unknown as (req: Request, ctx: unknown) => Promise<Response>)(post(`${verb}-document`, body), { repos: {} })

const CHAT_HANDLERS = {
  open: handleOpenDocument,
  read: handleReadDocument,
  write: handleWriteDocument,
  rename: handleRenameDocument,
  delete: handleDeleteDocument,
}

/** The chat route renames and deletes the document its open row names, so the row is made from the body's path. */
const inChat = (verb: Verb, body: { filePath?: string }): Promise<Response> => {
  const row = { id: 'doc-1', filePath: body.filePath, scope: 'general', mountPoint: null, displayTitle: 'A', isActive: true }
  const context = {
    repos: {
      chats: { findById: async () => ({ id: 'chat-1', participants: [], projectId: null }) },
      chatDocuments: { findActiveForChat: async () => row, findOpenForChat: async () => [row], findByChatId: async () => [row], findById: async () => row },
    },
  } as unknown as RequestContext
  // Its row says which file, and these two bodies are strict.
  const { filePath: _filePath, ...rest } = body
  const sent = verb === 'rename' || verb === 'delete' ? rest : body
  return CHAT_HANDLERS[verb](post(`${verb}-document`, sent), 'chat-1', context)
}

async function answered(response: Response): Promise<Answer> {
  const body = JSON.stringify(await response.json())
  expect(body).not.toContain(dir)
  expect(body).not.toContain(path.basename(dir))
  expect(body).not.toMatch(/\bE[A-Z]{3,}: /)
  return { status: response.status, error: JSON.parse(body).error }
}

const loggedText = () =>
  JSON.stringify([jest.mocked(logger.warn).mock.calls, jest.mocked(logger.error).mock.calls])

const diskError = (code: string, what: string) =>
  Object.assign(new Error(`${code}: ${what} '${path.join(dir, 'secret')}'`), { code })

describe.each([['the standalone route', standalone], ['the chat route', inChat]] as const)('%s', (_name, send) => {
  it.each<[Verb, object, string]>([
    ['read', { filePath: 'notes.md/deep.md' }, 'Could not read notes.md/deep.md: part of that path is a file, not a folder'],
    ['read', { filePath: 'folder.md' }, 'Could not read folder.md: that path is a folder, not a file'],
    ['write', { filePath: 'folder.md', content: 'x' }, 'Could not write folder.md: that path is a folder, not a file'],
    ['open', { targetFolder: 'notes.md' }, 'Could not open a new document: part of that path is a file, not a folder'],
  ])('%s of a path that cannot be (%o) is a 400 with a plain reason', async (verb, body, error) => {
    expect(await answered(await send(verb, body))).toEqual({ status: 400, error })
    expect(loggedText()).toMatch(/\bE[A-Z]{3,}: /)
  })

  it('rename to a name too long for the disk is a 400 with a plain reason', async () => {
    const outcome = await answered(await send('rename', { filePath: 'notes.md', newTitle: `${'n'.repeat(400)}.md` } as object))
    expect(outcome.status).toBe(400)
    expect(outcome.error).toContain('that path is too long')
    expect(await fs.readFile(path.join(dir, 'notes.md'), 'utf-8')).toBe('A file.')
  })

  it.each<[Verb, object]>([
    ['read', { filePath: 'a.md' }],
    ['write', { filePath: 'a.md', content: 'x' }],
    ['rename', { filePath: 'a.md', newTitle: 'b' }],
    ['delete', { filePath: 'a.md' }],
  ])('%s: a path that leads outside is a 400 with a plain reason', async (verb, body) => {
    jest.mocked(resolveDocEditPath).mockRejectedValueOnce(diskError('ELOOP', 'too many symbolic links encountered, lstat'))
    expect(await answered(await send(verb, body))).toMatchObject({
      status: 400,
      error: expect.stringContaining('that path goes round in a circle of links'),
    })
    expect(loggedText()).toContain(dir)
  })

  it.each<[Verb, object, string]>([
    ['open', {}, 'Failed to open document (EIO)'],
    ['read', { filePath: 'a.md' }, 'Failed to read document (EIO)'],
    ['write', { filePath: 'a.md', content: 'x' }, 'Failed to write document (EIO)'],
    ['rename', { filePath: 'a.md', newTitle: 'b' }, 'Failed to rename document (EIO)'],
    ['delete', { filePath: 'a.md' }, 'Failed to delete document (EIO)'],
  ])('%s: a failure that is not the path’s is a 500 with the code alone', async (verb, body, error) => {
    jest.mocked(resolveDocEditPath).mockRejectedValueOnce(diskError('EIO', 'i/o error, open'))
    expect(await answered(await send(verb, body))).toEqual({ status: 500, error })
    expect(loggedText()).toContain(dir)
  })

  // Root may write in any folder, so there the disk refuses nothing.
  const asUser = process.getuid?.() === 0 ? it.skip : it
  asUser.each<[Verb, object, string]>([
    ['rename', { filePath: 'locked/a.md', newTitle: 'b' }, 'Failed to rename document'],
    ['delete', { filePath: 'locked/a.md' }, 'Failed to delete document'],
  ])('%s in a folder the server may not change is a 500 with the code alone', async (verb, body, sentence) => {
    await fs.mkdir(path.join(dir, 'locked'))
    await fs.writeFile(path.join(dir, 'locked', 'a.md'), 'x')
    await fs.chmod(path.join(dir, 'locked'), 0o555)
    expect(await answered(await send(verb, body))).toEqual({ status: 500, error: `${sentence} (EACCES)` })
    expect(loggedText()).toContain(dir)
  })

  it('a failure with no system code says only what failed', async () => {
    jest.mocked(resolveDocEditPath).mockRejectedValueOnce(new Error(`Input file is missing: ${dir}/x`))
    expect(await answered(await send('read', { filePath: 'a.md' }))).toEqual({ status: 500, error: 'Failed to read document' })
  })
})
