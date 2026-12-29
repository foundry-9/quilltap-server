/**
 * A request body that cannot be read is a 400, and the request does nothing.
 *
 * The table sends a body cut off on the way (`{"a":`) through each route's
 * exported handler and the real middleware. Two faults are looked for: a route
 * that takes the unreadable body for an empty one and goes ahead with its
 * defaults (every character, the wrong document), and one that answers the
 * caller's mistake as a server error.
 *
 * The repositories are the loud stand-in, so a route that goes on past the
 * body meets a method with no stub and does not answer the 400.
 *
 * The last part is the gate: no route may swallow a failed read of its body.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'

jest.mock('@/lib/auth/session')
jest.mock('@/lib/repositories/factory')
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    getPhase: () => 'ready',
    isPepperResolved: () => true,
    getPepperState: () => 'resolved',
    isLockedMode: () => false,
    getStartupStop: () => null,
  },
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  ...jest.requireActual('@/lib/background-jobs/queue-service'),
  enqueueMemoryMaintenance: jest.fn(async () => 'job-1'),
  enqueueMemoryMaintenanceForUser: jest.fn(async () => ['job-1']),
  enqueueEmbeddingReindexAll: jest.fn(async () => 'job-1'),
}))
jest.mock('@/lib/memory/repair', () => ({ repairMemoryGraph: jest.fn(async () => ({})) }))
jest.mock('@/lib/memory/index-store/backfill', () => ({
  ...jest.requireActual('@/lib/memory/index-store/backfill'),
  enqueueMissingEmbeddings: jest.fn(async () => ({ status: 'queued', enqueued: 1, remaining: 0 })),
}))
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  invalidateAllEmbeddings: jest.fn(async () => 1),
}))
jest.mock('@/lib/embedding/default-profile', () => ({
  ...jest.requireActual('@/lib/embedding/default-profile'),
  isDefaultEmbeddingProfile: jest.fn(async () => true),
}))
jest.mock('@/lib/scenarios/location', () => ({
  ...jest.requireActual('@/lib/scenarios/location'),
  resolveScenarioLocation: jest.fn(async () => ({ mountPointId: 'mp-1' })),
}))
jest.mock('@/lib/services/console-engine/engine', () => ({
  ...jest.requireActual('@/lib/services/console-engine/engine'),
  resolveConsolePinnedProfile: jest.fn(async () => ({ ok: true, profile: { id: 'profile-1' } })),
}))
// ESM-only dependencies; nothing here renders.
jest.mock('@/lib/services/markdown-renderer.service', () => ({}))
jest.mock('@/lib/backup/backup-service', () => ({ createBackup: jest.fn(async () => ({ zipPath: '/tmp/none.zip', manifest: {} })) }))
jest.mock('@/lib/backup/temporary-storage', () => ({ storeTemporaryBackup: jest.fn() }))
jest.mock('@/lib/doc-edit', () => ({ ...jest.requireActual('@/lib/doc-edit'), resolveDocEditPath: jest.fn() }))
jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianOpenAnnouncement: jest.fn(),
  postLibrarianSaveAnnouncement: jest.fn(),
  postLibrarianRenameAnnouncement: jest.fn(),
  postLibrarianDeleteAnnouncement: jest.fn(),
  contentHiddenFromCharacters: jest.fn(() => false),
  documentHiddenFromCharacters: jest.fn(async () => false),
}))

import { getServerSession } from '@/lib/auth/session'
import { createBackup } from '@/lib/backup/backup-service'
import { enqueueEmbeddingReindexAll, enqueueMemoryMaintenanceForUser } from '@/lib/background-jobs/queue-service'
import { resolveDocEditPath } from '@/lib/doc-edit'
import { invalidateAllEmbeddings } from '@/lib/embedding/embedding-service'
import { enqueueMissingEmbeddings } from '@/lib/memory/index-store/backfill'
import { repairMemoryGraph } from '@/lib/memory/repair'
import * as apiKeyItem from '@/server/routes/v1/api-keys/[id]/route'
import * as brahmaConsole from '@/server/routes/v1/brahma-console/route'
import * as calliope from '@/server/routes/v1/calliope/route'
import * as characters from '@/server/routes/v1/characters/route'
import * as characterAtlas from '@/server/routes/v1/characters/[id]/atlas/route'
import * as characterPhotos from '@/server/routes/v1/characters/[id]/photos/route'
import * as chats from '@/server/routes/v1/chats/route'
import * as chatItem from '@/server/routes/v1/chats/[id]/route'
import * as chatMessageItem from '@/server/routes/v1/chats/[id]/messages/[messageId]/route'
import * as connectionProfiles from '@/server/routes/v1/connection-profiles/route'
import * as embeddingProfileItem from '@/server/routes/v1/embedding-profiles/[id]/route'
import * as memories from '@/server/routes/v1/memories/route'
import * as blobItem from '@/server/routes/v1/mount-points/[id]/blobs/[...path]/route'
import * as blobs from '@/server/routes/v1/mount-points/[id]/blobs/route'
import * as storeFile from '@/server/routes/v1/mount-points/[id]/files/[...path]/route'
import * as folders from '@/server/routes/v1/mount-points/[id]/folders/route'
import * as plugin from '@/server/routes/v1/plugins/[name]/route'
import * as projectMounts from '@/server/routes/v1/projects/[id]/mount-points/route'
import * as scenarios from '@/server/routes/v1/scenarios/route'
import * as scenarioItem from '@/server/routes/v1/scenarios/[scenarioPath]/route'
import * as generalState from '@/server/routes/v1/settings/general-state/route'
import * as textReplacements from '@/server/routes/v1/settings/text-replacements/route'
import * as textReplacementItem from '@/server/routes/v1/settings/text-replacements/[id]/route'
import * as backup from '@/server/routes/v1/system/backup/route'
import * as tools from '@/server/routes/v1/system/tools/route'
import * as terminals from '@/server/routes/v1/terminals/route'
import * as wardrobe from '@/server/routes/v1/wardrobe/route'
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'
import { defineFence, type FenceFile, type Hit } from '../../../../helpers/fence'

type Handler = (request: Request, context: { params: Promise<Record<string, unknown>> }) => Promise<Response>
type Verb = 'POST' | 'PUT' | 'PATCH' | 'DELETE'

const CUT_OFF = '{"a":'
const ID = '11111111-1111-4111-8111-111111111111'
const row = (more: object = {}) => ({ id: ID, name: 'Ariadne', ...more }) as never

let repos: FakeRepositories

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' } } as never)
  repos = useFakeRepositories({
    users: { findById: async () => row() },
    chats: { findById: async () => row({ participants: [] }) },
    characters: { findById: async () => row() },
    projects: { findById: async () => row(), findByIdRaw: async () => row() },
    embeddingProfiles: { findById: async () => row({ provider: 'OPENAI', dimensions: 8 }) },
    connections: { findApiKeyById: async () => row({ provider: 'OPENAI', key_value: 'none' }) },
    docMountPoints: { findById: async () => row({ mountType: 'database', storeType: 'documents', enabled: true }) },
  })
})

/** Send `body` to a route as the server would. */
function send(route: object, verb: Verb, url: string, params: Record<string, unknown> = {}, body: string = CUT_OFF, contentType = 'application/json') {
  const request = new Request(`http://localhost/api/v1/${url}`, { method: verb, headers: { 'content-type': contentType }, body })
  return (route as Record<Verb, Handler>)[verb](request, { params: Promise.resolve(params) })
}

