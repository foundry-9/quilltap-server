/**
 * A refusal answers the same wherever it escapes to (refactor 5.1, S5.P8).
 *
 * The table holds each refusal to the status, sentence, code and other keys its
 * own mapper gave it before there was one mapping. The app reads those bodies:
 * a row here changes only together with its readers.
 *
 * The fence keeps a new error class with an HTTP status on `DomainError`.
 */

import ts from 'typescript'

jest.mock('@/lib/logger', () => {
  const mock: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  mock.child = jest.fn(() => mock)
  return { logger: mock }
})
jest.unmock('@/lib/embedding/embedding-service')
jest.mock('@/lib/auth/session', () => ({ getServerSession: jest.fn(async () => ({ user: { id: 'user-1' } })) }))
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: { isReady: () => true, isPepperResolved: () => true, getStartupStop: () => null },
}))
jest.mock('@/lib/wardrobe/transfers', () => ({
  ...jest.requireActual('@/lib/wardrobe/transfers'),
  transferWardrobeItem: jest.fn(),
}))

import { logger } from '@/lib/logger'
import { createContextHandler } from '@/lib/api/middleware'
import { successResponse } from '@/lib/api/responses'
import { NoProfileToRegenerateWithError } from '@/lib/background-jobs/regenerate-all-sweep'
import { RelinkFromBackupError } from '@/lib/backup/relink-from-backup'
import { CharacterArchivedError } from '@/lib/characters/archive-guard'
import { ScenarioRefRefusedError } from '@/lib/chat/scenario-selection'
import { TextReplacementRuleConflictError } from '@/lib/database/repositories/text-replacement-rules.repository'
import { WearRefusal } from '@/lib/disguises/wear-room'
import { FrontmatterUnreadableError, readFrontmatterForWrite } from '@/lib/doc-edit/markdown-parser'
import { DomainError, NotFoundError, isDomainError, missing } from '@/lib/domain-error'
import { EmbeddingError } from '@/lib/embedding/embedding-service'
import { GlyphSvgError } from '@/lib/glyph/svg'
import { HistoryActionError } from '@/lib/history/manage'
import { ExportManifestError } from '@/lib/import/quilltap-import/manifest'
import { InventoryCapExceededError } from '@/lib/inventory/errors'
import { INVENTORY_ITEM_ERRORS } from '@/lib/inventory/routes/responses'
import { ATLAS_ITEM_ERRORS } from '@/lib/atlas/routes/responses'
import { DISGUISE_ITEM_ERRORS } from '@/lib/disguises/routes/responses'
import { DatabaseStoreError } from '@/lib/mount-index/database-store'
import { FileOpError } from '@/lib/mount-index/file-op-error'
import { FixedPathOccupiedError } from '@/lib/mount-index/fixed-path-occupied-error'
import { withItemErrors } from '@/lib/mount-index/item-folder-routes'
import { ItemMovedElsewhereError, ItemRefusal } from '@/lib/mount-index/item-refusals'
import { StoreAdminError } from '@/lib/mount-index/store-admin'
import { ScenarioConflictError, ScenarioFilenameError, ScenarioNotFoundError } from '@/lib/scenarios/location'
import { SceneCloseError } from '@/lib/scene-close/stretch'
import { StorytellerRoundError } from '@/lib/storyteller/round.service'
import { WARDROBE_ITEM_ERRORS } from '@/lib/wardrobe/routes/wardrobe-route-factory'
import { handleWardrobeTransfer } from '@/lib/wardrobe/routes/transfer'
import { transferWardrobeItem } from '@/lib/wardrobe/transfers'
import { useFakeRepositories } from '../../helpers/fake-repositories'
import { defineFence, hitAt, type FenceFile, type Hit } from '../../helpers/fence'

const request = (init?: RequestInit) => new Request('http://localhost/api/v1/things', init)

/** What the person gets when `error` escapes a route's handler. */
async function answerTo(error: unknown) {
  const response = await createContextHandler(async () => { throw error })(request())
  return { status: response.status, body: await response.json() }
}

