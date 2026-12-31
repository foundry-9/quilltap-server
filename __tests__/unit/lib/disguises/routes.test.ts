/**
 * The Disguise routes (disguises spec, "API") over the in-memory store: the
 * factory's action dispatch, strict bodies, NAME_TAKEN as a 409 with its code,
 * Copy from a Character, a GET that never provisions, the character
 * collection's `?action=reach` pool (a chat's project when only the chat is
 * named), and transfers between shelves.
 */

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn())
jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler: (handler: unknown) => handler,
  createContextHandler: (handler: unknown) => handler,
  withActionDispatch: jest.requireActual('@/lib/api/middleware/actions').withActionDispatch,
}))
jest.mock('@/lib/repositories/factory', () => require('@/__tests__/helpers/inventory-fake-store').factoryModule())
jest.mock('@/lib/mount-index/database-store', () => require('@/__tests__/helpers/inventory-fake-store').databaseStoreModule())
jest.mock('@/lib/mount-index/folder-paths', () => require('@/__tests__/helpers/inventory-fake-store').folderPathsModule())
jest.mock('@/lib/instance-settings', () => require('@/__tests__/helpers/inventory-fake-store').instanceSettingsModule())
jest.mock('@/lib/mount-index/tiered-mount-pool', () => {
  const fake = require('@/__tests__/helpers/inventory-fake-store')
  return {
    ...fake.tieredPoolModule(),
    resolveTieredMountPool: jest.fn(async (ctx: { characterId: string; projectId?: string | null }) => ({
      characterMountPointId: fake.state.characters.get(ctx.characterId)?.characterDocumentMountPointId ?? null,
      participantMountPointIds: [],
      groupMountPointIds: [],
      projectMountPointIds: ctx.projectId ? fake.state.projectMounts.get(ctx.projectId) ?? [] : [],
      globalMountPointId: fake.GENERAL_MP,
      unread: [],
    })),
  }
})
jest.mock('@/lib/mount-index/ensure-owner-store', () => ({
  ensureOwnerOfficialStore: jest.fn(async () => ({ mountPointId: 'mp-project' })),
}))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/disguises/item-images', () => {
  class ForeignDisguiseImageError extends Error {}
  return {
    ForeignDisguiseImageError,
    assertDisguiseImageChoice: jest.fn(async () => undefined),
    cleanupDisguiseImages: jest.fn(async () => undefined),
    carryDisguiseImages: jest.fn(async () => ({ fileIdMap: new Map(), pendingMove: { repoints: [] } })),
    commitMovedDisguiseImages: jest.fn(async () => undefined),
    discardMovedDisguiseImages: jest.fn(async () => undefined),
  }
})

import { addCharacter, getFakeRepos, pathsIn, resetStore, state, GENERAL_MP, PROJECT_MP } from '@/__tests__/helpers/inventory-fake-store'
import { ensureOwnerOfficialStore } from '@/lib/mount-index/ensure-owner-store'
import { createDisguiseCollectionHandlers, createDisguiseItemHandlers } from '@/lib/disguises/routes/disguise-route-factory'
import { handleDisguiseTransfer } from '@/lib/disguises/routes/transfer'
import { disguiseCollectionRoute, disguiseItemRoute } from '@/lib/api/contract/families/disguises'

