/**
 * Home dashboard data service.
 *
 * One payload feeds two surfaces — the server-rendered `/` route and the
 * workspace home tab via `/api/v1/system/home` — so every ordering and cap
 * decision here is what the user actually sees on landing. The parts worth
 * pinning: help chats never leak onto the dashboard, project ordering blends
 * three separate activity clocks, and character ordering is a three-key sort
 * whose tiebreakers are easy to get subtly wrong.
 */

jest.mock('@/lib/api/middleware', () => ({
  enrichWithDefaultImage: jest.fn(),
}))

jest.mock('@/lib/services/chat-enrichment.service', () => ({
  enrichChatsForList: jest.fn(),
  cleanEnrichedChats: jest.fn(),
}))

jest.mock('@/lib/projects/project-file-stats', () => ({
  findProjectFileStats: jest.fn(),
}))

import { getHomeData } from '@/lib/services/home-data.service'
import { enrichWithDefaultImage } from '@/lib/api/middleware'
import { enrichChatsForList, cleanEnrichedChats } from '@/lib/services/chat-enrichment.service'
import { findProjectFileStats } from '@/lib/projects/project-file-stats'

const mockEnrichImage = enrichWithDefaultImage as jest.Mock
const mockEnrichChats = enrichChatsForList as jest.Mock
const mockCleanChats = cleanEnrichedChats as jest.Mock
const mockFileStats = findProjectFileStats as jest.Mock

type AnyRecord = Record<string, unknown>

function chat(over: AnyRecord = {}): AnyRecord {
  return {
    id: 'chat-1',
    title: 'A Chat',
    chatType: 'salon',
    projectId: null,
    updatedAt: '2026-07-01T00:00:00.000Z',
    lastMessageAt: '2026-07-01T00:00:00.000Z',
    conciergeState: 'monitored',
    dangerCategories: [],
    storyBackground: null,
    participants: [],
    _count: { messages: 3 },
    ...over,
  }
}

function character(over: AnyRecord = {}): AnyRecord {
  return {
    id: 'char-1',
    name: 'Aster',
    title: null,
    defaultImageId: null,
    tags: [],
    isFavorite: false,
    npc: false,
    controlledBy: 'llm',
    defaultConnectionProfileId: null,
    ...over,
  }
}