function brokenFrontmatter(): FrontmatterUnreadableError {
  try {
    readFrontmatterForWrite('---\ntitle: Tea\nNo closing line')
  } catch (error) {
    return error as FrontmatterUnreadableError
  }
  throw new Error('the block was read')
}

beforeEach(() => {
  jest.clearAllMocks()
  useFakeRepositories({ users: { findById: async () => ({ id: 'user-1' }) as never } })
})

describe('each refusal keeps the answer its own mapper gave', () => {
  const frontmatter = brokenFrontmatter()
  const moved = new ItemMovedElsewhereError(['item-1'], 'lantern')
  const taken = new FixedPathOccupiedError('store-1', 'state.json')

  it.each<[string, Error, number, Record<string, unknown>]>([
    ['CharacterArchivedError', new CharacterArchivedError('char-1'), 409,
      { error: 'This character is archived; rehydrate it to make changes.' }],
    ['FixedPathOccupiedError', taken, 409, { error: taken.message, code: 'FIXED_PATH_OCCUPIED' }],
    ['GlyphSvgError', new GlyphSvgError('Not an SVG'), 400, { error: 'Not an SVG', details: { code: 'INVALID_SVG' } }],
    ['ItemRefusal, 409 by default', new ItemRefusal('NAME_TAKEN', 'Taken'), 409, { error: 'Taken', details: { code: 'NAME_TAKEN' } }],
    ['ItemRefusal, with details', new ItemRefusal('INVALID_SHAPE', 'Bad shape', 400, { field: 'title' }), 400,
      { error: 'Bad shape', details: { code: 'INVALID_SHAPE', field: 'title' } }],
    ['ItemMovedElsewhereError', moved, 409, { error: moved.message, details: { code: 'MOVED_ELSEWHERE', itemIds: ['item-1'] } }],
    ['InventoryRefusal', new InventoryCapExceededError('item-1', 'Lantern', 2), 409, {
      error: '"Lantern" can be carried at most 2 at a time',
      details: { code: 'CAP_EXCEEDED', itemId: 'item-1', itemName: 'Lantern', cap: 2 },
    }],
    ['FileOpError SOURCE_NOT_FOUND', new FileOpError('no', 'SOURCE_NOT_FOUND'), 404, { error: 'no', code: 'SOURCE_NOT_FOUND' }],
    ['FileOpError MOUNT_NOT_FOUND', new FileOpError('no', 'MOUNT_NOT_FOUND'), 404, { error: 'no', code: 'MOUNT_NOT_FOUND' }],
    ['FileOpError DEST_EXISTS', new FileOpError('no', 'DEST_EXISTS'), 409, { error: 'no', code: 'DEST_EXISTS' }],
    ['FileOpError CONFLICT', new FileOpError('no', 'CONFLICT'), 409, { error: 'no', code: 'CONFLICT' }],
    ['FileOpError INVALID_PATH', new FileOpError('no', 'INVALID_PATH'), 400, { error: 'no', code: 'INVALID_PATH' }],
    ['FileOpError UNSUPPORTED', new FileOpError('no', 'UNSUPPORTED'), 400, { error: 'no', code: 'UNSUPPORTED' }],
    ['FileOpError VERIFY_FAILED', new FileOpError('no', 'VERIFY_FAILED'), 500, { error: 'no', code: 'VERIFY_FAILED' }],
    ['DatabaseStoreError NOT_FOUND', new DatabaseStoreError('no', 'NOT_FOUND'), 404, { error: 'no', code: 'NOT_FOUND' }],
    ['DatabaseStoreError CONFLICT', new DatabaseStoreError('no', 'CONFLICT'), 409, { error: 'no', code: 'CONFLICT' }],
    ['DatabaseStoreError NOT_EMPTY', new DatabaseStoreError('no', 'NOT_EMPTY'), 409, { error: 'no', code: 'NOT_EMPTY' }],
    ['DatabaseStoreError INVALID', new DatabaseStoreError('no', 'INVALID'), 400, { error: 'no', code: 'INVALID' }],
    ['DatabaseStoreError UNSUPPORTED', new DatabaseStoreError('no', 'UNSUPPORTED'), 400, { error: 'no', code: 'UNSUPPORTED' }],
    ['DatabaseStoreError PATH_TAKEN', new DatabaseStoreError('no', 'PATH_TAKEN'), 500, { error: 'no', code: 'PATH_TAKEN' }],
    ['DatabaseStoreError PATH_TAKEN with no room at the path', new DatabaseStoreError('no', 'PATH_TAKEN', 'below-file'), 409, { error: 'no', code: 'PATH_TAKEN' }],
    ['StoreAdminError NOT_FOUND', new StoreAdminError('no', 'NOT_FOUND'), 404, { error: 'no', code: 'NOT_FOUND' }],
    ['StoreAdminError INVALID', new StoreAdminError('no', 'INVALID'), 400, { error: 'no', code: 'INVALID' }],
    ['StoreAdminError CONFLICT', new StoreAdminError('no', 'CONFLICT'), 409, { error: 'no', code: 'CONFLICT' }],
    ['StoreAdminError UNAVAILABLE', new StoreAdminError('no', 'UNAVAILABLE'), 409, { error: 'no', code: 'UNAVAILABLE' }],
    ['StoreAdminError INCOMPLETE', new StoreAdminError('no', 'INCOMPLETE'), 500, { error: 'no', code: 'INCOMPLETE' }],
    ['SceneCloseError', new SceneCloseError('No such chat.', 404), 404, { error: 'No such chat.' }],
    ['HistoryActionError', new HistoryActionError('Only an entry is reviewed.'), 400, { error: 'Only an entry is reviewed.' }],
    ['StorytellerRoundError', new StorytellerRoundError('That round is no longer open', 409), 409, { error: 'That round is no longer open' }],
    ['StorytellerRoundError with a code', new StorytellerRoundError('Busy', 409, 'RUN_OPEN'), 409, { error: 'Busy', code: 'RUN_OPEN' }],
    ['RelinkFromBackupError', new RelinkFromBackupError('The document-store index is not open', 503), 503,
      { error: 'The document-store index is not open', code: 'RELINK_UNAVAILABLE' }],
    ['WearRefusal', new WearRefusal('NAME_IN_ROOM', 'Taken', 409, { name: 'Mr. Finch' }), 409,
      { error: 'Taken', code: 'NAME_IN_ROOM', details: { name: 'Mr. Finch' } }],
    ['WearRefusal with no details', new WearRefusal('NO_SOURCE', 'No file'), 409, { error: 'No file', code: 'NO_SOURCE', details: {} }],
    ['EmbeddingError', new EmbeddingError('No embedding profile configured'), 400,
      { error: 'No embedding profile configured', code: 'EMBEDDING_FAILED' }],
    ['TextReplacementRuleConflictError', new TextReplacementRuleConflictError('teh', false), 409,
      { error: 'A case-insensitive rule for "teh" already exists' }],
    ['ScenarioConflictError', new ScenarioConflictError('tea.md'), 400, { error: 'A scenario named "tea.md" already exists' }],
    ['ScenarioNotFoundError', new ScenarioNotFoundError('Scenarios/tea.md'), 404, { error: 'Scenario not found' }],
    ['ScenarioFilenameError', new ScenarioFilenameError('That name is empty'), 400, { error: 'That name is empty' }],
    ['ScenarioRefRefusedError', new ScenarioRefRefusedError('a bad path'), 400, { error: 'Invalid scenarioRef: a bad path' }],
    ['FrontmatterUnreadableError', frontmatter, 409, { error: frontmatter.message }],
    ['NoProfileToRegenerateWithError', new NoProfileToRegenerateWithError(), 400,
      { error: 'No connection profiles found. Add at least one provider connection before regenerating memories.' }],
    ['ExportManifestError', new ExportManifestError(), 400,
      { error: 'Invalid export file format. Expected quilltap-export v1.0 format.' }],
  ])('%s', async (_name, error, status, body) => {
    expect(await answerTo(error)).toEqual({ status, body })
  })

  it('a refusal of a write to a store reaches the person through each item family', async () => {
    const families = { WARDROBE_ITEM_ERRORS, INVENTORY_ITEM_ERRORS, ATLAS_ITEM_ERRORS, DISGUISE_ITEM_ERRORS }
    for (const [family, kind] of Object.entries(families)) {
      for (const [error, status, code] of [
        [new FileOpError('The store is gone', 'MOUNT_NOT_FOUND'), 404, 'MOUNT_NOT_FOUND'],
        [new DatabaseStoreError('The store is being converted', 'CONFLICT'), 409, 'CONFLICT'],
      ] as const) {
        const response = await createContextHandler(withItemErrors(kind)(async () => { throw error }))(request())
        expect({ family, status: response.status, body: await response.json() }).toEqual({ family, status, body: { error: error.message, code } })
      }
    }
  })

  it('and through a wardrobe transfer', async () => {
    const send = () => createContextHandler(handleWardrobeTransfer('move'))(request({
      method: 'POST',
      body: JSON.stringify({
        itemId: '11111111-1111-4111-8111-111111111111',
        source: { scope: 'general' },
        destination: { scope: 'character', id: '22222222-2222-4222-8222-222222222222' },
      }),
    }))
    jest.mocked(transferWardrobeItem).mockRejectedValueOnce(new DatabaseStoreError('The store is being converted', 'CONFLICT'))
    const refused = await send()
    expect({ status: refused.status, body: await refused.json() })
      .toEqual({ status: 409, body: { error: 'The store is being converted', code: 'CONFLICT' } })

    jest.mocked(transferWardrobeItem).mockRejectedValueOnce(new Error('out of paper'))
    const broken = await send()
    expect({ status: broken.status, body: await broken.json() })
      .toEqual({ status: 500, body: { error: 'Failed to transfer wardrobe item' } })
  })
})

