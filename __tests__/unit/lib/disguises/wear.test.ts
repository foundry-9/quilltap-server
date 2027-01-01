/**
 * Wearing a disguise (disguises spec, "Wearing"): a refresh finds the
 * disguise by its id in the wearer's reach (so a rename or a move is
 * followed), a refresh that becomes a rename keeps who is in on it, the
 * stored path is only the fallback, and `{{user}}` on the Host's card is read
 * from the whole room. A turn that opens during a wear operation waits for
 * the whole operation (#452), and an operation started during a turn waits
 * for that turn without deadlock.
 */

import { refreshDisguise, putOnDisguise, changeDisguise, takeOffDisguise, WearRefusal } from '@/lib/disguises/wear'
import { dressArrivals, followUpDisguisedArrivals } from '@/lib/disguises/arrival'
import { buildDisguiseLedger, disguiseLedgerRow, knownToOf, nextEntryIndex } from '@/lib/disguises/ledger'
import { revealMemoryRequest } from '@/lib/disguises/reveal-memories'
import { snapshotDisguise } from '@/lib/disguises/snapshot'
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'
import { lookupDisguiseRef } from '@/lib/disguises/location'
import { loadDisguisePool } from '@/lib/disguises/pool'
import { runSerialized } from '@/lib/mount-index/item-folder-ops'
import { runWithTurnControl } from '@/lib/chat/turn-control'
import { compileAllIdentityStacks } from '@/lib/services/system-prompt-compiler/compiler'
import {
  buildDisguiseSwapContent,
  postDisguiseNote,
  postHostDisguiseAnnouncement,
  queueRevealMemories,
} from '@/lib/services/host-notifications/disguise-announcements'
import { releaseHeldMail } from '@/lib/post-office/held-mail'
import { loadWearablePool } from '@/lib/wardrobe/pool'
import { commitFitting, composeFittingFromRefs } from '@/lib/wardrobe/fitting'
import { rollbackWardrobe } from '@/lib/wardrobe/history/rollback'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'
import type { DisguiseRecord } from '@/lib/schemas/disguise.types'
import { setChatAvatar } from '@/lib/chat/chat-avatar'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/disguises/ledger-loader', () => ({ loadDisguiseLedger: jest.fn() }))
jest.mock('@/lib/disguises/location', () => ({ lookupDisguiseRef: jest.fn() }))
jest.mock('@/lib/disguises/pool', () => ({ loadDisguisePool: jest.fn() }))
jest.mock('@/lib/mount-index/item-folder-ops', () => ({ runSerialized: jest.fn() }))
// turn-control is real: a wear operation is a room change that turns wait on (#452).
jest.mock('@/lib/chat/chat-avatar', () => ({ setChatAvatar: jest.fn() }))
jest.mock('@/lib/services/system-prompt-compiler/compiler', () => ({ compileAllIdentityStacks: jest.fn() }))
jest.mock('@/lib/services/host-notifications/disguise-announcements', () => ({
  buildDisguiseRevealContent: jest.fn(),
  buildDisguiseSwapContent: jest.fn(),
  buildLetInNote: jest.fn(),
  buildWearerNote: jest.fn(),
  postDisguiseNote: jest.fn(),
  postHostDisguiseAnnouncement: jest.fn(),
  queueRevealMemories: jest.fn(),
}))
jest.mock('@/lib/wardrobe/pool', () => ({ loadWearablePool: jest.fn() }))
jest.mock('@/lib/wardrobe/fitting', () => ({ commitFitting: jest.fn(), composeFittingFromRefs: jest.fn() }))
jest.mock('@/lib/wardrobe/outfit-change-effects', () => ({ notifyWardrobeChanged: jest.fn(), refreshAvatarForAppearance: jest.fn() }))
jest.mock('@/lib/wardrobe/history/rollback', () => ({ rollbackWardrobe: jest.fn() }))
jest.mock('@/lib/wardrobe/history/operator-provenance', () => ({ operatorWardrobeProvenance: jest.fn() }))
jest.mock('@/lib/post-office/held-mail', () => ({ releaseHeldMail: jest.fn() }))
jest.mock('@/lib/chat/opening/arrival', () => ({ announceOpeningOutfit: jest.fn() }))
jest.mock('@/lib/mount-index/reach', () => ({ resolveProjectMountPointIds: jest.fn() }))