function project(over: AnyRecord = {}): AnyRecord {
  return {
    id: 'proj-1',
    name: 'A Project',
    description: null,
    color: null,
    icon: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * Build a repos double; `enrichChatsForList` passes the chats straight through.
 * `files` are what is filed under a project (its rows and the link meta in its
 * own store, `findProjectFileStats`, tested on its own), with `updatedAt`.
 */
function makeRepos(data: {
  user?: AnyRecord | null
  chats?: AnyRecord[]
  projects?: AnyRecord[]
  characters?: AnyRecord[]
  files?: Array<{ id: string; projectId: string; updatedAt: string }>
  memberships?: Array<{ groupId: string; characterId: string }>
  groups?: AnyRecord[]
}) {
  const groups = data.groups ?? []
  return {
    users: { findById: jest.fn(async () => data.user ?? null) },
    chats: { findAll: jest.fn(async () => data.chats ?? []) },
    projects: { findAll: jest.fn(async () => data.projects ?? []) },
    characters: { findAll: jest.fn(async () => data.characters ?? []) },
    groupCharacterMembers: { findAll: jest.fn(async () => data.memberships ?? []) },
    groups: {
      findByIds: jest.fn(async (ids: string[]) => groups.filter((g) => ids.includes(g.id as string))),
    },
    __files: data.files ?? [],
  } as never
}

/** `findProjectFileStats` over a repos double's `files`. */
async function fileStatsOf(projectIds: readonly string[], repos: { __files: Array<{ projectId: string; updatedAt: string }> }) {
  const out = new Map<string, { count: number; lastFileActivity: Date | null }>()
  for (const projectId of projectIds) {
    const mine = repos.__files.filter((f) => f.projectId === projectId)
    const last = mine.map((f) => new Date(f.updatedAt)).sort((a, b) => b.getTime() - a.getTime())[0] ?? null
    out.set(projectId, { count: mine.length, lastFileActivity: last })
  }
  return out
}

beforeEach(() => {
  jest.clearAllMocks()
  mockEnrichChats.mockImplementation(async (chats: AnyRecord[]) => chats)
  mockCleanChats.mockImplementation((chats: AnyRecord[]) => chats)
  mockEnrichImage.mockResolvedValue(null)
  mockFileStats.mockImplementation(fileStatsOf)
})

describe('getHomeData — greeting', () => {
  it('prefers the stored user name', async () => {
    const repos = makeRepos({ user: { id: 'u1', name: 'Charlie' } })

    const data = await getHomeData(repos, { userId: 'u1', fallbackName: 'Session Name' })

    expect(data.displayName).toBe('Charlie')
  })

  it('falls back to the supplied name, then to "there"', async () => {
    const noName = await getHomeData(makeRepos({ user: { id: 'u1', name: null } }), {
      userId: 'u1',
      fallbackName: 'Session Name',
    })
    expect(noName.displayName).toBe('Session Name')

    const nothing = await getHomeData(makeRepos({ user: null }), { userId: 'u1' })
    expect(nothing.displayName).toBe('there')
  })

  it('returns an empty dashboard and skips every lookup with no user id', async () => {
    const repos = makeRepos({ chats: [chat()], projects: [project()] })

    const data = await getHomeData(repos, { userId: undefined })

    expect(data).toMatchObject({
      displayName: 'there',
      recentChats: [],
      projects: [],
      characters: [],
      characterTotal: 0,
    })
    // "Continue last" left with the button: the resume card picks the newest
    // chat quick-hide allows, which only the client can know.
    expect(data).not.toHaveProperty('lastChatId')
    const spies = repos as never as Record<string, Record<string, jest.Mock>>
    expect(spies.users.findById).not.toHaveBeenCalled()
    expect(spies.chats.findAll).not.toHaveBeenCalled()
    expect(spies.projects.findAll).not.toHaveBeenCalled()
    expect(spies.characters.findAll).not.toHaveBeenCalled()
    expect(mockFileStats).not.toHaveBeenCalled()
  })
})

describe('getHomeData — recent chats', () => {
  it('keeps salon chats and chats with no type, and drops help chats', async () => {
    const repos = makeRepos({
      chats: [
        chat({ id: 'salon' }),
        chat({ id: 'untyped', chatType: undefined }),
        chat({ id: 'help', chatType: 'help' }),
      ],
    })

    const data = await getHomeData(repos, { userId: 'u1' })

    expect(data.recentChats.map((c) => c.id)).toEqual(['salon', 'untyped'])
  })

  it('caps the list at 12, newest first', async () => {
    const chats = Array.from({ length: 20 }, (_, i) => chat({ id: `c${i}` }))

    const data = await getHomeData(makeRepos({ chats }), { userId: 'u1' })

    expect(data.recentChats).toHaveLength(12)
    expect(data.recentChats[0].id).toBe('c0')
  })

  it('reports no recent chats when nothing survives filtering', async () => {
    const data = await getHomeData(makeRepos({ chats: [chat({ chatType: 'help' })] }), {
      userId: 'u1',
    })

    expect(data.recentChats).toEqual([])
  })

  it('names the project a chat is filed under, and null for a loose one', async () => {
    const repos = makeRepos({
      chats: [
        chat({ id: 'filed', project: { id: 'proj-1', name: 'The Estate', color: '#336699' } }),
        chat({ id: 'loose', project: null }),
      ],
    })

    const [filed, loose] = (await getHomeData(repos, { userId: 'u1' })).recentChats

    expect(filed.project).toEqual({ id: 'proj-1', name: 'The Estate', color: '#336699' })
    expect(loose.project).toBeNull()
  })

  it('carries one plain line of the context summary, never the summary itself', async () => {
    const repos = makeRepos({
      chats: [
        chat({
          id: 'told',
          contextSummary: '## Active threads\n- The bridge is **down**; the ford is the only crossing.\n- A second thread.',
        }),
        chat({ id: 'untold', contextSummary: null }),
      ],
    })

    const [told, untold] = (await getHomeData(repos, { userId: 'u1' })).recentChats

    expect(told.summaryExcerpt).toBe('The bridge is down; the ford is the only crossing.')
    expect(told).not.toHaveProperty('contextSummary')
    expect(untold.summaryExcerpt).toBeNull()
  })

  it('flattens participants and story background into the card shape', async () => {
    const repos = makeRepos({
      chats: [
        chat({
          id: 'c1',
          storyBackground: { filepath: '/files/bg.webp' },
          participants: [
            {
              id: 'p1',
              type: 'CHARACTER',
              isActive: true,
              displayOrder: 0,
              characterId: 'char-1',
              character: {
                id: 'char-1',
                name: 'Aster',
                defaultImageId: 'img-1',
                defaultImage: { id: 'img-1', filepath: '/files/a.webp', url: null },
                tags: ['tag'],
              },
            },
            { id: 'p2', type: 'USER', isActive: true, displayOrder: 1, character: null },
          ],
        }),
      ],
    })

    const [card] = (await getHomeData(repos, { userId: 'u1' })).recentChats

    expect(card.storyBackgroundUrl).toBe('/files/bg.webp')
    expect(card.participants[0].character).toEqual({
      id: 'char-1',
      name: 'Aster',
      defaultImageId: 'img-1',
      defaultImage: { id: 'img-1', filepath: '/files/a.webp', url: undefined },
      tags: ['tag'],
    })
    expect(card.participants[1].character).toBeNull()
    expect(card._count.messages).toBe(3)
  })

  it('reports a null background when the chat has none', async () => {
    const data = await getHomeData(makeRepos({ chats: [chat()] }), { userId: 'u1' })

    expect(data.recentChats[0].storyBackgroundUrl).toBeNull()
  })

  it.each(['monitored', 'flagged', 'vouched', 'uncensored'])(
    'passes the derived Concierge state (%s) through to the card',
    async (conciergeState) => {
      // The list must never see the raw danger label — the mark and the
      // quick-hide rule both read this state.
      const repos = makeRepos({ chats: [chat({ conciergeState })] })

      const data = await getHomeData(repos, { userId: 'u1' })

      expect(data.recentChats[0].conciergeState).toBe(conciergeState)
    }
  )

  it("carries the classifier's categories for the mark's tooltip", async () => {
    const repos = makeRepos({
      chats: [chat({ conciergeState: 'flagged', dangerCategories: ['NSFW', 'Violence'] })],
    })

    const data = await getHomeData(repos, { userId: 'u1' })

    expect(data.recentChats[0].dangerCategories).toEqual(['NSFW', 'Violence'])
  })
})

describe('getHomeData — projects', () => {
  it('counts chats per project and ignores chats with no project', async () => {
    const repos = makeRepos({
      projects: [project({ id: 'p1' }), project({ id: 'p2' })],
      chats: [
        chat({ id: 'a', projectId: 'p1' }),
        chat({ id: 'b', projectId: 'p1' }),
        chat({ id: 'c', projectId: 'p2' }),
        chat({ id: 'd', projectId: null }),
      ],
    })

    const byId = Object.fromEntries(
      (await getHomeData(repos, { userId: 'u1' })).projects.map((p) => [p.id, p.chatCount])
    )

    expect(byId).toEqual({ p1: 2, p2: 1 })
  })

  it('ranks a project by its newest signal, whether that is a chat or a file', async () => {
    const repos = makeRepos({
      projects: [
        project({ id: 'stale-row-fresh-chat', updatedAt: '2026-01-01T00:00:00.000Z' }),
        project({ id: 'stale-row-fresh-file', updatedAt: '2026-01-01T00:00:00.000Z' }),
        project({ id: 'fresh-row-only', updatedAt: '2026-05-01T00:00:00.000Z' }),
      ],
      chats: [
        chat({
          id: 'x',
          projectId: 'stale-row-fresh-chat',
          lastMessageAt: '2026-07-20T00:00:00.000Z',
        }),
      ],
      files: [
        {
          id: 'f',
          projectId: 'stale-row-fresh-file',
          updatedAt: '2026-06-10T00:00:00.000Z',
        },
      ],
    })

    const data = await getHomeData(repos, { userId: 'u1' })

    expect(data.projects.map((p) => p.id)).toEqual([
      'stale-row-fresh-chat', // July chat
      'stale-row-fresh-file', // June file
      'fresh-row-only', // May row
    ])
    expect(data.projects[0].lastActivity).toBe('2026-07-20T00:00:00.000Z')
  })

  it('keeps the project row time when it is newer than any chat or file', async () => {
    const repos = makeRepos({
      projects: [project({ id: 'p1', updatedAt: '2026-07-25T00:00:00.000Z' })],
      chats: [chat({ projectId: 'p1', lastMessageAt: '2026-02-01T00:00:00.000Z' })],
      files: [{ id: 'f', projectId: 'p1', updatedAt: '2026-03-01T00:00:00.000Z' }],
    })

    const [p] = (await getHomeData(repos, { userId: 'u1' })).projects

    expect(p.lastActivity).toBe('2026-07-25T00:00:00.000Z')
  })

  it("asks for every project's filed files in one call", async () => {
    const repos = makeRepos({
      projects: [project({ id: 'p1' }), project({ id: 'p2' }), project({ id: 'empty' })],
      files: [{ id: 'f', projectId: 'p2', updatedAt: '2026-06-10T00:00:00.000Z' }],
    })

    const data = await getHomeData(repos, { userId: 'u1' })

    expect(mockFileStats).toHaveBeenCalledTimes(1)
    expect(mockFileStats).toHaveBeenCalledWith(['p1', 'p2', 'empty'], repos)
    expect(data.projects[0]).toMatchObject({ id: 'p2', lastActivity: '2026-06-10T00:00:00.000Z' })
  })

  it('tolerates a chat with no lastMessageAt', async () => {
    const repos = makeRepos({
      projects: [project({ id: 'p1', updatedAt: '2026-04-01T00:00:00.000Z' })],
      chats: [chat({ projectId: 'p1', lastMessageAt: null })],
    })

    const [p] = (await getHomeData(repos, { userId: 'u1' })).projects

    expect(p.chatCount).toBe(1)
    expect(p.lastActivity).toBe('2026-04-01T00:00:00.000Z')
  })

  it('caps the project list at 12', async () => {
    const projects = Array.from({ length: 15 }, (_, i) =>
      project({ id: `p${i}`, updatedAt: `2026-07-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` })
    )

    const data = await getHomeData(makeRepos({ projects }), { userId: 'u1' })

    expect(data.projects).toHaveLength(12)
    // Newest first: p14 down to p3.
    expect(data.projects[0].id).toBe('p14')
  })
})

describe('getHomeData — characters', () => {
  it('excludes NPCs and user-controlled characters', async () => {
    const repos = makeRepos({
      characters: [
        character({ id: 'ai', name: 'Ai' }),
        character({ id: 'npc', name: 'Npc', npc: true }),
        character({ id: 'mine', name: 'Mine', controlledBy: 'user' }),
      ],
    })

    const data = await getHomeData(repos, { userId: 'u1' })

    expect(data.characters.map((c) => c.id)).toEqual(['ai'])
  })

  it('orders the tail of the wall by title, ignoring a leading "The"', async () => {
    const repos = makeRepos({
      characters: [
        character({ id: 'zed', name: 'Zed' }),
        character({ id: 'doctor', name: 'The Doctor' }),
        character({ id: 'abel', name: 'Abel' }),
        character({ id: 'ember', name: 'Ember' }),
      ],
    })

    const data = await getHomeData(repos, { userId: 'u1' })

    expect(data.characters.map((c) => c.id)).toEqual(['abel', 'doctor', 'ember', 'zed'])
  })

  it('sorts favourites first, then by chat count, then by name', async () => {
    const repos = makeRepos({
      characters: [
        character({ id: 'zed', name: 'Zed' }),
        character({ id: 'busy', name: 'Busy' }),
        character({ id: 'abel', name: 'Abel' }),
        character({ id: 'fav', name: 'Wren', isFavorite: true }),
      ],
      chats: [
        chat({ id: 'c1', participants: [{ characterId: 'busy' }] }),
        chat({ id: 'c2', participants: [{ characterId: 'busy' }] }),
      ],
    })

    const data = await getHomeData(repos, { userId: 'u1' })

    expect(data.characters.map((c) => c.id)).toEqual([
      'fav', // favourite wins outright
      'busy', // 2 chats
      'abel', // 0 chats, alphabetically before Zed
      'zed',
    ])
    expect(data.characters.find((c) => c.id === 'busy')!.chatCount).toBe(2)
  })

  it('breaks name ties without regard to case', async () => {
    const repos = makeRepos({
      characters: [character({ id: 'b', name: 'bertie' }), character({ id: 'a', name: 'Aunt' })],
    })

    const data = await getHomeData(repos, { userId: 'u1' })

    expect(data.characters.map((c) => c.id)).toEqual(['a', 'b'])
  })

  it('counts a character once per chat participation, across every chat type', async () => {
    // Chat counts come from allChatsRaw, not the salon-filtered list — a
    // character busy in a help chat is still a busy character.
    const repos = makeRepos({
      characters: [character({ id: 'char-1' })],
      chats: [
        chat({ id: 'c1', participants: [{ characterId: 'char-1' }] }),
        chat({ id: 'c2', chatType: 'help', participants: [{ characterId: 'char-1' }] }),
        chat({ id: 'c3', participants: [{ characterId: null }] }),
      ],
    })

    const data = await getHomeData(repos, { userId: 'u1' })

    expect(data.characters[0].chatCount).toBe(2)
  })

  it('caps the character list at 48 and still counts everyone', async () => {
    const characters = Array.from({ length: 60 }, (_, i) =>
      character({ id: `c${i}`, name: `Name${String(i).padStart(2, '0')}` })
    )

    const data = await getHomeData(makeRepos({ characters }), { userId: 'u1' })

    expect(data.characters).toHaveLength(48)
    expect(data.characterTotal).toBe(60)
  })

  it('counts only the characters the home page could show', async () => {
    const repos = makeRepos({
      characters: [
        character({ id: 'ai', name: 'Ai' }),
        character({ id: 'npc', name: 'Npc', npc: true }),
        character({ id: 'mine', name: 'Mine', controlledBy: 'user' }),
      ],
    })

    expect((await getHomeData(repos, { userId: 'u1' })).characterTotal).toBe(1)
  })

  describe('latest chat', () => {
    const seat = (characterId: string, tags: string[] = []) => ({
      id: `p-${characterId}`,
      type: 'CHARACTER',
      isActive: true,
      displayOrder: 0,
      characterId,
      character: { id: characterId, name: characterId, tags },
    })

    it('is the newest chat the character sits in', async () => {
      // The enriched list arrives newest first.
      const repos = makeRepos({
        characters: [character({ id: 'aster' })],
        chats: [
          chat({ id: 'newest', title: 'Newest', participants: [seat('aster')] }),
          chat({ id: 'older', title: 'Older', participants: [seat('aster')] }),
        ],
      })

      const [c] = (await getHomeData(repos, { userId: 'u1' })).characters

      expect(c.latestChat).toMatchObject({ id: 'newest', title: 'Newest' })
    })

    it('is null for a character who has never been in one', async () => {
      const repos = makeRepos({
        characters: [character({ id: 'aster' }), character({ id: 'wallflower', name: 'Wallflower' })],
        chats: [chat({ id: 'c1', participants: [seat('aster')] })],
      })

      const data = await getHomeData(repos, { userId: 'u1' })

      expect(data.characters.find((c) => c.id === 'wallflower')?.latestChat).toBeNull()
    })

    it('reaches past the twelve recent chats', async () => {
      const chats = [
        ...Array.from({ length: 15 }, (_, i) => chat({ id: `busy-${i}`, participants: [seat('aster')] })),
        chat({ id: 'long-ago', title: 'Long Ago', participants: [seat('aster'), seat('recluse')] }),
      ]
      const repos = makeRepos({
        characters: [character({ id: 'aster' }), character({ id: 'recluse', name: 'Recluse' })],
        chats,
      })

      const data = await getHomeData(repos, { userId: 'u1' })

      expect(data.characters.find((c) => c.id === 'recluse')?.latestChat).toMatchObject({ id: 'long-ago' })
    })

    it('skips help chats', async () => {
      const repos = makeRepos({
        characters: [character({ id: 'aster' })],
        chats: [
          chat({ id: 'help', chatType: 'help', participants: [seat('aster')] }),
          chat({ id: 'salon', participants: [seat('aster')] }),
        ],
      })

      const [c] = (await getHomeData(repos, { userId: 'u1' })).characters

      expect(c.latestChat).toMatchObject({ id: 'salon' })
    })

    // The client asks quick-hide about the chat, not the character: a hidden
    // co-star or an Unmoderated chat must not surface through a visible face.
    it('carries what quick-hide asks about the chat', async () => {
      const repos = makeRepos({
        characters: [character({ id: 'aster' })],
        chats: [
          chat({
            id: 'c1',
            conciergeState: 'unmoderated',
            participants: [seat('aster', ['tag-a']), seat('costar', ['tag-b'])],
          }),
        ],
      })

      const [c] = (await getHomeData(repos, { userId: 'u1' })).characters

      expect(c.latestChat).toEqual({
        id: 'c1',
        title: 'A Chat',
        characterTags: ['tag-a', 'tag-b'],
        conciergeState: 'unmoderated',
      })
    })
  })

  it('resolves the default image through the shared enricher', async () => {
    mockEnrichImage.mockResolvedValue({ id: 'img-7', filepath: '/files/x.webp' })
    const repos = makeRepos({ characters: [character({ defaultImageId: 'img-7' })] })

    const [c] = (await getHomeData(repos, { userId: 'u1' })).characters

    expect(mockEnrichImage).toHaveBeenCalledWith('img-7', repos)
    expect(c.defaultImageId).toBe('img-7')
    expect(c.defaultImage).toEqual({ id: 'img-7', filepath: '/files/x.webp' })
  })

  it('reports a null default image id when the enricher finds nothing', async () => {
    // The id is taken from the *resolved* image, not the raw column, so a
    // dangling reference does not survive into the payload.
    const repos = makeRepos({ characters: [character({ defaultImageId: 'missing' })] })

    const [c] = (await getHomeData(repos, { userId: 'u1' })).characters

    expect(c.defaultImageId).toBeNull()
    expect(c.defaultImage).toBeNull()
  })

  it('defaults the optional character flags', async () => {
    const repos = makeRepos({
      characters: [
        character({ title: undefined, tags: undefined, isFavorite: undefined, npc: undefined }),
      ],
    })

    const [c] = (await getHomeData(repos, { userId: 'u1' })).characters

    expect(c).toMatchObject({ title: null, tags: [], isFavorite: false, npc: false })
  })
})

describe('getHomeData — groups on the portrait card', () => {
  const group = (id: string, name: string, over: AnyRecord = {}): AnyRecord => ({
    id, name, description: null, color: '#123456', icon: '🎭', ...over,
  })

  it('gives each character their groups, ordered by name', async () => {
    const repos = makeRepos({
      characters: [character({ id: 'a', name: 'Aster' }), character({ id: 'b', name: 'Bramble' })],
      memberships: [
        { groupId: 'g-zeta', characterId: 'a' },
        { groupId: 'g-alpha', characterId: 'a' },
        { groupId: 'g-alpha', characterId: 'b' },
        { groupId: 'g-other', characterId: 'someone-not-sent' },
      ],
      groups: [group('g-zeta', 'Zeta Lodge'), group('g-alpha', 'The Alpha Society'), group('g-other', 'Elsewhere')],
    })

    const { characters } = await getHomeData(repos, { userId: 'u1' })
    const byId = Object.fromEntries(characters.map((c) => [c.id, c]))

    expect(byId.a.groups.map((g) => g.name)).toEqual(['The Alpha Society', 'Zeta Lodge'])
    expect(byId.b.groups).toEqual([
      { id: 'g-alpha', name: 'The Alpha Society', description: null, color: '#123456', icon: '🎭', iconSvg: null },
    ])
  })

  it('reads memberships once and hydrates the distinct groups once', async () => {
    const repos = makeRepos({
      characters: [character({ id: 'a' }), character({ id: 'b', name: 'Bramble' })],
      memberships: [
        { groupId: 'g1', characterId: 'a' },
        { groupId: 'g1', characterId: 'b' },
        { groupId: 'g2', characterId: 'b' },
      ],
      groups: [group('g1', 'One'), group('g2', 'Two')],
    }) as unknown as { groupCharacterMembers: { findAll: jest.Mock }; groups: { findByIds: jest.Mock } }

    await getHomeData(repos as never, { userId: 'u1' })

    expect(repos.groupCharacterMembers.findAll).toHaveBeenCalledTimes(1)
    expect(repos.groups.findByIds).toHaveBeenCalledTimes(1)
    expect([...repos.groups.findByIds.mock.calls[0][0]].sort()).toEqual(['g1', 'g2'])
  })

  it('cuts a long description to a 240-character excerpt at a word boundary', async () => {
    const description = 'An invented fellowship of clockmakers and aeronauts. '.repeat(10)
    const repos = makeRepos({
      characters: [character({ id: 'a' })],
      memberships: [{ groupId: 'g1', characterId: 'a' }],
      groups: [group('g1', 'The Guild', { description })],
    })

    const [c] = (await getHomeData(repos, { userId: 'u1' })).characters
    const excerpt = c.groups[0].description as string

    expect(excerpt.length).toBeLessThanOrEqual(240)
    expect(excerpt.endsWith('…')).toBe(true)
    expect(description.startsWith(excerpt.slice(0, -1))).toBe(true)
    expect(description[excerpt.length - 1]).toMatch(/[\s.]/)
  })

  it('leaves the badges off, without throwing, when the mount index is degraded', async () => {
    const repos = makeRepos({ characters: [character({ id: 'a' })] }) as unknown as {
      groupCharacterMembers: { findAll: jest.Mock }
      groups: { findByIds: jest.Mock }
    }
    // A degraded repo answers its safeQuery fallback: no memberships.
    repos.groupCharacterMembers.findAll.mockResolvedValue([])

    const [c] = (await getHomeData(repos as never, { userId: 'u1' })).characters

    expect(c.groups).toEqual([])
    expect(repos.groups.findByIds).not.toHaveBeenCalled()
  })

  it('drops a group that does not hydrate, and survives a hydration that throws', async () => {
    const repos = makeRepos({
      characters: [character({ id: 'a' })],
      memberships: [
        { groupId: 'g1', characterId: 'a' },
        { groupId: 'g-gone', characterId: 'a' },
      ],
      groups: [group('g1', 'One')],
    }) as unknown as { groups: { findByIds: jest.Mock } }

    const [c] = (await getHomeData(repos as never, { userId: 'u1' })).characters
    expect(c.groups.map((g) => g.id)).toEqual(['g1'])

    repos.groups.findByIds.mockRejectedValue(new Error('store unreadable'))
    const [again] = (await getHomeData(repos as never, { userId: 'u1' })).characters
    expect(again.groups).toEqual([])
  })
})

describe('getHomeData — progressions on the portrait card', () => {
  const NOW = Date.parse('2026-12-13T12:00:00Z')
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  const entry = (startTime: string, endTime: string, over: AnyRecord = {}): AnyRecord => ({
    name: 'An invented errand', startTime, endTime, timeIncrement: 'day', ...over,
  })

  it('keeps pending and active entries, drops completed and malformed ones, and sends nothing else of metadata', async () => {
    const repos = makeRepos({
      characters: [
        character({
          id: 'a',
          metadata: {
            secretNotes: 'never sent',
            progressions: {
              pending: entry('2026-12-20T00:00:00Z', '2026-12-30T00:00:00Z'),
              active: entry('2026-12-01T00:00:00Z', '2026-12-25T00:00:00Z', { public: false }),
              complete: entry('2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z'),
              broken: { name: 'No times at all' },
            },
          },
        }),
      ],
    })

    const [c] = (await getHomeData(repos, { userId: 'u1' })).characters

    expect(Object.keys(c.progressions).sort()).toEqual(['active', 'pending'])
    expect(c.progressions.active.public).toBe(false)
    expect(c).not.toHaveProperty('metadata')
    expect(JSON.stringify(c)).not.toContain('never sent')
  })

  it('keeps an open-ended progression (no endTime), which never completes', async () => {
    const openEnded: AnyRecord = { name: 'An invented apprenticeship', startTime: '2020-01-01T00:00:00Z', timeIncrement: 'year' }
    const repos = makeRepos({
      characters: [character({ id: 'a', metadata: { progressions: { counting: openEnded } } })],
    })

    const [c] = (await getHomeData(repos, { userId: 'u1' })).characters

    expect(Object.keys(c.progressions)).toEqual(['counting'])
    expect(c.progressions.counting.endTime).toBeUndefined()
  })

  it('sends an empty record for a character with no progressions', async () => {
    const repos = makeRepos({ characters: [character({ id: 'a' })] })
    const [c] = (await getHomeData(repos, { userId: 'u1' })).characters
    expect(c.progressions).toEqual({})
  })
})
