/**
 * Home dashboard data service.
 *
 * Single source of truth for the home dashboard payload (recent chats,
 * projects, characters, plus the greeting name).
 * Extracted from `app/page.tsx` so it can feed both the server-rendered `/`
 * route and the client-fetched workspace home tab
 * (`/api/v1/system/home` → `HomeViewContainer`). See
 * `docs/developer/features/complete/tabbed-workspace.md`.
 *
 * @module lib/services/home-data.service
 */

import { getRepositories } from '@/lib/repositories/factory'
import { enrichWithDefaultImage } from '@/lib/api/middleware'
import { enrichChatsForList, cleanEnrichedChats } from '@/lib/services/chat-enrichment.service'
import { summaryExcerpt } from '@/lib/chat/summary-excerpt'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import type {
  RecentChat,
  HomepageProject,
  HomepageCharacter,
  HomepageCharacterLatestChat,
} from './home-data.types'
import { compareTitles } from '@/lib/utils/title-sort'
import { findProjectFileStats } from '@/lib/projects/project-file-stats'
import { toGroupBadge, type GroupBadge } from '@/lib/groups/group-badge.types'
import { parseProgressions } from '@/lib/progressions/engine'
import { isOpenEnded, parseIsoInstant, type Progression } from '@/lib/progressions/schema'

/** Chats sent to the home page: more than it shows, so quick-hide has spares. */
const RECENT_CHAT_LIMIT = 12
/** Characters sent to the home page: enough for two rows on a very wide window. */
const CHARACTER_LIMIT = 48

export interface HomeData {
  displayName: string
  recentChats: RecentChat[]
  projects: HomepageProject[]
  characters: HomepageCharacter[]
  /** Every character the home page could show, the ones in `characters` included. */
  characterTotal: number
}

type Repos = ReturnType<typeof getRepositories>

/**
 * The newest file activity in each project (refactor 4.17 Phase 8): the
 * project's filed files, its rows and the link meta in its own store, enabled
 * or not (`findProjectFileStats`). Projects with none are absent.
 */
async function computeProjectFileStats(
  repos: Repos,
  projectIds: readonly string[]
): Promise<Map<string, { lastFileActivity: Date }>> {
  const stats = new Map<string, { lastFileActivity: Date }>()
  if (projectIds.length === 0) return stats
  for (const [projectId, { lastFileActivity }] of await findProjectFileStats(projectIds, repos)) {
    if (lastFileActivity) stats.set(projectId, { lastFileActivity })
  }
  logger.debug('Home data: project file activity', { projects: projectIds.length, withActivity: stats.size })
  return stats
}

/**
 * Each sent character's groups, ordered by name: one read of the membership
 * join table and one hydration of the distinct groups, never a query per
 * portrait. A degraded mount index reads as no memberships; a group that does
 * not hydrate is left off with a warning. Never throws.
 */
async function computeCharacterGroups(
  repos: Repos,
  characterIds: readonly string[]
): Promise<Map<string, GroupBadge[]>> {
  const byCharacter = new Map<string, GroupBadge[]>()
  if (characterIds.length === 0) return byCharacter

  const wanted = new Set(characterIds)
  const memberships = (await repos.groupCharacterMembers.findAll()).filter((m) => wanted.has(m.characterId))
  const groupIds = [...new Set(memberships.map((m) => m.groupId))]

  let badges = new Map<string, GroupBadge>()
  if (groupIds.length > 0) {
    try {
      const groups = await repos.groups.findByIds(groupIds)
      badges = new Map(groups.map((g) => [g.id, toGroupBadge(g)]))
      for (const groupId of groupIds) {
        if (!badges.has(groupId)) {
          logger.warn('[home-data] A group did not hydrate; leaving its badge off', { groupId })
        }
      }
    } catch (error) {
      logger.warn('[home-data] Could not hydrate the characters\' groups; the portraits go without badges', {
        groups: groupIds.length,
        error: getErrorMessage(error),
      })
    }
  }

  for (const membership of memberships) {
    const badge = badges.get(membership.groupId)
    if (!badge) continue
    const list = byCharacter.get(membership.characterId) ?? []
    if (!list.some((b) => b.id === badge.id)) list.push(badge)
    byCharacter.set(membership.characterId, list)
  }
  for (const list of byCharacter.values()) list.sort((a, b) => compareTitles(a.name, b.name))

  logger.debug('[home-data] character groups', { memberships: memberships.length, groups: badges.size })
  return byCharacter
}