const CHAT = 'a0000000-0000-4000-8000-000000000001'
const ORLOV = 'd0000000-0000-4000-8000-000000000001'
const STRANGER = 'd0000000-0000-4000-8000-000000000002'
const GENERAL = 'mp-general'

const characters = {
  'c-ai': { id: 'c-ai', name: 'Agatha', aliases: [] },
  'c-b': { id: 'c-b', name: 'Bertie', aliases: [] },
  'c-op': { id: 'c-op', name: 'Olive', aliases: [] },
} as Record<string, Record<string, unknown>>

const seat = (id: string, characterId: string, controlledBy: 'llm' | 'user') => ({
  id,
  type: 'CHARACTER' as const,
  characterId,
  controlledBy,
  status: 'active' as const,
  isActive: true,
  hasHistoryAccess: false,
  displayOrder: Object.keys(characters).indexOf(characterId),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

const chat = {
  id: CHAT,
  projectId: null,
  chatType: 'salon',
  participants: [seat('p-ai', 'c-ai', 'llm'), seat('p-b', 'c-b', 'llm'), seat('p-op', 'c-op', 'user')],
}

const record = (id: string, name: string, extra: Partial<DisguiseRecord> = {}) =>
  ({ id, name, aliases: [], outfit: [], physicalPrompts: {}, humanoid: true, imageFileId: null, archivedAt: null, ...extra }) as unknown as DisguiseRecord

/** Files on the shelf by `mountPointId:path`. */
let files: Map<string, DisguiseRecord>
let ledgerRows: ChatDisguiseTimelineRow[]

const recordRow = jest.fn()
let fake: FakeRepositories

function file(path: string, rec: DisguiseRecord, mountPointId = GENERAL) {
  files.set(`${mountPointId}:${path}`, rec)
}

/** The pool holds every live file on the shelf. */
function poolFromFiles() {
  return {
    disguises: [...files.entries()]
      .filter(([, r]) => !r.archivedAt)
      .map(([key, r]) => {
        const [mountPointId, path] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)]
        return { ...r, origin: { scope: 'general', id: null, name: 'Quilltap General' }, mountPointId, path }
      }),
    unread: [],
  }
}

/** Seat `participantId` wearing Count Orlov, taken from `Disguises/Count Orlov.md`, with `knownTo`. */
function wearing(participantId: string, knownTo: ChatDisguiseTimelineRow['knownTo'] = []) {
  const snapshot = snapshotDisguise(record(ORLOV, 'Count Orlov'), { mountPointId: GENERAL, path: 'Disguises/Count Orlov.md', bodySha256: 'x' })
  const characterId = chat.participants.find((p) => p.id === participantId)!.characterId
  ledgerRows.push({
    ...disguiseLedgerRow(
      { chatId: CHAT, participantId, characterId, source: 'operator', effectiveAt: '2026-12-01T10:00:00.000Z' },
      { kind: 'on', snapshot, announcement: 'none', knownTo, outfitEntryBefore: null },
    ),
    id: 'r0000000-0000-4000-8000-000000000001',
    entryIndex: nextEntryIndex(ledgerRows, participantId),
    createdAt: '2026-12-01T10:00:00.000Z',
  } as ChatDisguiseTimelineRow)
}

beforeEach(() => {
  jest.clearAllMocks()
  files = new Map()
  ledgerRows = []
  recordRow.mockImplementation(async (row) => ({ ...row, id: 'r-new', entryIndex: 1, createdAt: row.effectiveAt }))
  fake = useFakeRepositories({
    chats: { findById: async () => chat as never },
    backgroundJobs: { findWorkingForChat: async () => [] },
    characters: {
      findById: async (id) => (characters[id] ?? null) as never,
      findByIdRaw: async (id) => (characters[id] ?? null) as never,
      findByIds: async (ids) => ids.map((id) => characters[id]).filter(Boolean) as never,
      findAll: async () => Object.values(characters) as never,
    },
    disguiseTimeline: { record: recordRow },
    wardrobeHistory: { findEntries: async () => [] },
    avatarTimeline: { findByChatId: async () => [] },
  })
  jest.mocked(loadDisguiseLedger).mockImplementation(async () => buildDisguiseLedger(ledgerRows))
  jest.mocked(loadDisguisePool).mockImplementation(async () => poolFromFiles() as never)
  jest.mocked(lookupDisguiseRef).mockImplementation(async (ref) => {
    const rec = files.get(`${ref.mountPointId}:${ref.path}`)
    if (!rec) return { status: 'missing', mountPointId: ref.mountPointId, path: ref.path }
    return { status: 'ok', record: rec, origin: null, location: null, mountPointId: ref.mountPointId, path: ref.path, bodySha256: 'y' }
  })
  jest.mocked(runSerialized).mockImplementation((_key: string, fn: () => Promise<unknown>) => fn() as never)
  jest.mocked(postHostDisguiseAnnouncement).mockResolvedValue({ id: 'host-1' } as never)
  jest.mocked(buildDisguiseSwapContent).mockReturnValue({} as never)
  jest.mocked(releaseHeldMail).mockResolvedValue(0)
})