async function answerOf(response: Response) {
  return { status: response.status, error: ((await response.json()) as { error?: string }).error }
}

const NOT_JSON = { status: 400, error: 'Request body could not be parsed as JSON' }
const NOT_A_FORM = { status: 400, error: 'Request body could not be parsed as multipart form data' }

describe('L083: memory maintenance and repair', () => {
  it.each([
    ['maintain', enqueueMemoryMaintenanceForUser],
    ['repair', repairMemoryGraph],
    ['backfill-embeddings', enqueueMissingEmbeddings],
  ])('%s with an unreadable body is a 400 and does nothing', async (action, act) => {
    const response = await send(memories, 'POST', `memories?action=${action}`, {}, '{"characterId": ')
    expect(await answerOf(response)).toEqual(NOT_JSON)
    expect(act).not.toHaveBeenCalled()
  })

  it.each([
    ['maintain', enqueueMemoryMaintenanceForUser],
    ['repair', repairMemoryGraph],
    ['backfill-embeddings', enqueueMissingEmbeddings],
  ])('%s with a misspelled character is a 400 and does nothing', async (action, act) => {
    const response = await send(memories, 'POST', `memories?action=${action}`, {}, JSON.stringify({ characterID: ID }))
    expect(response.status).toBe(400)
    expect(act).not.toHaveBeenCalled()
  })

  it.each([
    ['maintain', enqueueMemoryMaintenanceForUser],
    ['repair', repairMemoryGraph],
    ['backfill-embeddings', enqueueMissingEmbeddings],
  ])('%s with no body at all still means every character', async (action, act) => {
    const response = await send(memories, 'POST', `memories?action=${action}`, {}, '')
    expect(response.status).toBe(200)
    expect(act).toHaveBeenCalledTimes(1)
  })
})

