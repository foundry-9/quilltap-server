/**
 * The Run Tool form's choices, over the in-memory Inventory store and the
 * real pool: what each `inventory_*` field offers is what its tool accepts,
 * an object goes by its own words when they land on it alone and by its id
 * otherwise, the cast leaves out whoever runs the tool, and one list that
 * cannot be read costs only its own field.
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
jest.mock('@/lib/pascal/tool-gate-keys', () => require('@/__tests__/helpers/inventory-fake-store').toolGateKeysModule())
jest.mock('@/lib/mount-index/ensure-owner-store', () => ({ ensureOwnerOfficialStore: jest.fn() }))
jest.mock('@/lib/inventory/item-images', () => ({
  cleanupInventoryItemImages: jest.fn(async () => undefined),
  carryInventoryItemImages: jest.fn(async () => ({ fileIdMap: new Map(), pendingMove: [] })),
  commitMovedInventoryImages: jest.fn(async () => undefined),
  discardMovedInventoryImages: jest.fn(async () => undefined),
}))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/services/pascal/writer', () => ({ postPascalInventoryChange: jest.fn(async () => ({ id: 'm' })) }))
jest.mock('@/lib/wardrobe/outfit-change-effects', () => ({ refreshAvatarForAppearance: jest.fn(async () => undefined) }))
// The sources this suite does not exercise: their modules reach far beyond the fake store.
jest.mock('@/lib/tools/handlers/doc-edit/text-handlers', () => ({ handleListFiles: jest.fn() }))
jest.mock('@/lib/tools/handlers/doc-edit/shared', () => ({
  actingCharacterIsOpaqueToVaults: jest.fn(),
  collectPeerCharacterIdsForReads: jest.fn(),
}))
jest.mock('@/lib/tools/handlers/self-inventory/builders', () => ({ buildCarinaSection: jest.fn() }))
jest.mock('@/lib/tools/handlers/memory-edit-handler', () => ({ editableMemoryObject: jest.fn() }))
jest.mock('@/lib/photos/chat-gallery', () => ({ listChatGallery: jest.fn() }))
jest.mock('@/lib/pascal/custom-tools', () => ({ resolveCustomToolRoster: jest.fn() }))
jest.mock('@/lib/state/state-cascade', () => ({ loadGroupCandidates: jest.fn(), resolveGroupForContext: jest.fn() }))
jest.mock('@/lib/wardrobe/pool', () => ({ loadWearablePool: jest.fn() }))
jest.mock('@/lib/post-office/mailbox', () => ({ listMailbox: jest.fn(), letterFileName: (p: string) => p.replace(/^Mail\//, '') }))

import { addCharacter, getFakeRepos, resetStore, state } from '@/__tests__/helpers/inventory-fake-store'
import { equipItems } from '@/lib/inventory/equip'
import { inventoryChangeContext } from '@/lib/inventory/equip-effects'
import { resolveInventoryLocation, type InventoryLocation } from '@/lib/inventory/location'
import { createInventoryItem } from '@/lib/inventory/item-mutations'
import { listMailbox } from '@/lib/post-office/mailbox'
import { resolveToolFormChoices } from '@/lib/tools/operator-form/resolve'
import type { InventoryCreateBody } from '@/lib/schemas/inventory.types'
import type { ToolFieldChoices } from '@/lib/tools/operator-form/types'

/** The fake store's repositories, with the one extra read the cast list makes. */
function repos() {
  const fake = getFakeRepos()
  return {
    ...fake,
    characters: {
      ...fake.characters,
      findNamesByIds: async (ids: string[]) =>
        new Map(
          ids
            .map((id) => state.characters.get(id))
            .filter((c): c is NonNullable<typeof c> => !!c && !c.archivedAt)
            .map((c) => [c.id, c.name] as [string, string]),
        ),
    },
  } as never
}

const body = (fields: Partial<InventoryCreateBody>): InventoryCreateBody =>
  ({ kind: 'item', equippedByDefault: false, maxEquipped: 1, canCopy: false, isArchetype: false, parentId: null, itemIds: [], metadata: {}, ...fields }) as InventoryCreateBody

async function loc(scope: 'project' | 'character', id: string): Promise<InventoryLocation> {
  return (await resolveInventoryLocation(scope, id, getFakeRepos() as never)) as InventoryLocation
}

function addChat(id: string, seats: Array<{ characterId: string; status?: string }>) {
  state.chats.set(id, {
    id,
    projectId: 'project-1',
    participants: seats.map((seat) => ({ id: `p-${seat.characterId}`, characterId: seat.characterId, type: 'CHARACTER', status: seat.status ?? 'active' })),
  })
}

const choicesFor = async (toolName: string, characterId = 'c-viv') =>
  resolveToolFormChoices(repos(), state.chats.get('chat-1') as never, { chatId: 'chat-1', userId: 'user-1', toolName, characterId, args: {} })

const labels = (choices: ToolFieldChoices) => choices.options.map((o) => o.label)
const values = (choices: ToolFieldChoices) => choices.options.map((o) => o.value)

beforeEach(() => {
  resetStore()
  jest.clearAllMocks()
  addCharacter('c-viv', 'Vivienne')
  addCharacter('c-marcus', 'Marcus')
  addCharacter('c-old', 'Oldwyn', { archived: true })
  addChat('chat-1', [{ characterId: 'c-viv' }, { characterId: 'c-marcus' }, { characterId: 'c-old' }])
})

