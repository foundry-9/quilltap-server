/**
 * How each kind of item container addresses its folders, posts to them,
 * refuses, and which cached reads a folder write refreshes.
 */

import { ITEM_FOLDER_KINDS, itemFolderRefreshKeys, itemFolderTierKey } from '@/lib/folder-browser/item-folder-requests'
import type { ItemKind } from '@/lib/folder-browser/item-kind'
import { AtlasRequestError } from '@/lib/atlas/request'
import { DisguiseRequestError } from '@/lib/disguises/request'
import { InventoryRequestError } from '@/lib/inventory/request'

const realFetch = global.fetch
let fetchMock: jest.Mock

function respond(body: unknown, status = 200) {
  fetchMock = jest.fn(async () => ({
    ok: status < 400,
    status,
    statusText: '',
    json: async () => body,
    text: async () => JSON.stringify(body),
  }))
  global.fetch = fetchMock as unknown as typeof fetch
}

afterEach(() => {
  global.fetch = realFetch
})

const PROJECT = { scope: 'project' as const, id: 'p-1' }

const KINDS = [
  {
    kind: 'wardrobe' as const,
    base: '/api/v1/projects/p-1/wardrobe',
    idsKey: 'itemIds',
    itemsKey: 'items',
    refreshed: [['wardrobe', 'folders'], ['wardrobe', 'list']],
    fallback: 'The wardrobe would not oblige',
  },
  {
    kind: 'inventory' as const,
    base: '/api/v1/projects/p-1/inventory',
    idsKey: 'itemIds',
    itemsKey: 'items',
    refreshed: [['inventory', 'list'], ['inventory', 'folders'], ['inventory', 'archetypes'], ['inventory', 'equipped']],
    fallback: 'The Inventory would not oblige',
  },
  {
    kind: 'atlas' as const,
    base: '/api/v1/projects/p-1/atlas',
    idsKey: 'entryIds',
    itemsKey: 'entries',
    refreshed: [['atlas', 'list'], ['atlas', 'folders'], ['atlas', 'overlaps']],
    fallback: 'The Atlas would not oblige',
  },
  {
    kind: 'disguises' as const,
    base: '/api/v1/projects/p-1/disguises',
    idsKey: 'disguiseIds',
    itemsKey: 'disguises',
    refreshed: [['disguises', 'list'], ['disguises', 'folders'], ['disguises', 'reach']],
    fallback: 'The disguise would not oblige',
  },
]

describe.each(KINDS)('$kind', ({ kind, base, idsKey, itemsKey, refreshed, fallback }) => {
  const descriptor = ITEM_FOLDER_KINDS[kind as ItemKind]

  it('addresses the container’s folder actions and names its body keys', () => {
    expect(descriptor.actionUrl(PROJECT, 'folders')).toBe(`${base}?action=folders`)
    expect(descriptor.actionUrl(PROJECT, 'copy-items')).toBe(`${base}?action=copy-items`)
    expect(descriptor.idsKey).toBe(idsKey)
    expect(descriptor.itemsKey).toBe(itemsKey)
    expect(descriptor.label).toBe(kind)
  })

  it('keeps each tier’s tree under its own key and refreshes the kind’s reads', () => {
    expect(descriptor.folderKey('project:p-1')).toEqual([kind, 'folders', 'project:p-1'])
    expect(itemFolderRefreshKeys(kind as ItemKind)).toEqual(refreshed)
  })

  it('posts a JSON body and hands back the answer', async () => {
    respond({ folder: { path: 'Coats' } })
    await expect(descriptor.post(`${base}?action=create-folder`, { path: 'Coats' })).resolves.toEqual({
      folder: { path: 'Coats' },
    })
    expect(fetchMock).toHaveBeenCalledWith(`${base}?action=create-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'Coats' }),
    })
  })

  it('answers an empty object for an empty answer', async () => {
    respond(null)
    await expect(descriptor.post(base, {})).resolves.toEqual({})
  })

  it('throws the server’s sentence', async () => {
    respond({ error: 'That folder is taken' }, 409)
    await expect(descriptor.post(base, {})).rejects.toThrow('That folder is taken')
  })

  it('throws its own words when the server gives none', async () => {
    respond({}, 500)
    const expected = kind === 'wardrobe' ? 'Request failed with status 500' : fallback
    await expect(descriptor.post(base, {})).rejects.toThrow(expected)
  })
})

describe('refusals keep the server’s code', () => {
  it.each([
    ['inventory' as const, InventoryRequestError],
    ['atlas' as const, AtlasRequestError],
    ['disguises' as const, DisguiseRequestError],
  ])('%s', async (kind, ErrorClass) => {
    respond({ error: 'no', details: { code: 'NAME_TAKEN' } }, 409)
    const error = await ITEM_FOLDER_KINDS[kind].post('/x', {}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ErrorClass)
    expect((error as { code: string }).code).toBe('NAME_TAKEN')
  })

  it('has words for a wardrobe refusal with no sentence', async () => {
    // A failure whose message is empty still says something.
    global.fetch = jest.fn(async () => {
      throw new Error('')
    }) as unknown as typeof fetch
    await expect(ITEM_FOLDER_KINDS.wardrobe.post('/x', {})).rejects.toThrow(/\S/)
  })
})

describe('itemFolderTierKey', () => {
  it('is the container’s scope and id, or "none"', () => {
    expect(itemFolderTierKey(PROJECT)).toBe('project:p-1')
    expect(itemFolderTierKey({ scope: 'general', id: null })).toBe('general:')
    expect(itemFolderTierKey(null)).toBe('none')
  })
})