const base = { userId: 'user-1', chatId: CHAT }

describe('refreshDisguise', () => {
  it('follows a rename by the disguise\'s id: a change to the new name that keeps who is in on it', async () => {
    wearing('p-ai', ['p-b'])
    file('Disguises/Baron Orlov.md', record(ORLOV, 'Baron Orlov'))

    await refreshDisguise({ ...base, participantId: 'p-ai' })

    expect(lookupDisguiseRef).toHaveBeenCalledWith({ mountPointId: GENERAL, path: 'Disguises/Baron Orlov.md' }, expect.anything(), SINGLE_USER_ID)
    expect(recordRow).toHaveBeenCalledTimes(1)
    expect(recordRow.mock.calls[0][0]).toMatchObject({
      kind: 'on',
      disguiseId: ORLOV,
      disguiseName: 'Baron Orlov',
      announcement: 'none',
      knownTo: ['p-b'],
      sourceMountPointId: GENERAL,
      sourcePath: 'Disguises/Baron Orlov.md',
    })
    // Bertie already knew: no let-in note, no fresh reveal memory.
    expect(postDisguiseNote).not.toHaveBeenCalledWith(CHAT, expect.anything(), ['p-b'])
    expect(queueRevealMemories).not.toHaveBeenCalled()
  })

  it('keeps "everyone" in on it through a rename', async () => {
    wearing('p-ai', 'everyone')
    file('Disguises/Baron Orlov.md', record(ORLOV, 'Baron Orlov'))
    await refreshDisguise({ ...base, participantId: 'p-ai' })
    expect(recordRow.mock.calls[0][0]).toMatchObject({ kind: 'on', knownTo: 'everyone' })
  })

  it('follows a move into a folder: a refresh row from the new file', async () => {
    wearing('p-ai')
    file('Disguises/Nobility/Count Orlov.md', record(ORLOV, 'Count Orlov', { identity: 'A count, lately.' }))

    await refreshDisguise({ ...base, participantId: 'p-ai' })

    expect(recordRow).toHaveBeenCalledTimes(1)
    expect(recordRow.mock.calls[0][0]).toMatchObject({
      kind: 'refresh',
      disguiseId: ORLOV,
      sourcePath: 'Disguises/Nobility/Count Orlov.md',
      snapshot: expect.objectContaining({ identity: 'A count, lately.' }),
    })
  })

  it('prefers the copy in the snapshot\'s own store when the id is on two shelves', async () => {
    wearing('p-ai')
    file('Disguises/Count Orlov.md', record(ORLOV, 'Count Orlov', { identity: 'elsewhere' }), 'mp-other')
    file('Disguises/Count Orlov.md', record(ORLOV, 'Count Orlov', { identity: 'home' }))
    await refreshDisguise({ ...base, participantId: 'p-ai' })
    expect(recordRow.mock.calls[0][0]).toMatchObject({ kind: 'refresh', sourceMountPointId: GENERAL, snapshot: expect.objectContaining({ identity: 'home' }) })
  })

  it('falls back to the stored path when the id is out of reach (an archived disguise is refused as archived)', async () => {
    wearing('p-ai')
    file('Disguises/Count Orlov.md', record(ORLOV, 'Count Orlov', { archivedAt: '2026-12-02T00:00:00.000Z' }))

    await expect(refreshDisguise({ ...base, participantId: 'p-ai' })).rejects.toMatchObject({ code: 'DISGUISE_ARCHIVED' })
    expect(lookupDisguiseRef).toHaveBeenCalledWith({ mountPointId: GENERAL, path: 'Disguises/Count Orlov.md' }, expect.anything(), SINGLE_USER_ID)
    expect(recordRow).not.toHaveBeenCalled()
  })

  it('never takes a different disguise saved at the old path', async () => {
    wearing('p-ai')
    file('Disguises/Count Orlov.md', record(STRANGER, 'Count Orlov'))

    const refused = await refreshDisguise({ ...base, participantId: 'p-ai' }).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(WearRefusal)
    expect(refused).toMatchObject({ code: 'DISGUISE_NOT_FOUND', status: 404 })
    expect(recordRow).not.toHaveBeenCalled()
  })
})