describe('L087: an unreadable body is the caller’s mistake, not a server error', () => {
  it.each<[string, object, Verb, string, Record<string, unknown>]>([
    ['the character import', characters, 'POST', 'characters?action=import', {}],
    ['the chat import', chats, 'POST', 'chats?action=import', {}],
    ['a text replacement create', textReplacements, 'POST', 'settings/text-replacements', {}],
    ['a text replacement bulk save', textReplacements, 'POST', 'settings/text-replacements?action=bulk-replace', {}],
    ['a text replacement edit', textReplacementItem, 'PATCH', `settings/text-replacements/${ID}`, { id: ID }],
    ['a scenario create', scenarios, 'POST', 'scenarios', {}],
    ['a scenario save', scenarioItem, 'PUT', 'scenarios/ball.md', { scenarioPath: 'ball.md' }],
    ['a scenario rename', scenarioItem, 'POST', 'scenarios/ball.md?action=rename', { scenarioPath: 'ball.md' }],
  ])('%s', async (_what, route, verb, url, params) => {
    expect(await answerOf(await send(route, verb, url, params))).toEqual(NOT_JSON)
  })

  it('the character import, sent a form that cannot be read', async () => {
    const response = await send(characters, 'POST', 'characters?action=import', {}, 'no parts here', 'multipart/form-data; boundary=x')
    expect(await answerOf(response)).toEqual(NOT_A_FORM)
  })

  it.each<[string, object, string]>([
    ['the character import', characters, 'characters?action=import'],
    ['the chat import', chats, 'chats?action=import'],
  ])('%s, sent JSON that is not an object', async (_what, route, url) => {
    expect((await send(route, 'POST', url, {}, 'null')).status).toBe(400)
  })
})

describe('L088: a chat’s document', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-malformed-body-'))
    await fs.writeFile(path.join(dir, 'first-opened.md'), 'Kept.')
    jest.mocked(resolveDocEditPath).mockImplementation(async (_scope: unknown, rel: string) =>
      ({ absolutePath: path.join(dir, rel), scope: 'general', relativePath: rel }) as never)
    const open = row({ id: 'doc-1', chatId: ID, filePath: 'first-opened.md', scope: 'general', mountPoint: null, displayTitle: 'First', isActive: true })
    repos.mocks.chatDocuments.findActiveForChat.mockResolvedValue(open)
    repos.mocks.chatDocuments.findOpenForChat.mockResolvedValue([])
    repos.mocks.chatDocuments.update.mockResolvedValue(open)
    repos.mocks.chatDocuments.closeDocument.mockResolvedValue(true as never)
    repos.mocks.chatDocuments.closeDocumentById.mockResolvedValue(true as never)
    repos.mocks.chats.update.mockResolvedValue(row())
  })
  afterEach(() => fs.rm(dir, { recursive: true, force: true }))

  const kept = () => fs.access(path.join(dir, 'first-opened.md')).then(() => true, () => false)

  it.each([
    ['an unreadable body', CUT_OFF],
    ['a misspelled id', '{"chatDocumentID":"doc-2"}'],
  ])('delete-document with %s is a 400 and deletes nothing', async (_what, body) => {
    const response = await send(chatItem, 'POST', `chats/${ID}?action=delete-document`, { id: ID }, body)
    expect(await kept()).toBe(true)
    expect(response.status).toBe(400)
  })

  it.each([
    ['an unreadable body', CUT_OFF],
    ['a misspelled id', '{"chatDocumentID":"doc-2"}'],
  ])('close-document with %s is a 400 and closes nothing', async (_what, body) => {
    const response = await send(chatItem, 'POST', `chats/${ID}?action=close-document`, { id: ID }, body)
    expect(repos.mocks.chatDocuments.closeDocument).not.toHaveBeenCalled()
    expect(response.status).toBe(400)
  })

  it('rename-document with a misspelled id is a 400 and renames nothing', async () => {
    const response = await send(chatItem, 'POST', `chats/${ID}?action=rename-document`, { id: ID }, '{"newTitle":"Second","chatDocumentID":"doc-2"}')
    expect(await kept()).toBe(true)
    expect(response.status).toBe(400)
  })

  it('close-document with no body still closes the earliest opened', async () => {
    const response = await send(chatItem, 'POST', `chats/${ID}?action=close-document`, { id: ID }, '')
    expect(response.status).toBe(200)
    expect(repos.mocks.chatDocuments.closeDocument).toHaveBeenCalledWith(ID)
  })
})