describe('inventory_give', () => {
  it('offers the giver\'s own single objects and everyone else at the table', async () => {
    const viv = await loc('character', 'c-viv')
    const lantern = await createInventoryItem(getFakeRepos() as never, viv, body({ name: 'lantern' }))
    await createInventoryItem(getFakeRepos() as never, viv, body({ name: 'ring', title: 'The Signet' }))
    const kit = await createInventoryItem(getFakeRepos() as never, viv, body({ kind: 'kit', name: 'field kit', itemIds: [lantern.id] }))
    await createInventoryItem(getFakeRepos() as never, await loc('project', 'project-1'), body({ name: 'brazier' }))

    const { ref, to } = await choicesFor('inventory_give')
    // No kit, nothing shared: the rule the tool itself keeps.
    expect(values(ref).sort()).toEqual(['The Signet', 'lantern'])
    expect(values(ref)).not.toContain(kit.id)
    expect(labels(ref)).not.toContain('field kit')
    expect(ref.allowCustom).toBe(false)
    // Not the giver, not an archived character.
    expect(labels(to)).toEqual(['Marcus'])
    expect(to.allowCustom).toBe(false)
  })

  it('is the other way about when another character runs it', async () => {
    await createInventoryItem(getFakeRepos() as never, await loc('character', 'c-viv'), body({ name: 'lantern' }))
    const { ref, to } = await choicesFor('inventory_give', 'c-marcus')
    expect(ref.options).toEqual([])
    expect(ref.emptyNote).toMatch(/no objects of their own/)
    expect(labels(to)).toEqual(['Vivienne'])
  })

  it('sends an id where the object\'s own words would land elsewhere', async () => {
    const viv = await loc('character', 'c-viv')
    const first = await createInventoryItem(getFakeRepos() as never, viv, body({ name: 'potion' }))
    const second = await createInventoryItem(getFakeRepos() as never, viv, body({ name: 'potion' }))
    const { ref } = await choicesFor('inventory_give')
    expect(values(ref).sort()).toEqual([first.id, second.id].sort())
    expect(labels(ref)).toEqual(['potion', 'potion'])
  })
})

describe('a receiver whose name another shares', () => {
  it.each([['inventory_give', 'to'], ['wardrobe_create', 'recipient']])('%s is sent the id, because the name is refused', async (tool, field) => {
    addCharacter('c-marcus-2', 'Marcus')
    addChat('chat-1', [{ characterId: 'c-viv' }, { characterId: 'c-marcus' }, { characterId: 'c-marcus-2' }])
    const choices = (await choicesFor(tool))[field]
    expect(labels(choices)).toEqual(['Marcus', 'Marcus'])
    expect(values(choices).sort()).toEqual(['c-marcus', 'c-marcus-2'])
  })
})

describe('equip and unequip', () => {
  it('offers what is not yet carried to take up, and what is carried to set down', async () => {
    const viv = await loc('character', 'c-viv')
    const ring = await createInventoryItem(getFakeRepos() as never, viv, body({ name: 'ring' }))
    await createInventoryItem(getFakeRepos() as never, viv, body({ name: 'compass' }))
    await createInventoryItem(getFakeRepos() as never, await loc('project', 'project-1'), body({ name: 'magic bow', isArchetype: true }))
    await equipItems(getFakeRepos() as never, state.chats.get('chat-1') as never, 'c-viv', [ring.id], inventoryChangeContext('user-1', 'operator', { announce: false }))

    // What is not carried yet, and an archetype (taken up as a new instance).
    expect(values((await choicesFor('inventory_equip')).refs).sort()).toEqual(['compass', 'magic bow'])
    const carried = (await choicesFor('inventory_unequip')).refs
    expect(values(carried)).toEqual(['ring'])
    expect(carried.options[0].detail).toBe('carried now')
  })
})

describe('whisper', () => {
  it('offers only those present to hear it', async () => {
    addCharacter('c-nell', 'Nell')
    addChat('chat-1', [{ characterId: 'c-viv' }, { characterId: 'c-marcus', status: 'absent' }, { characterId: 'c-nell', status: 'silent' }])
    expect(labels((await choicesFor('whisper')).target)).toEqual(['Nell'])
  })
})

describe('a list that cannot be read', () => {
  it('costs only its own field', async () => {
    ;(listMailbox as jest.Mock).mockRejectedValue(new Error('the postbox is jammed'))
    state.characters.get('c-viv')!.characterDocumentMountPointId = 'mp-c-viv'
    const fields = await resolveToolFormChoices(
      {
        ...(repos() as object),
        characters: {
          ...(repos() as { characters: object }).characters,
          findAllRaw: async () => Array.from(state.characters.values()).map((c) => ({ ...c, userId: 'user-1' })),
        },
      } as never,
      state.chats.get('chat-1') as never,
      { chatId: 'chat-1', userId: 'user-1', toolName: 'send_mail', characterId: 'c-viv', args: {} },
    )
    // The recipient list still arrives; the letters do not, and that field stays a text box.
    expect(fields.in_reply_to).toBeUndefined()
    expect(labels(fields.character)).toEqual(['Marcus'])
  })

  it('a tool with no listed fields answers nothing', async () => {
    expect(await choicesFor('rng')).toEqual({})
    expect(await choicesFor('some_plugin_tool')).toEqual({})
  })
})