describe('{{user}} on the Host\'s card', () => {
  it('names the operator\'s undisguised character when another seat changes face', async () => {
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))

    await putOnDisguise({ ...base, participantId: 'p-ai', disguise: { mountPointId: GENERAL, path: 'Disguises/The Stranger.md' } })

    expect(buildDisguiseSwapContent).toHaveBeenCalledWith('Agatha', expect.anything(), 'Olive')
    // Not the operator's seat: no stack is recompiled.
    expect(compileAllIdentityStacks).not.toHaveBeenCalled()
  })

  it('follows the operator\'s seat into its disguise, and recompiles every stack', async () => {
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))

    await putOnDisguise({ ...base, participantId: 'p-op', disguise: { mountPointId: GENERAL, path: 'Disguises/The Stranger.md' } })

    expect(buildDisguiseSwapContent).toHaveBeenCalledWith('Olive', expect.anything(), 'The Stranger')
    expect(compileAllIdentityStacks).toHaveBeenCalledTimes(1)
  })
})

describe('those who learn the truth remember it (L308)', () => {
  it('a take-off before everyone hands the memory of the disguise that came off to the queue', async () => {
    wearing('p-ai', ['p-b'])
    await takeOffDisguise({ ...base, participantId: 'p-ai', announce: 'reveal' })
    // Bertie knew already; the operator's seat is left out where the request is made.
    expect(queueRevealMemories).toHaveBeenCalledTimes(1)
    expect(queueRevealMemories).toHaveBeenCalledWith({
      chatId: CHAT,
      wearerId: 'c-ai',
      wearerName: 'Agatha',
      disguiseName: 'Count Orlov',
      metAt: '2026-12-01T10:00:00.000Z',
      learners: [{ characterId: 'c-op', controlledBy: 'user' }],
    })
  })

  it('names each character that forms the memory once, and never the wearer or the operator\'s seat', () => {
    const input = { chatId: CHAT, wearerId: 'c-ai', wearerName: 'Agatha', disguiseName: 'Count Orlov', metAt: '1970-01-01T00:00:00.000Z' }
    const learners = [
      { characterId: 'c-b', controlledBy: 'llm' }, { characterId: 'c-b', controlledBy: 'llm' },
      { characterId: 'c-ai', controlledBy: 'llm' }, { characterId: 'c-op', controlledBy: 'user' },
    ]
    expect(revealMemoryRequest({ ...input, learners })).toEqual({
      chatId: CHAT, wearerId: 'c-ai', text: 'Count Orlov was Agatha in disguise.', learnerIds: ['c-b'],
    })
    expect(revealMemoryRequest({ ...input, learners: learners.slice(2) })).toBeNull()
  })
})