describe('DomainError', () => {
  it('answers its sentence with its status, code, details and other keys', async () => {
    const error = new DomainError('The post is late', { status: 423, code: 'POST_LATE', details: { by: 2 }, extra: { retryUrl: '/post' } })
    expect(await answerTo(error)).toEqual({
      status: 423,
      body: { error: 'The post is late', code: 'POST_LATE', details: { by: 2 }, retryUrl: '/post' },
    })
  })

  it('missing() refuses with a 404 that names what is missing', async () => {
    let thrown: unknown
    try { missing('Project') } catch (error) { thrown = error }
    expect(thrown).toBeInstanceOf(NotFoundError)
    expect(await answerTo(thrown)).toEqual({ status: 404, body: { error: 'Project not found', code: 'NOT_FOUND' } })
  })

  it('is told by its shape, whichever copy of the module made it', () => {
    const elsewhere = Object.assign(new Error('no'), { sentence: 'no', refusal: { status: 409, code: null } })
    expect(isDomainError(elsewhere)).toBe(true)
    for (const other of [null, undefined, 'no', new Error('no'), { refusal: 'no thanks' }, Object.assign(new Error('no'), { refusal: null })]) {
      expect(isDomainError(other)).toBe(false)
    }
  })

  it.each([
    [500, 'error'], [503, 'error'], [409, 'warn'], [423, 'warn'], [400, 'debug'], [404, 'debug'],
  ] as const)('a %i is logged at %s', async (status, level) => {
    await answerTo(new DomainError('no', { status, code: 'NO' }))
    for (const each of ['error', 'warn', 'debug'] as const) {
      const lines = jest.mocked(logger[each]).mock.calls.filter(([, context]) => (context as { code?: unknown } | undefined)?.code === 'NO')
      expect({ level: each, lines: lines.length }).toEqual({ level: each, lines: each === level ? 1 : 0 })
    }
  })

  it('keeps a place on disk out of the answer', async () => {
    const { body } = await answerTo(new DomainError('Could not read /Users/someone/quilltap/data/a.db', { status: 500, code: 'NO' }))
    expect(body.error).not.toContain('/Users/someone')
  })
})

