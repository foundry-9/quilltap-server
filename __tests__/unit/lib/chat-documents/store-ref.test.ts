/**
 * A `chat_documents` row names its store by id, never by name: an open
 * document and a recent-documents entry survive a rename of the store.
 *
 * @jest-environment node
 */

jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  l.child.mockReturnValue(l)
  return { logger: l }
})
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

import {
  recordedMountPoint,
  reconcileChatDocumentStores,
  sameStoreRef,
  storeNameLookup,
  storeNameLookupOver,
} from '@/lib/chat-documents/store-ref'

const { getRepositories } = jest.requireMock('@/lib/repositories/factory')

const NOVEL = { id: 'mp-novel', name: 'Novel', formerNames: ['Novel Drafts'] }
const LORE = { id: 'mp-lore', name: 'Lore', formerNames: [] }
const STORES = [NOVEL, LORE]

interface Row {
  id: string
  chatId: string
  filePath: string
  scope: 'project' | 'document_store' | 'general'
  mountPoint: string | null
  isActive: boolean
  updatedAt: string
}

let rows: Row[]

const row = (id: string, mountPoint: string | null, extra: Partial<Row> = {}): Row => ({
  id,
  chatId: 'chat-1',
  filePath: 'ch1.md',
  scope: 'document_store',
  mountPoint,
  isActive: true,
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...extra,
})

beforeEach(() => {
  jest.clearAllMocks()
  delete process.env.QUILLTAP_JOB_CHILD
  rows = []
  getRepositories.mockReturnValue({
    docMountPoints: { findAll: jest.fn(async () => STORES) },
    chatDocuments: {
      findAll: jest.fn(async () => rows.map((r) => ({ ...r }))),
      update: jest.fn(async (id: string, data: Partial<Row>) => {
        const found = rows.find((r) => r.id === id)
        if (found) Object.assign(found, data)
        return found ?? null
      }),
      delete: jest.fn(async (id: string) => {
        rows = rows.filter((r) => r.id !== id)
        return true
      }),
    },
  })
})

describe('recordedMountPoint', () => {
  it('records the resolved store id for a document-store document, whatever the opener typed', () => {
    expect(recordedMountPoint('document_store', { mountPointId: 'mp-novel' }, 'Novel Drafts')).toBe('mp-novel')
    expect(recordedMountPoint('document_store', { mountPointId: 'mp-novel' }, 'self')).toBe('mp-novel')
  })

  it('records no store outside a document store, where the scope is the address', () => {
    expect(recordedMountPoint('project', { mountPointId: 'mp-official' })).toBeNull()
    expect(recordedMountPoint('general', null, undefined)).toBeNull()
  })

  it('records no store reference passed beside project or general scope (#403)', () => {
    expect(recordedMountPoint('project', { mountPointId: 'mp-official' }, 'self')).toBeNull()
    expect(recordedMountPoint('general', { mountPointId: 'mp-general' }, 'Novel Drafts')).toBeNull()
  })

  it('falls back to the request only when nothing resolved', () => {
    expect(recordedMountPoint('document_store', null, 'Novel')).toBe('Novel')
  })
})

describe('storeNameLookup', () => {
  it('names a store from its id, its name or a name it used to carry', () => {
    const nameOf = storeNameLookupOver(STORES)
    expect(nameOf('mp-novel')).toBe('Novel')
    expect(nameOf('novel')).toBe('Novel')
    expect(nameOf('Novel Drafts')).toBe('Novel')
  })

  it('names nothing for a reference no store answers to, or none at all', () => {
    const nameOf = storeNameLookupOver(STORES)
    expect(nameOf('Gone')).toBeNull()
    expect(nameOf(null)).toBeNull()
    expect(nameOf(undefined)).toBeNull()
  })

  it('names nothing, rather than failing, when the stores cannot be read', async () => {
    const nameOf = await storeNameLookup({
      docMountPoints: {
        findAll: async () => {
          throw new Error('degraded')
        },
      },
    } as never)
    expect(nameOf('mp-novel')).toBeNull()
  })
})