/**
 * A character's progressions that have not ended at `nowMs` (pending or
 * active, open-ended ones always), parsed and validated; malformed entries drop through a debug log.
 * Nothing else of `metadata` leaves the server.
 */
function unfinishedProgressions(
  characterId: string,
  metadata: unknown,
  nowMs: number
): Record<string, Progression> {
  const parsed = parseProgressions(metadata, (id, issue) => {
    logger.debug('[home-data] Leaving a malformed progression off the portrait card', {
      characterId,
      progressionId: id,
      issue,
    })
  })
  const kept: Record<string, Progression> = {}
  for (const [id, progression] of Object.entries(parsed)) {
    // An open-ended progression never ends, so it is always kept.
    if (isOpenEnded(progression) || parseIsoInstant(progression.endTime) > nowMs) kept[id] = progression
  }
  return kept
}

/**
 * Compute the home dashboard payload. Mirrors the original `app/page.tsx`
 * server logic exactly; the route and the API endpoint both delegate here.
 */
export async function getHomeData(
  repos: Repos,
  opts: { userId: string | undefined; fallbackName?: string | null }
): Promise<HomeData> {
  const { userId, fallbackName } = opts

  const user = userId ? await repos.users.findById(userId) : null

  // Fetch data in parallel for the homepage sections
  const [allChatsRaw, allProjects, allCharacters] = await Promise.all([
    userId ? repos.chats.findAll() : [],
    userId ? repos.projects.findAll() : [],
    userId ? repos.characters.findAll() : [],
  ])

  // Filter out help chats — only show salon (regular) chats on the homepage
  const salonChats = allChatsRaw.filter((c: any) => !c.chatType || c.chatType === 'salon')

  // Enrich chats with participant data using the enrichment service
  const enrichedChats = await enrichChatsForList(salonChats, repos)
  const cleanedChats = cleanEnrichedChats(enrichedChats)

  // Get more chats than we'll display to account for quick-hide filtering
  const recentEnrichedChats = cleanedChats.slice(0, RECENT_CHAT_LIMIT)

  // Transform enriched chats to the homepage format
  const recentChats: RecentChat[] = recentEnrichedChats.map((chat) => ({
    id: chat.id,
    title: chat.title,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    lastMessageAt: chat.lastMessageAt,
    conciergeState: chat.conciergeState,
    conciergeSetBy: chat.conciergeSetBy,
    conciergeReason: chat.conciergeReason,
    dangerCategories: chat.dangerCategories,
    storyBackgroundUrl: chat.storyBackground?.filepath || null,
    project: chat.project
      ? { id: chat.project.id, name: chat.project.name, color: chat.project.color ?? null }
      : null,
    summaryExcerpt: summaryExcerpt(chat.contextSummary),
    participants: chat.participants.map((p) => ({
      id: p.id,
      type: p.type,
      isActive: p.isActive,
      displayOrder: p.displayOrder,
      character: p.character
        ? {
            id: p.character.id,
            name: p.character.name,
            defaultImageId: p.character.defaultImageId || undefined,
            defaultImage: p.character.defaultImage
              ? {
                  id: p.character.defaultImage.id,
                  filepath: p.character.defaultImage.filepath,
                  url: p.character.defaultImage.url || undefined,
                }
              : null,
            tags: p.character.tags || [],
          }
        : null,
    })),
    _count: {
      messages: chat._count.messages,
    },
  }))

  // Compute chat counts and most recent chat activity per project (using lastMessageAt)
  const projectChatStats = new Map<string, { count: number; lastMessageAt: Date | null }>()
  for (const chat of allChatsRaw) {
    if (chat.projectId) {
      const existing = projectChatStats.get(chat.projectId)
      const chatLastMessage = chat.lastMessageAt ? new Date(chat.lastMessageAt) : null
      if (existing) {
        existing.count++
        if (chatLastMessage && (!existing.lastMessageAt || chatLastMessage > existing.lastMessageAt)) {
          existing.lastMessageAt = chatLastMessage
        }
      } else {
        projectChatStats.set(chat.projectId, { count: 1, lastMessageAt: chatLastMessage })
      }
    }
  }

  // Most recent file activity per project: its rows and the meta in its own store
  const projectFileStats = await computeProjectFileStats(repos, allProjects.map((project) => project.id))

  // Transform projects to the homepage format, sorted by most recent activity
  const sortedProjects = [...allProjects]
    .sort((a, b) => {
      const aChatStats = projectChatStats.get(a.id)
      const aFileStats = projectFileStats.get(a.id)
      const bChatStats = projectChatStats.get(b.id)
      const bFileStats = projectFileStats.get(b.id)

      const aProjectTime = new Date(a.updatedAt).getTime()
      const aChatTime = aChatStats?.lastMessageAt?.getTime() ?? 0
      const aFileTime = aFileStats?.lastFileActivity?.getTime() ?? 0
      const aTime = Math.max(aProjectTime, aChatTime, aFileTime)

      const bProjectTime = new Date(b.updatedAt).getTime()
      const bChatTime = bChatStats?.lastMessageAt?.getTime() ?? 0
      const bFileTime = bFileStats?.lastFileActivity?.getTime() ?? 0
      const bTime = Math.max(bProjectTime, bChatTime, bFileTime)

      return bTime - aTime
    })
    .slice(0, 12)

  const projects: HomepageProject[] = sortedProjects.map((project) => {
    const chatStats = projectChatStats.get(project.id)
    const fileStats = projectFileStats.get(project.id)
    const projectTime = new Date(project.updatedAt).getTime()
    const chatTime = chatStats?.lastMessageAt?.getTime() ?? 0
    const fileTime = fileStats?.lastFileActivity?.getTime() ?? 0
    const lastActivityTime = Math.max(projectTime, chatTime, fileTime)

    return {
      id: project.id,
      name: project.name,
      description: project.description,
      color: project.color,
      icon: project.icon,
      chatCount: chatStats?.count ?? 0,
      lastActivity: new Date(lastActivityTime).toISOString(),
    }
  })

  // Compute chat counts per character from existing chat data
  const characterChatCounts = new Map<string, number>()
  for (const chat of allChatsRaw) {
    for (const participant of chat.participants) {
      if (participant.characterId) {
        const current = characterChatCounts.get(participant.characterId) ?? 0
        characterChatCounts.set(participant.characterId, current + 1)
      }
    }
  }

  // Each character's most recently active salon chat, for the portrait's
  // "resume" link. The enriched list is newest first, so the first hit wins.
  const latestChatByCharacter = new Map<string, HomepageCharacterLatestChat>()
  for (const chat of cleanedChats) {
    const characterTags = chat.participants.flatMap((p) => p.character?.tags ?? [])
    for (const participant of chat.participants) {
      const characterId = participant.character?.id
      if (!characterId || latestChatByCharacter.has(characterId)) continue
      latestChatByCharacter.set(characterId, {
        id: chat.id,
        title: chat.title,
        characterTags,
        conciergeState: chat.conciergeState,
      })
    }
  }

  // Get AI-controlled characters only (exclude NPCs and user-controlled characters)
  const eligibleCharacters = allCharacters.filter((c) => !c.npc && c.controlledBy !== 'user')
  const sortedCharacters = eligibleCharacters
    .sort((a, b) => {
      if (a.isFavorite !== b.isFavorite) {
        return a.isFavorite ? -1 : 1
      }
      const aChats = characterChatCounts.get(a.id) ?? 0
      const bChats = characterChatCounts.get(b.id) ?? 0
      if (aChats !== bChats) {
        return bChats - aChats
      }
      return compareTitles(a.name, b.name)
    })
    .slice(0, CHARACTER_LIMIT)

  const groupsByCharacter = await computeCharacterGroups(repos, sortedCharacters.map((c) => c.id))
  const nowMs = Date.now()

  // Add default images to sorted characters
  const characters: HomepageCharacter[] = await Promise.all(
    sortedCharacters.map(async (char) => {
      const defaultImage = await enrichWithDefaultImage(char.defaultImageId, repos)

      return {
        id: char.id,
        name: char.name,
        title: char.title || null,
        defaultImageId: defaultImage?.id ?? null,
        defaultImage,
        tags: char.tags || [],
        isFavorite: char.isFavorite ?? false,
        npc: char.npc ?? false,
        chatCount: characterChatCounts.get(char.id) ?? 0,
        defaultConnectionProfileId: char.defaultConnectionProfileId || null,
        latestChat: latestChatByCharacter.get(char.id) ?? null,
        groups: groupsByCharacter.get(char.id) ?? [],
        progressions: unfinishedProgressions(char.id, char.metadata, nowMs),
      }
    })
  )

  const displayName = user?.name || fallbackName || 'there'

  logger.debug('[home-data] built home dashboard payload', {
    recentChats: recentChats.length,
    projects: projects.length,
    characters: characters.length,
    characterTotal: eligibleCharacters.length,
  })

  return {
    displayName,
    recentChats,
    projects,
    characters,
    characterTotal: eligibleCharacters.length,
  }
}