describe('changing between disguises: Change back goes to the wearer\'s own clothes', () => {
  const REF_A = { mountPointId: GENERAL, path: 'Disguises/A.md' }
  const REF_B = { mountPointId: GENERAL, path: 'Disguises/B.md' }
  const A = 'd0000000-0000-4000-8000-0000000000aa'
  const B = 'd0000000-0000-4000-8000-0000000000bb'
  let history: Array<{ entryIndex: number; isCurrent: boolean }>

  beforeEach(() => {
    // The wearer's own clothes are entry 3; each fitting committed adds an entry and becomes current.
    history = [{ entryIndex: 3, isCurrent: true }]
    fake.mocks.wardrobeHistory.findEntries.mockImplementation(async () => history as never)
    jest.mocked(loadWearablePool).mockResolvedValue({} as never)
    jest.mocked(composeFittingFromRefs).mockReturnValue({ slots: {}, skipped: [] } as never)
    jest.mocked(commitFitting).mockImplementation((async () => {
      history = [...history.map((e) => ({ ...e, isCurrent: false })), { entryIndex: history.length + 3, isCurrent: true }]
      return { ok: true }
    }) as never)
    jest.mocked(rollbackWardrobe).mockResolvedValue({ ok: true } as never)
    // The ledger grows as rows are recorded.
    recordRow.mockImplementation(async (row) => {
      const written = { ...row, id: `r-${ledgerRows.length}`, entryIndex: nextEntryIndex(ledgerRows, row.participantId), createdAt: row.effectiveAt }
      ledgerRows.push(written)
      return written
    })
    file('Disguises/A.md', record(A, 'Disguise A'))
    file('Disguises/B.md', record(B, 'Disguise B'))
  })

  const rollbackTarget = () => jest.mocked(rollbackWardrobe).mock.calls.map((c) => c[1].index)

  it('A with an outfit, then B with an outfit: taking B off returns to the entry from before A', async () => {
    file('Disguises/A.md', record(A, 'Disguise A', { outfit: ['Cloak'] }))
    file('Disguises/B.md', record(B, 'Disguise B', { outfit: ['Coat'] }))

    await putOnDisguise({ ...base, participantId: 'p-ai', disguise: REF_A })
    await changeDisguise({ ...base, participantId: 'p-ai', disguise: REF_B })
    await takeOffDisguise({ ...base, participantId: 'p-ai' })

    expect(rollbackTarget()).toEqual([3])
  })

  it('A without an outfit, then B with an outfit: B records the entry current at the change', async () => {
    file('Disguises/B.md', record(B, 'Disguise B', { outfit: ['Coat'] }))

    await putOnDisguise({ ...base, participantId: 'p-ai', disguise: REF_A })
    await changeDisguise({ ...base, participantId: 'p-ai', disguise: REF_B })
    expect(ledgerRows.filter((r) => r.kind === 'on').map((r) => r.outfitEntryBefore)).toEqual([null, 3])

    await takeOffDisguise({ ...base, participantId: 'p-ai' })
    expect(rollbackTarget()).toEqual([3])
  })

  it('A with an outfit, then B without one: the original entry is still carried', async () => {
    file('Disguises/A.md', record(A, 'Disguise A', { outfit: ['Cloak'] }))

    await putOnDisguise({ ...base, participantId: 'p-ai', disguise: REF_A })
    await changeDisguise({ ...base, participantId: 'p-ai', disguise: REF_B })
    await takeOffDisguise({ ...base, participantId: 'p-ai' })

    expect(rollbackTarget()).toEqual([3])
  })
})

describe('an arrival goes through the same resolver', () => {
  const arriving = (participantId: string, path: string) => {
    const participant = chat.participants.find((p) => p.id === participantId)!
    return {
      characterId: participant.characterId,
      participantId: participant.id,
      selection: { mode: 'chosen', disguise: { mountPointId: GENERAL, path }, inOnIt: 'everyone' } as never,
    }
  }

  it('builds an arrival row from the baseline at casting, and writes nothing', async () => {
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))
    const repos = fake.container
    const result = await dressArrivals(repos, chat, [
      arriving('p-ai', 'Disguises/The Stranger.md'),
    ], { source: 'chat-start', ledger: buildDisguiseLedger([]) })

    expect(recordRow).not.toHaveBeenCalled()
    expect(result.rows.get('p-ai')).toMatchObject({
      kind: 'on',
      announcement: 'arrival',
      knownTo: 'everyone',
      entryIndex: 0,
      effectiveAt: '1970-01-01T00:00:00.000Z',
      sourcePath: 'Disguises/The Stranger.md',
    })
    expect(result.ledger.currentWearing('p-ai')?.snapshot.name).toBe('The Stranger')
  })

  it('refuses a disguise that is not there, and one that is not named', async () => {
    const opts = { source: 'chat-start' as const, ledger: buildDisguiseLedger([]) }
    await expect(dressArrivals(fake.container, chat, [arriving('p-b', 'Disguises/Nobody.md')], opts)).rejects.toMatchObject({ code: 'DISGUISE_NOT_FOUND' })
    const unnamed = { ...arriving('p-b', ''), selection: { mode: 'chosen' } as never }
    await expect(dressArrivals(fake.container, chat, [unnamed], opts)).rejects.toMatchObject({ code: 'DISGUISE_NOT_FOUND' })
  })

  it('follows each arriving wearer up: the private note, the company\'s memories, then held mail', async () => {
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))
    const repos = fake.container
    const result = await dressArrivals(repos, chat, [
      arriving('p-ai', 'Disguises/The Stranger.md'),
    ], { source: 'chat-start', ledger: buildDisguiseLedger([]) })
    await followUpDisguisedArrivals(repos, chat, result.rows)

    expect(postDisguiseNote).toHaveBeenCalledWith(CHAT, undefined, ['p-ai'])
    expect(queueRevealMemories).toHaveBeenCalledWith(expect.objectContaining({
      wearerId: 'c-ai',
      wearerName: 'Agatha',
      disguiseName: 'The Stranger',
      metAt: '1970-01-01T00:00:00.000Z',
      learners: [
        { characterId: 'c-b', controlledBy: 'llm' },
        { characterId: 'c-op', controlledBy: 'user' },
      ],
    }))
    expect(releaseHeldMail).toHaveBeenCalledWith(STRANGER, expect.objectContaining({ id: 'c-ai' }))
  })

  it('admits no memories when the company is not told', async () => {
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))
    const repos = fake.container
    const quiet = { ...arriving('p-ai', 'Disguises/The Stranger.md'), selection: { mode: 'chosen', disguise: { mountPointId: GENERAL, path: 'Disguises/The Stranger.md' } } as never }
    const result = await dressArrivals(repos, chat, [quiet], { source: 'chat-start', ledger: buildDisguiseLedger([]) })
    await followUpDisguisedArrivals(repos, chat, result.rows)

    expect(postDisguiseNote).toHaveBeenCalledTimes(1)
    expect(queueRevealMemories).not.toHaveBeenCalled()
    expect(releaseHeldMail).toHaveBeenCalledTimes(1)
  })
})

