/**
 * Standing Facts
 *
 * A history's `Knowledge/History/standing.md` says what is true now in that
 * scope. Every character in scope carries it in system block 1 for the whole
 * of every chat, with the same scoping as standing instructions:
 *
 *   - a **project's** facts for chats in the project;
 *   - a **group's** for each responding character who is a member, in any
 *     chat;
 *   - **Quilltap General's** for everyone.
 *
 * Order is project, then groups by name, then General. A total ceiling
 * applies: when the files exceed it, the section carries what fits in that
 * order and names the file that was cut short. The section emits nothing when
 * there are no facts, so a chat with no history builds the same prompt as
 * before.
 *
 * This module is the only reader of `standing.md` on the prompt path (a
 * grep-test holds it). It is not template-processed: the facts are the
 * world's, not addressed to `{{char}}`.
 *
 * @module chat/context/standing-facts
 */

import { getRepositories } from '@/lib/repositories/factory'
import { readOr } from '@/lib/database/repositories/read-or'
import { getHistorySettings } from '@/lib/instance-settings'
import { HistorySettingsSchema } from '@/lib/schemas/settings.types'
import { HISTORY_STANDING_PATH } from '@/lib/history/entry'
import { readHistoryDocument, resolveHistoryStore } from '@/lib/history/store'
import { splitFrontmatter } from '@/lib/history/standing'
import type { History } from '@/lib/schemas/history.types'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { compareText, compareTitles } from '@/lib/utils/title-sort'

/** One history's contribution. */
export interface StandingFactsSource {
  kind: 'project' | 'group' | 'general'
  name: string
  facts: string
}

const STANDING_FACTS_PREAMBLE = `[STANDING FACTS]
The sections below state what is true now in the world of this conversation. They hold for the whole conversation. You may not know how each came about; treat them as true and do not contradict them.`

/** The section's ceiling: this many standing-facts caps, in words, across every history in scope. */
export const STANDING_FACTS_CEILING_CAPS = 3

async function factsOf(history: History, name: string, kind: StandingFactsSource['kind']): Promise<StandingFactsSource | null> {
  const store = await resolveHistoryStore(history)
  if (!store) return null
  const doc = await readHistoryDocument(store.mountPointId, HISTORY_STANDING_PATH)
  if (!doc) return null
  const body = splitFrontmatter(doc.content).body
    // The file's own title heading says nothing a model needs.
    .replace(/^#\s+Standing facts[^\n]*\n?/i, '')
    .trim()
  if (!body) return null
  return { kind, name, facts: body }
}

/** Resolve the standing-facts sources for a turn. Every lookup fails soft. */
export async function resolveStandingFacts(options: {
  projectId?: string | null
  characterId?: string | null
}): Promise<StandingFactsSource[]> {
  const repos = getRepositories()
  const sources: StandingFactsSource[] = []

  if (options.projectId) {
    try {
      const history = await repos.histories.findByOwner('project', options.projectId)
      const project = history ? await repos.projects.findById(options.projectId) : null
      if (history && project) {
        const source = await factsOf(history, project.name, 'project')
        if (source) sources.push(source)
      }
    } catch (error) {
      logger.warn('[StandingFacts] Failed to load the project\'s standing facts — continuing without them', {
        projectId: options.projectId,
        error: getErrorMessage(error),
      })
    }
  }

  if (options.characterId) {
    try {
      const memberships = await repos.groupCharacterMembers.findByCharacterId(options.characterId)
      const groupSources: StandingFactsSource[] = []
      for (const membership of memberships) {
        try {
          const history = await repos.histories.findByOwner('group', membership.groupId)
          if (!history) continue
          const group = await repos.groups.findById(membership.groupId)
          if (!group) continue
          const source = await factsOf(history, group.name, 'group')
          if (source) groupSources.push(source)
        } catch (error) {
          logger.warn('[StandingFacts] Failed to load a group\'s standing facts — skipping that group', {
            groupId: membership.groupId,
            error: getErrorMessage(error),
          })
        }
      }
      groupSources.sort((a, b) => compareTitles(a.name, b.name) || compareText(a.facts, b.facts))
      sources.push(...groupSources)
    } catch (error) {
      logger.warn('[StandingFacts] Failed to load group memberships — continuing without group facts', {
        characterId: options.characterId,
        error: getErrorMessage(error),
      })
    }
  }

  try {
    const general = await repos.histories.findByOwner('general', null)
    if (general) {
      const source = await factsOf(general, 'Quilltap General', 'general')
      if (source) sources.push(source)
    }
  } catch (error) {
    logger.warn('[StandingFacts] Failed to load Quilltap General\'s standing facts — continuing without them', {
      error: getErrorMessage(error),
    })
  }

  return sources
}

function words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean)
}

/**
 * Render the section, or null when there is nothing to say. Carries what fits
 * under `ceilingWords` in order, and names the file cut short.
 */
export function renderStandingFactsSection(
  sources: StandingFactsSource[] | null | undefined,
  ceilingWords: number,
): { section: string | null; truncated: string | null } {
  if (!sources || sources.length === 0) return { section: null, truncated: null }
  const blocks: string[] = []
  let used = 0
  let truncated: string | null = null
  for (const source of sources) {
    const heading = source.kind === 'project'
      ? `## Standing Facts — ${source.name}`
      : source.kind === 'group'
        ? `## Standing Facts — ${source.name} (group)`
        : `## Standing Facts — ${source.name}`
    const count = words(source.facts).length
    if (used + count <= ceilingWords) {
      blocks.push(`${heading}\n${source.facts}`)
      used += count
      continue
    }
    const room = ceilingWords - used
    truncated = source.name
    if (room > 20) {
      // Cut on a line boundary within the room left.
      const lines = source.facts.split('\n')
      const kept: string[] = []
      let n = 0
      for (const line of lines) {
        const c = words(line).length
        if (n + c > room) break
        kept.push(line)
        n += c
      }
      if (kept.length > 0) blocks.push(`${heading}\n${kept.join('\n').trim()}\n(The standing facts of ${source.name} were cut short here.)`)
    }
    break
  }
  if (blocks.length === 0) return { section: null, truncated }
  return { section: `${STANDING_FACTS_PREAMBLE}\n\n${blocks.join('\n\n')}`, truncated }
}

/** Resolve and render in one call. Never throws. */
export async function resolveStandingFactsSection(options: {
  projectId?: string | null
  characterId?: string | null
}): Promise<string | null> {
  try {
    const sources = await resolveStandingFacts(options)
    if (sources.length === 0) return null
    const { standingFactsCapWords } = await readOr(
      HistorySettingsSchema.parse({}),
      getHistorySettings,
      'the standing facts are cut at the default ceiling',
    )
    const { section, truncated } = renderStandingFactsSection(sources, standingFactsCapWords * STANDING_FACTS_CEILING_CAPS)
    if (truncated) {
      logger.warn('[StandingFacts] Standing facts exceed the section ceiling; cut short', {
        projectId: options.projectId ?? null,
        characterId: options.characterId ?? null,
        truncated,
      })
    }
    if (section) {
      logger.debug('[StandingFacts] Section rendered', {
        projectId: options.projectId ?? null,
        characterId: options.characterId ?? null,
        sources: sources.length,
        length: section.length,
      })
    }
    return section
  } catch (error) {
    logger.warn('[StandingFacts] Could not build the section — continuing without it', {
      error: getErrorMessage(error),
    })
    return null
  }
}