describe('an embedding profile’s reindex', () => {
  const reindex = (body: string) => send(embeddingProfileItem, 'POST', `embedding-profiles/${ID}?action=reindex`, { id: ID }, body)

  it.each([
    ['an unreadable body', '{"scope": "mismatched'],
    ['a misspelled scope', '{"scpoe":"mismatched-dim"}'],
    ['an unknown scope', '{"scope":"some"}'],
  ])('with %s is a 400 and re-embeds nothing', async (_what, body) => {
    expect((await reindex(body)).status).toBe(400)
    expect(invalidateAllEmbeddings).not.toHaveBeenCalled()
    expect(enqueueEmbeddingReindexAll).not.toHaveBeenCalled()
  })

  it('with no body still means all of it', async () => {
    expect((await reindex('')).status).toBe(200)
    expect(enqueueEmbeddingReindexAll).toHaveBeenCalledWith({ profileId: ID, scope: 'all' })
  })
})

describe('the other routes that took an unreadable body for an empty one', () => {
  it('a backup is not made', async () => {
    expect(await answerOf(await send(backup, 'POST', 'system/backup'))).toEqual(NOT_JSON)
    expect(createBackup).not.toHaveBeenCalled()
  })

  it('a Console chat is not opened', async () => {
    repos.mocks.chats.create.mockResolvedValue(row())
    expect(await answerOf(await send(brahmaConsole, 'POST', 'brahma-console'))).toEqual(NOT_JSON)
    expect(repos.mocks.chats.create).not.toHaveBeenCalled()
  })

  const chat = `chats/${ID}`
  const inChat = { id: ID }
  const line = { id: ID, messageId: 'message-1' }
  const file = { id: ID, path: ['a.md'] }
  it.each<[string, object, Verb, string, Record<string, unknown>]>([
    ['memories: anchor-gate-probe', memories, 'POST', 'memories?action=anchor-gate-probe', {}],
    ['memories: embeddings', memories, 'POST', 'memories?action=embeddings', {}],
    ['chat: turn-query', chatItem, 'POST', `${chat}?action=turn-query`, inChat],
    ['chat: raise-hand', chatItem, 'POST', `${chat}?action=raise-hand`, inChat],
    ['chat: disguise', chatItem, 'POST', `${chat}?action=disguise`, inChat],
    ['chat: save-image', chatItem, 'POST', `${chat}?action=save-image`, inChat],
    ['chat: rebuild-system-prompt', chatItem, 'POST', `${chat}?action=rebuild-system-prompt`, inChat],
    ['chat: retry-image-uncensored', chatItem, 'POST', `${chat}?action=retry-image-uncensored`, inChat],
    ['message: resolve-external-turn', chatMessageItem, 'POST', `${chat}/messages/message-1?action=resolve-external-turn`, line],
    ['message: save-image', chatMessageItem, 'POST', `${chat}/messages/message-1?action=save-image`, line],
    ['a character’s card lorebook', characterAtlas, 'POST', `characters/${ID}/atlas?action=import-card-lorebook`, inChat],
    ['wardrobe: optimize-image-prompts', wardrobe, 'POST', 'wardrobe?action=optimize-image-prompts', {}],
    ['a store file: PUT', storeFile, 'PUT', `mount-points/${ID}/files/a.md`, file],
    ['a store file: PATCH', storeFile, 'PATCH', `mount-points/${ID}/files/a.md`, file],
    ['a stored picture’s caption', blobItem, 'PATCH', `mount-points/${ID}/blobs/a.md`, file],
    ['a store folder', folders, 'POST', `mount-points/${ID}/folders`, inChat],
    ['a project’s linked store', projectMounts, 'DELETE', `projects/${ID}/mount-points`, inChat],
    ['Calliope', calliope, 'POST', 'calliope', {}],
    ['a plugin’s switch', plugin, 'PUT', 'plugins/lamp', { name: 'lamp' }],
    ['an API key’s test', apiKeyItem, 'POST', `api-keys/${ID}?action=test`, inChat],
    ['the job limit', tools, 'POST', 'system/tools?action=job-concurrency', {}],
  ])('%s', async (_what, route, verb, url, params) => {
    expect(await answerOf(await send(route, verb, url, params))).toEqual(NOT_JSON)
  })

  it('a character’s photo, sent a form that cannot be read', async () => {
    const response = await send(characterPhotos, 'POST', `characters/${ID}/photos`, { id: ID }, 'no parts here', 'multipart/form-data; boundary=x')
    expect(await answerOf(response)).toEqual(NOT_A_FORM)
  })
})