describe('an arrival answers to the same room checks as a put-on (#438)', () => {
  const arriving = (participantId: string, path: string) => {
    const participant = chat.participants.find((p) => p.id === participantId)!
    return {
      characterId: participant.characterId,
      participantId: participant.id,
      selection: { mode: 'chosen', disguise: { mountPointId: GENERAL, path } } as never,
    }
  }

  it('refuses a second seat arriving in the disguise another arrival already wears', async () => {
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))
    await expect(dressArrivals(fake.container, chat, [
      arriving('p-ai', 'Disguises/The Stranger.md'),
      arriving('p-b', 'Disguises/The Stranger.md'),
    ], { source: 'chat-start', ledger: buildDisguiseLedger([]) })).rejects.toThrow(/already wearing The Stranger/)
  })

  it('refuses a seat arriving under a name a seat in the room answers to', async () => {
    file('Disguises/Bertie.md', record(STRANGER, 'Bertie'))
    await expect(dressArrivals(fake.container, chat, [
      arriving('p-ai', 'Disguises/Bertie.md'),
    ], { source: 'participant-added', ledger: buildDisguiseLedger([]) })).rejects.toThrow(/"Bertie" already belongs/)
  })
})

describe('a turn of the room is still being written', () => {
  it.each(['paused', 'stopped'])('refuses a change of face in a %s room, and writes nothing', async (runState) => {
    fake.mocks.chats.findById.mockResolvedValue({ ...chat, chatType: 'autonomous', runState } as never)
    fake.mocks.backgroundJobs.findWorkingForChat.mockResolvedValue(['job-1'])
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))

    await expect(
      putOnDisguise({ ...base, participantId: 'p-ai', disguise: { mountPointId: GENERAL, path: 'Disguises/The Stranger.md' } }),
    ).rejects.toMatchObject({ code: 'TURN_IN_PROGRESS', status: 409 })
    expect(fake.mocks.backgroundJobs.findWorkingForChat).toHaveBeenCalledWith(CHAT, 'AUTONOMOUS_ROOM_TURN')
    expect(postHostDisguiseAnnouncement).not.toHaveBeenCalled()
    expect(recordRow).not.toHaveBeenCalled()
  })

  it('refuses when the queue cannot be read, and does not take it for no turn', async () => {
    fake.failReads('backgroundJobs', 'findWorkingForChat')
    wearing('p-ai')

    await expect(takeOffDisguise({ ...base, participantId: 'p-ai' })).rejects.toMatchObject({ code: 'READ_FAILED' })
    expect(postHostDisguiseAnnouncement).not.toHaveBeenCalled()
    expect(recordRow).not.toHaveBeenCalled()
  })
})