// ─── The fence ───────────────────────────────────────────────────────────────

const CLIENT = ['lib/query/fetcher.ts', 'lib/wardrobe/item-images-client.ts', 'lib/mount-index/item-request.ts']

function baseOf(node: ts.ClassLikeDeclaration): string | undefined {
  return node.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression.getText()
}

function eachClass(root: ts.Node, visit: (node: ts.ClassLikeDeclaration) => void): void {
  if (ts.isClassLike(root)) visit(root)
  ts.forEachChild(root, (child) => eachClass(child, visit))
}

const isErrorClass = (base: string | undefined): boolean => base !== undefined && /(Error|Refusal)$/.test(base)

/** A type or a value that is a number, as far as the syntax says. */
const isNumeric = (type: ts.TypeNode | undefined, value: ts.Expression | undefined): boolean =>
  type ? /\bnumber\b|\b\d{3}\b|Status\b/.test(type.getText()) : value !== undefined && !ts.isStringLiteralLike(value)

/**
 * An error class that keeps a status of its own and does not extend `DomainError`
 * itself. A class below one that does hands its status up, and keeps none.
 */
function errorsWithAStatus(file: FenceFile): Hit[] {
  const hits: Hit[] = []
  eachClass(file.ast(), (node) => {
    const base = baseOf(node)
    if (!isErrorClass(base) || base === 'DomainError') return
    const isStatus = (name: ts.Node): boolean => /^(status|statusCode|httpStatus)$/.test(name.getText())
    const sets = (child: ts.Node): boolean =>
      (ts.isParameter(child) && ts.isParameterPropertyDeclaration(child, child.parent) && isStatus(child.name) && isNumeric(child.type, child.initializer)) ||
      (ts.isPropertyDeclaration(child) && isStatus(child.name) && isNumeric(child.type, child.initializer)) ||
      (ts.isBinaryExpression(child) && child.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(child.left) && child.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
        isStatus(child.left.name) && isNumeric(undefined, child.right)) ||
      (ts.forEachChild(child, (inner) => sets(inner) || undefined) ?? false)
    if (node.members.some(sets)) hits.push(hitAt(file, node.getStart(), 120))
  })
  return hits
}