type Handler = (req: Request, ctx: unknown, params: unknown) => Promise<Response>
const project = createDisguiseCollectionHandlers<{ id: string }>({ contract: disguiseCollectionRoute(), scope: 'project', paramsToId: ({ id }) => id, logTag: '[t]', logIdKey: 'projectId' }) as unknown as Record<'GET' | 'POST', Handler>
const projectItem = createDisguiseItemHandlers<{ id: string; disguiseId: string }>({ contract: disguiseItemRoute(), scope: 'project', paramsToId: ({ id }) => id, logTag: '[t]', logIdKey: 'projectId' }) as unknown as Record<'GET' | 'PUT' | 'DELETE', Handler>
const character = createDisguiseCollectionHandlers({ contract: disguiseCollectionRoute({ get: ['reach'] }), scope: 'character', paramsToId: ({ id }: { id: string }) => id, logTag: '[t]', logIdKey: 'characterId' }) as unknown as Record<'GET' | 'POST', Handler>
const general = createDisguiseCollectionHandlers<Record<string, never>>({ contract: disguiseCollectionRoute(), scope: 'general', paramsToId: () => null, logTag: '[t]', logIdKey: 'generalId' }) as unknown as Record<'GET' | 'POST', Handler>
const transfer: Handler = async (r, c) =>
  handleDisguiseTransfer(((await r.clone().json()) as { action: 'move' | 'copy' }).action)(r, c as never)

const ctx = () => {
  const repos = getFakeRepos() as unknown as Record<string, Record<string, unknown>>
  repos.chats = { findById: jest.fn(async (id: string) => state.chats.get(id) ?? null) }
  return { user: { id: 'user-1', name: 'Op' }, repos }
}
const req = (url: string, method = 'GET', body?: unknown) =>
  new Request(`http://localhost${url}`, { method, ...(body !== undefined && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) })
const json = async (res: Response) => ({ status: res.status, body: await res.json() })

beforeEach(() => {
  resetStore()
  jest.clearAllMocks()
  addCharacter('c-a', 'Agatha')
})

// The item verbs take no actions, so they no longer dispatch: the request
// wrapper (mocked away here) refuses their `?action=` from the registry, which
// __tests__/unit/lib/api/contract/unknown-action.test.ts covers.
it('answers an unknown action with 400 on every dispatching verb', async () => {
  expect((await project.GET(req('/x?action=nonsense'), ctx(), { id: 'project-1' })).status).toBe(400)
  expect((await project.POST(req('/x?action=nonsense', 'POST', {}), ctx(), { id: 'project-1' })).status).toBe(400)
})

it('creates, lists, edits, refuses a clash with NAME_TAKEN, and deletes', async () => {
  const created = await json(await project.POST(req('/x', 'POST', { name: 'Count Orlov', aliases: ['the Count'], identity: 'A count.' }), ctx(), { id: 'project-1' }))
  expect(created.status).toBe(201)
  const id = created.body.disguise.id
  expect(created.body.disguise.origin).toMatchObject({ scope: 'project', id: 'project-1' })
  expect(pathsIn(PROJECT_MP)).toEqual(['Disguises/Count Orlov.md'])

  const listed = await json(await project.GET(req('/x'), ctx(), { id: 'project-1' }))
  expect(listed.body.disguises.map((d: { id: string }) => d.id)).toEqual([id])

  const clash = await json(await project.POST(req('/x', 'POST', { name: 'count orlov' }), ctx(), { id: 'project-1' }))
  expect(clash.status).toBe(409)
  expect(clash.body.details?.code ?? clash.body.code).toBe('NAME_TAKEN')

  const edited = await json(await projectItem.PUT(req('/x', 'PUT', { age: 54 }), ctx(), { id: 'project-1', disguiseId: id }))
  expect(edited.body.disguise.age).toBe(54)

  expect((await projectItem.DELETE(req('/x', 'DELETE'), ctx(), { id: 'project-1', disguiseId: id })).status).toBe(200)
  expect(pathsIn(PROJECT_MP)).toEqual([])
})

it('refuses an unknown key in a body', async () => {
  await expect(project.POST(req('/x', 'POST', { name: 'Orlov', monocle: true }), ctx(), { id: 'project-1' })).rejects.toThrow()
})

it('a GET never provisions a store', async () => {
  state.projects = [{ id: 'project-2', name: 'Bare', officialMountPointId: null }]
  const listed = await json(await project.GET(req('/x'), ctx(), { id: 'project-2' }))
  expect(listed.body).toEqual({ mountPointId: null, disguises: [] })
  expect(ensureOwnerOfficialStore).not.toHaveBeenCalled()
})