describe('sameStoreRef', () => {
  it('compares stores, not the words used for them', () => {
    expect(sameStoreRef('mp-novel', 'Novel', STORES)).toBe(true)
    expect(sameStoreRef('mp-novel', 'novel drafts', STORES)).toBe(true)
    expect(sameStoreRef('mp-novel', 'Lore', STORES)).toBe(false)
  })

  it('compares references that name no store as written', () => {
    expect(sameStoreRef('Gone', 'Gone', STORES)).toBe(true)
    expect(sameStoreRef('Gone', 'gone', STORES)).toBe(false)
    expect(sameStoreRef(null, undefined, STORES)).toBe(true)
    expect(sameStoreRef(null, 'Novel', STORES)).toBe(false)
  })
})

describe('reconcileChatDocumentStores', () => {
  it('points a row that names its store by name, or by a former name, at the id', async () => {
    rows = [
      row('by-name', 'Lore'),
      row('by-former', 'Novel Drafts', { filePath: 'ch2.md' }),
      row('by-id', 'mp-novel', { filePath: 'ch3.md' }),
    ]
    expect(await reconcileChatDocumentStores('test')).toEqual({ rewritten: 2, merged: 0 })
    expect(rows.map((r) => [r.id, r.mountPoint])).toEqual([
      ['by-name', 'mp-lore'],
      ['by-former', 'mp-novel'],
      ['by-id', 'mp-novel'],
    ])
    // Every row holds an id now: a second pass has nothing to do.
    expect(await reconcileChatDocumentStores('again')).toEqual({ rewritten: 0, merged: 0 })
  })

  it('leaves alone a row whose reference names no store, and rows outside a document store', async () => {
    rows = [row('gone', 'A Deleted Store'), row('self', 'self'), row('project', null, { scope: 'project' })]
    expect(await reconcileChatDocumentStores('test')).toEqual({ rewritten: 0, merged: 0 })
    expect(rows.map((r) => r.mountPoint)).toEqual(['A Deleted Store', 'self', null])
  })

  it("merges a chat's two rows for one document, keeping the one still open", async () => {
    rows = [
      row('closed-by-id', 'mp-novel', { isActive: false, updatedAt: '2026-11-20T00:00:00.000Z' }),
      row('open-by-name', 'Novel', { isActive: true, updatedAt: '2026-11-01T00:00:00.000Z' }),
    ]
    expect(await reconcileChatDocumentStores('test')).toEqual({ rewritten: 1, merged: 1 })
    expect(rows).toEqual([expect.objectContaining({ id: 'open-by-name', mountPoint: 'mp-novel', isActive: true })])
  })

  it('merges toward the row already under the id when it is as live and newer', async () => {
    rows = [
      row('by-id', 'mp-novel', { updatedAt: '2026-11-20T00:00:00.000Z' }),
      row('by-name', 'Novel', { updatedAt: '2026-11-01T00:00:00.000Z' }),
    ]
    expect(await reconcileChatDocumentStores('test')).toEqual({ rewritten: 0, merged: 1 })
    expect(rows.map((r) => r.id)).toEqual(['by-id'])
  })

  it('treats the same document in two chats as two documents', async () => {
    rows = [row('a', 'Novel'), row('b', 'Novel', { chatId: 'chat-2' })]
    expect(await reconcileChatDocumentStores('test')).toEqual({ rewritten: 2, merged: 0 })
    expect(rows.map((r) => r.mountPoint)).toEqual(['mp-novel', 'mp-novel'])
  })

  it('does nothing in the job child', async () => {
    rows = [row('by-name', 'Novel')]
    process.env.QUILLTAP_JOB_CHILD = '1'
    expect(await reconcileChatDocumentStores('test')).toEqual({ rewritten: 0, merged: 0 })
    expect(rows[0].mountPoint).toBe('Novel')
  })
})
