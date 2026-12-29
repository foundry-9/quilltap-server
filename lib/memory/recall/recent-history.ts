/**
 * Recent History: the newest history entries in reach, for the opening recap.
 *
 * A character is given the histories in reach on the existing tiers: the
 * chat's project's history (seen only in that project), the history of every
 * group they belong to (which follows them into any chat), and Quilltap
 * General's. The list is the newest entries across those histories, newest
 * first by `filedAt`. Entries that came from the same run or the same close
 * count as one place in the list, and no lead is shown twice.
 *
 * It reads the filing rows, not the documents: the leads were recorded when
 * the entry was filed. The documents themselves reach characters through
 * Knowledge recall. Reads only, never throws; empty when there is nothing.
 *
 * @module memory/recall/recent-history
 */

import { getRepositories } from '@/lib/repositories/factory'
import { getHistorySettings } from '@/lib/instance-settings'
import { memoryDateStamp } from '@/lib/memory/time/clock'
import { historyEntryDay, type History, type HistoryFiling } from '@/lib/schemas/history.types'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { compareText, compareTitles } from '@/lib/utils/title-sort'

const recentHistoryLogger = logger.child({ module: 'RecentHistory' })

/** The histories in reach of a character in a chat, each with its owner's name (from the row: a broken store hides no history). */
export async function historiesInReach(input: {
  characterId: string
  projectId?: string | null
}): Promise<Array<{ history: History; name: string }>> {
  const repos = getRepositories()
  const found: Array<{ history: History; name: string }> = []
  if (input.projectId) {
    const history = await repos.histories.findByOwner('project', input.projectId)
    const project = history ? await repos.projects.findByIdRaw(input.projectId) : null
    if (history && project) found.push({ history, name: project.name })
  }
  const memberships = await repos.groupCharacterMembers.findByCharacterId(input.characterId)
  const groups: Array<{ history: History; name: string }> = []
  for (const m of memberships) {
    const history = await repos.histories.findByOwner('group', m.groupId)
    if (!history) continue
    const group = await repos.groups.findByIdRaw(m.groupId)
    if (group) groups.push({ history, name: group.name })
  }
  groups.sort((a, b) => compareTitles(a.name, b.name) || compareText(a.history.id, b.history.id))
  found.push(...groups)
  const general = await repos.histories.findByOwner('general', null)
  if (general) found.push({ history: general, name: 'Quilltap General' })
  return found
}

/**
 * Pick the list: one place per run or close, newest first, no lead twice.
 * Pure: exported for tests.
 */
export function pickRecentHistory(
  filings: readonly HistoryFiling[],
  limit: number,
): Array<{ filing: HistoryFiling; leads: string[]; days: string[] }> {
  const places = new Map<string, { filing: HistoryFiling; leads: string[]; days: string[] }>()
  const seenLeads = new Set<string>()
  const ordered = [...filings].sort((a, b) => Date.parse(b.filedAt) - Date.parse(a.filedAt) || b.id.localeCompare(a.id))
  for (const filing of ordered) {
    const key = filing.sceneCloseId ? `close:${filing.sceneCloseId}:${filing.historyId}` : `run:${filing.runId ?? filing.id}`
    let place = places.get(key)
    if (!place) {
      if (places.size >= limit) continue
      place = { filing, leads: [], days: [] }
      places.set(key, place)
    }
    const day = (filing.path ? historyEntryDay(filing.path) : null) ?? memoryDateStamp(filing.filedAt)
    if (day && !place.days.includes(day)) place.days.push(day)
    for (const lead of filing.leads) {
      const fold = lead.trim().toLowerCase()
      if (!fold || seenLeads.has(fold)) continue
      seenLeads.add(fold)
      place.leads.push(lead.trim())
    }
  }
  return [...places.values()]
    .filter(p => p.leads.length > 0)
    .map(p => ({ ...p, days: [...p.days].sort() }))
}

/** The *Recent History* block, or '' when there is nothing in reach. */
export async function buildRecentHistoryBlock(input: {
  characterId: string
  projectId?: string | null
}): Promise<string> {
  try {
    const { recentEntries } = await getHistorySettings()
    if (recentEntries <= 0) return ''
    const reach = await historiesInReach(input)
    if (reach.length === 0) return ''
    const names = new Map(reach.map(r => [r.history.id, r.name]))
    const filings = await getRepositories().historyFilings.findRecentEntries([...names.keys()], recentEntries)
    const picked = pickRecentHistory(filings, recentEntries)
    if (picked.length === 0) return ''
    const lines = picked.map(({ filing, leads, days }) => {
      // The days the entries are about, not the day they were filed.
      const first = days[0]
      const last = days[days.length - 1]
      const day = !first ? 'Undated' : first === last ? first : `${first} – ${last}`
      return `- ${day}, ${names.get(filing.historyId) ?? 'History'}: ${leads.join('; ')}`
    })
    recentHistoryLogger.debug('Recent History built', {
      characterId: input.characterId,
      projectId: input.projectId ?? null,
      histories: reach.length,
      places: picked.length,
    })
    return `### Recent History\n\nWhat has lately been recorded in the histories you share:\n\n${lines.join('\n')}`
  } catch (error) {
    recentHistoryLogger.warn('Could not build Recent History; continuing without it', {
      characterId: input.characterId,
      error: getErrorMessage(error),
    })
    return ''
  }
}