it('copies a disguise from a character', async () => {
  const made = await json(await general.POST(req('/x?action=copy-from-character', 'POST', { characterId: 'c0000000-0000-4000-8000-000000000000' }), ctx(), {}))
  expect(made.status).toBe(404)
  addCharacter('c0000000-0000-4000-8000-000000000001', 'Agatha Two')
  const copied = await json(await general.POST(req('/x?action=copy-from-character', 'POST', { characterId: 'c0000000-0000-4000-8000-000000000001', name: 'Mrs Smith' }), ctx(), {}))
  expect(copied.status).toBe(201)
  expect(copied.body.disguise.name).toBe('Mrs Smith')
  expect(pathsIn(GENERAL_MP)).toEqual(['Disguises/Mrs Smith.md'])
})

it('answers ?action=reach with the wearer\'s pool, taking the chat\'s project when only the chat is named', async () => {
  await project.POST(req('/x', 'POST', { name: 'Mrs Smith' }), ctx(), { id: 'project-1' })
  await general.POST(req('/x', 'POST', { name: 'The Stranger' }), ctx(), {})
  await character.POST(req('/x', 'POST', { name: 'Count Orlov' }), ctx(), { id: 'c-a' })

  const without = await json(await character.GET(req('/x?action=reach'), ctx(), { id: 'c-a' }))
  expect(without.body.disguises.map((d: { name: string }) => d.name)).toEqual(['Count Orlov', 'The Stranger'])

  const chatId = 'a0000000-0000-4000-8000-000000000001'
  state.chats.set(chatId, { id: chatId, projectId: 'project-1' })
  const viaChat = await json(await character.GET(req(`/x?action=reach&chatId=${chatId}`), ctx(), { id: 'c-a' }))
  expect(viaChat.body.projectId).toBe('project-1')
  expect(viaChat.body.disguises.map((d: { name: string; origin: { scope: string }; path: string }) => [d.name, d.origin.scope, d.path])).toEqual([
    ['Count Orlov', 'character', 'Disguises/Count Orlov.md'],
    ['Mrs Smith', 'project', 'Disguises/Mrs Smith.md'],
    ['The Stranger', 'general', 'Disguises/The Stranger.md'],
  ])

  expect((await character.GET(req('/x?action=reach&projectId=not-a-uuid'), ctx(), { id: 'c-a' })).status).toBe(400)
  expect((await character.GET(req('/x?action=reach'), ctx(), { id: 'c-nobody' })).status).toBe(404)
  // Only the character collection answers it.
  expect((await general.GET(req('/x?action=reach'), ctx(), {})).status).toBe(400)
  // The shelf list itself is unaffected.
  const own = await json(await character.GET(req('/x'), ctx(), { id: 'c-a' }))
  expect(own.body.disguises.map((d: { name: string }) => d.name)).toEqual(['Count Orlov'])
})

it('moves a disguise between shelves, keeping its id; a clash refuses', async () => {
  const made = await json(await project.POST(req('/x', 'POST', { name: 'Orlov' }), ctx(), { id: 'project-1' }))
  const id = made.body.disguise.id
  const moved = await json(await transfer(req('/x', 'POST', { action: 'move', disguiseId: id, from: { scope: 'project', id: 'project-1' }, to: { scope: 'general' } }), ctx(), {}))
  expect(moved.status).toBe(200)
  expect(moved.body.disguise).toMatchObject({ id, origin: { scope: 'general' } })
  expect(pathsIn(PROJECT_MP)).toEqual([])

  await project.POST(req('/x', 'POST', { name: 'Orlov' }), ctx(), { id: 'project-1' })
  const second = (await json(await project.GET(req('/x'), ctx(), { id: 'project-1' }))).body.disguises[0].id
  const refused = await json(await transfer(req('/x', 'POST', { action: 'copy', disguiseId: second, from: { scope: 'project', id: 'project-1' }, to: { scope: 'general' } }), ctx(), {}))
  expect(refused.status).toBe(409)
})