describe('the room checks count a seat that stepped away (#438)', () => {
  it('refuses a name a seat that is away answers to', async () => {
    const away = { ...chat, participants: chat.participants.map((p) => (p.id === 'p-b' ? { ...p, status: 'absent' } : p)) }
    fake.mocks.chats.findById.mockResolvedValue(away as never)
    file('Disguises/Bertie.md', record(STRANGER, 'Bertie'))

    await expect(
      putOnDisguise({ ...base, participantId: 'p-ai', disguise: { mountPointId: GENERAL, path: 'Disguises/Bertie.md' } }),
    ).rejects.toMatchObject({ code: 'NAME_IN_ROOM' })
    expect(recordRow).not.toHaveBeenCalled()
  })

  it('keeps who is in on a wearing to the chat\'s own seats', async () => {
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))
    await putOnDisguise({
      ...base,
      participantId: 'p-ai',
      disguise: { mountPointId: GENERAL, path: 'Disguises/The Stranger.md' },
      announce: 'none',
      knownTo: ['p-b', 'p-elsewhere', 'p-ai'],
    })
    expect(recordRow.mock.calls[0][0]).toMatchObject({ kind: 'on', knownTo: ['p-b'] })
  })
})

describe('taking off the last of a chain of wearings restores the wearer\'s own face (#440)', () => {
  const A = 'd0000000-0000-4000-8000-0000000000aa'
  const B = 'd0000000-0000-4000-8000-0000000000bb'
  const onRow = (id: string, name: string, at: string) => {
    const snapshot = snapshotDisguise(record(id, name), { mountPointId: GENERAL, path: `Disguises/${name}.md`, bodySha256: 'x' })
    ledgerRows.push({
      ...disguiseLedgerRow(
        { chatId: CHAT, participantId: 'p-ai', characterId: 'c-ai', source: 'operator', effectiveAt: at },
        { kind: 'on', snapshot, announcement: 'swap', knownTo: [], outfitEntryBefore: null },
      ),
      id: `r-${ledgerRows.length}`,
      entryIndex: nextEntryIndex(ledgerRows, 'p-ai'),
      createdAt: at,
    } as ChatDisguiseTimelineRow)
  }
  const avatarRow = (imageId: string | null, source: string, effectiveAt: string) => ({ characterId: 'c-ai', imageId, source, effectiveAt })

  it('passes over a face drawn while wearing A when B, changed into from A, comes off', async () => {
    onRow(A, 'Disguise A', '2026-12-01T10:00:00.000Z')
    onRow(B, 'Disguise B', '2026-12-01T11:00:00.000Z')
    fake.mocks.avatarTimeline.findByChatId.mockResolvedValue([
      avatarRow('img-own', 'baseline', '1970-01-01T00:00:00.000Z'),
      avatarRow('img-hand', 'operator', '2026-12-01T09:00:00.000Z'),
      avatarRow(null, 'disguise', '2026-12-01T10:00:00.000Z'),
      avatarRow('img-drawn-as-a', 'generated', '2026-12-01T10:30:00.000Z'),
      avatarRow(null, 'disguise', '2026-12-01T11:00:00.000Z'),
    ] as never)

    await takeOffDisguise({ ...base, participantId: 'p-ai' })

    expect(setChatAvatar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ imageId: 'img-hand', source: 'disguise-removed' }))
  })

  it('keeps the chat\'s baseline face for a seat that arrived disguised at casting', async () => {
    onRow(A, 'Disguise A', '1970-01-01T00:00:00.000Z')
    onRow(B, 'Disguise B', '2026-12-01T11:00:00.000Z')
    fake.mocks.avatarTimeline.findByChatId.mockResolvedValue([
      avatarRow('img-own', 'baseline', '1970-01-01T00:00:00.000Z'),
      avatarRow('img-drawn-as-a', 'cache', '2026-12-01T10:30:00.000Z'),
    ] as never)

    await takeOffDisguise({ ...base, participantId: 'p-ai' })

    expect(setChatAvatar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ imageId: 'img-own', source: 'disguise-removed' }))
  })
})

describe('the ledger row helpers', () => {
  it('nextEntryIndex is one past the seat\'s highest, or 0', () => {
    const rows = [
      { participantId: 'a', entryIndex: 0 },
      { participantId: 'a', entryIndex: 3 },
      { participantId: 'b', entryIndex: 7 },
    ]
    expect(nextEntryIndex(rows, 'a')).toBe(4)
    expect(nextEntryIndex(rows, 'c')).toBe(0)
  })

  it('disguiseLedgerRow fills each kind\'s fixed fields', () => {
    const seatInfo = { chatId: CHAT, participantId: 'p', characterId: 'c', source: 'operator' as const, effectiveAt: '2026-12-01T00:00:00.000Z' }
    expect(disguiseLedgerRow(seatInfo, { kind: 'off', disguiseName: 'Orlov', announcement: 'swap' })).toMatchObject({
      kind: 'off', disguiseId: null, snapshot: null, knownTo: [], outfitEntryBefore: null, sourcePath: null, hostMessageId: null,
    })
    expect(disguiseLedgerRow(seatInfo, { kind: 'audience', disguiseId: ORLOV, disguiseName: 'Orlov', knownTo: ['x'], outfitEntryBefore: 2 })).toMatchObject({
      kind: 'audience', announcement: 'none', snapshot: null, knownTo: ['x'], outfitEntryBefore: 2,
    })
  })

  it('knownToOf says an audience as a row would', () => {
    expect(knownToOf({ everyone: true })).toBe('everyone')
    expect(knownToOf({ everyone: false, seats: new Set(['a', 'b']) })).toEqual(['a', 'b'])
  })
})