describe('a route whose own catch answers a server error', () => {
  it.each<[string, object, Verb, string, Record<string, unknown>]>([
    ['connection profiles: reorder', connectionProfiles, 'POST', 'connection-profiles?action=reorder', {}],
    ['chat: equip', chatItem, 'POST', `chats/${ID}?action=equip`, { id: ID }],
    ['the general state', generalState, 'PUT', 'settings/general-state', {}],
    ['a new terminal', terminals, 'POST', 'terminals', {}],
    ['an export', tools, 'POST', 'system/tools?action=export', {}],
    ['delete all data', tools, 'POST', 'system/tools?action=delete-data', {}],
    ['a character’s photo by id', characterPhotos, 'POST', `characters/${ID}/photos`, { id: ID }],
  ])('%s', async (_what, route, verb, url, params) => {
    expect(await answerOf(await send(route, verb, url, params))).toEqual(NOT_JSON)
  })

  it('a store’s upload', async () => {
    const response = await send(blobs, 'POST', `mount-points/${ID}/blobs`, { id: ID }, 'no parts here', 'multipart/form-data; boundary=x')
    expect(await answerOf(response)).toEqual(NOT_A_FORM)
  })
})

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

/** The names a route gives its request. */
const REQUEST = /^_?(req|request)$/
const READS = /^(json|formData|text|arrayBuffer|blob|bytes)$/

/**
 * The places in a file where a failed read of the request's body is dropped:
 * a `.catch(…)` or two-handed `.then(…)` on the read, or a `try` round it whose
 * `catch` neither returns nor throws, so the code goes on without the body.
 */
function swallowedBodyReads(file: FenceFile): Hit[] {
  const source = file.ast()
  const found: Hit[] = []
  const note = (node: ts.Node) =>
    found.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: node.getText() })

  const isBodyRead = (node: ts.Node): node is ts.CallExpression => {
    if (!ts.isCallExpression(node)) return false
    const callee = node.expression
    if (ts.isIdentifier(callee)) return callee.text === 'readJsonBody'
    return ts.isPropertyAccessExpression(callee) && READS.test(callee.name.text)
      && ts.isIdentifier(callee.expression) && REQUEST.test(callee.expression.text)
  }
  /** Does this block, its nested functions aside, return or throw? */
  const leaves = (node: ts.Node): boolean =>
    ts.isReturnStatement(node) || ts.isThrowStatement(node)
    || (!ts.isFunctionLike(node) && !!ts.forEachChild(node, (child) => leaves(child) || undefined))

  const visit = (node: ts.Node): void => {
    if (isBodyRead(node)) {
      let read: ts.Node = node
      while (ts.isParenthesizedExpression(read.parent) || ts.isAsExpression(read.parent)) read = read.parent
      const member = read.parent
      if (ts.isPropertyAccessExpression(member) && ts.isCallExpression(member.parent)) {
        const drops = member.name.text === 'catch' || (member.name.text === 'then' && member.parent.arguments.length > 1)
        if (drops) note(node)
      }
      for (let at: ts.Node = node; at.parent && !ts.isFunctionLike(at.parent); at = at.parent) {
        if (ts.isTryStatement(at.parent) && at.parent.tryBlock === at && at.parent.catchClause && !leaves(at.parent.catchClause.block)) note(node)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** A handler round one piece of code. */
const handler = (code: string) => `async function handler(req, request) { ${code} }`

defineFence({
  name: 'no route swallows a failed read of its body',
  door: 'req.json() or req.formData(), or with readJsonBody (lib/api/request-body.ts) where an empty body has a meaning, and let the failure reach the middleware, whose answer is a 400',
  roots: ['server', 'lib'],
  // Client code: what it reads is an answer.
  exclude: ['lib/ui'],
  sees: ['server/routes/v1/memories/route.ts', 'lib/profiles/routes/descriptors.ts'],
  find: swallowedBodyReads,
  catches: [
    handler('const b = await req.json().catch(() => ({}))'),
    handler('const b = await (request.json() as Promise<X>).catch(() => null)'),
    handler('const f = await req.formData().catch(() => null)'),
    handler("const t = await req.text().catch(() => '')"),
    handler('const b = await readJsonBody(req, {}).catch(() => ({}))'),
    handler('const b = await req.json().then((x) => x, () => ({}))'),
    handler('let b = {}; try { b = await req.json() } catch { /* empty */ }'),
    handler('let b = {}; try { b = await req.json() } catch (e) { list.map(() => { return e }) }'),
  ],
  passes: [
    handler("try { b = await req.json() } catch { return badRequest('no') }"),
    handler('const b = await req.json()'),
    handler('const b = await response.json().catch(() => ({}))'),
  ],
})
