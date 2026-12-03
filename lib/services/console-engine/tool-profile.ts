/**
 * The profile a tool-driven surface falls back on when nothing names one.
 *
 * Brahma (the Console, inline `@Brahma`, the Atlas lore wizard) and Calliope
 * work only through tools, so their last resort is never simply "the default
 * profile": it is the default if it allows tools, else the first profile that
 * does.
 *
 * @module services/console-engine/tool-profile
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import type { ConnectionProfile } from '@/lib/schemas/types'
import type { ConsoleRepos } from './persona'

const logger = createServiceLogger('ConsoleToolProfile')

/**
 * The user's default profile if it allows tools, else the first profile that
 * does. Null when no profile allows tools.
 */
export async function findToolEnabledProfile(repos: ConsoleRepos, userId: string): Promise<ConnectionProfile | null> {
  const defaultProfile = await repos.connections.findDefault(userId)
  if (defaultProfile && defaultProfile.allowToolUse !== false) return defaultProfile
  const profiles = await repos.connections.findByUserId(userId)
  const toolEnabled = profiles.find((profile) => profile.allowToolUse !== false) ?? null
  logger.debug('Default profile allows no tools (or is absent); looked for one that does', {
    defaultProfileId: defaultProfile?.id ?? null,
    chosenProfileId: toolEnabled?.id ?? null,
  })
  return toolEnabled
}