defineFence({
  name: 'an error with an HTTP status is a DomainError',
  door: '`extends DomainError` (`lib/domain-error.ts`), whose status, sentence and code the one mapping answers with',
  roots: ['lib'],
  exclude: CLIENT,
  sees: ['lib/scene-close/stretch.ts', 'lib/storyteller/round.service.ts', 'lib/mount-index/item-refusals.ts'],
  find: errorsWithAStatus,
  catches: [
    'export class LateError extends Error { constructor(message: string, readonly status: 400 | 404 = 400) { super(message) } }',
    'class LateError extends Error { readonly status = 409 }',
    'class LateError extends Error { status: number; constructor() { super(); this.status = 409 } }',
    'class LateError extends TypeError { constructor() { super(); this.statusCode = 503 } }',
    'class LateError extends PostError { constructor(public status: RefusalStatus) { super() } }',
  ],
  passes: [
    'class LateError extends DomainError { constructor(readonly status: 400 | 409) { super("no", { status, code: "NO" }) } }',
    'class LateError extends ItemRefusal { constructor(status: 400 | 409) { super("LATE", "no", status) } }',
    "class LateError extends Error { readonly status = 'late' }",
    'class LateError extends Error { constructor(status: number) { super(`answered ${status}`) } }',
    'class Letter { constructor(readonly status: number) {} }',
  ],
})