describe('a ledger write that fails (4.16 bug hunt SA3, SA4)', () => {
  let deleteMessagesByIds: jest.Mock

  beforeEach(() => {
    recordRow.mockResolvedValue(null)
    deleteMessagesByIds = fake.mocks.chats.deleteMessagesByIds.mockResolvedValue(1)
  })

  it('takes back the Host announcement of a put-on that was never recorded', async () => {
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))

    await expect(
      putOnDisguise({ ...base, participantId: 'p-ai', disguise: { mountPointId: GENERAL, path: 'Disguises/The Stranger.md' } }),
    ).rejects.toMatchObject({ code: 'RECORD_FAILED' })
    expect(deleteMessagesByIds).toHaveBeenCalledWith(CHAT, ['host-1'])
  })

  it('takes back the Host announcement of a take-off that was never recorded', async () => {
    wearing('p-ai')

    await expect(takeOffDisguise({ ...base, participantId: 'p-ai' })).rejects.toMatchObject({ code: 'RECORD_FAILED' })
    expect(deleteMessagesByIds).toHaveBeenCalledWith(CHAT, ['host-1'])
  })
})

describe('turns and wear operations do not interleave (#452)', () => {
  /** A promise the test resolves by hand. */
  function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void } {
    let resolve: (v: T) => void = () => {}
    const promise = new Promise<T>((r) => { resolve = r })
    return { promise, resolve }
  }
  /** Let every queued microtask and timer-free continuation run. */
  const flush = () => new Promise<void>((r) => setImmediate(r))

  it('holds a turn that opens mid put-on until the whole operation, held mail included, has finished', async () => {
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))
    const mailGate = deferred<number>()
    const events: string[] = []
    // The held mail is the operation's last step.
    jest.mocked(releaseHeldMail).mockImplementationOnce(async () => {
      const released = await mailGate.promise
      events.push('held mail released')
      return released
    })

    const putOn = putOnDisguise({ ...base, participantId: 'p-ai', disguise: { mountPointId: GENERAL, path: 'Disguises/The Stranger.md' } })
    await flush()
    // The ledger row is written; the last step is held.
    expect(recordRow).toHaveBeenCalledTimes(1)
    expect(releaseHeldMail).toHaveBeenCalledTimes(1)

    const turn = runWithTurnControl(CHAT, async () => { events.push('turn body') })
    await flush()
    expect(events).toEqual([])

    mailGate.resolve(0)
    await Promise.all([putOn, turn])
    expect(events).toEqual(['held mail released', 'turn body'])
  })

  it('a put-on started while a turn runs waits for that turn, and a later turn waits for the put-on: no deadlock', async () => {
    file('Disguises/The Stranger.md', record(STRANGER, 'The Stranger'))
    const turnGate = deferred()
    const events: string[] = []

    const first = runWithTurnControl(CHAT, async () => {
      events.push('first turn start')
      await turnGate.promise
      events.push('first turn end')
    })
    await flush()

    jest.mocked(releaseHeldMail).mockImplementationOnce(async () => { events.push('put-on last step'); return 0 })
    const putOn = putOnDisguise({ ...base, participantId: 'p-ai', disguise: { mountPointId: GENERAL, path: 'Disguises/The Stranger.md' } })
    await flush()
    // The put-on waits for the running turn: nothing recorded yet.
    expect(recordRow).not.toHaveBeenCalled()

    const second = runWithTurnControl(CHAT, async () => { events.push('second turn') })
    await flush()
    expect(events).toEqual(['first turn start'])

    turnGate.resolve()
    await Promise.all([first, putOn, second])
    expect(events).toEqual(['first turn start', 'first turn end', 'put-on last step', 'second turn'])
  })
})
