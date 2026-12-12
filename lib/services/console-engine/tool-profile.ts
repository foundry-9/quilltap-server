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
import { profileAllowsTools } from '@/lib/llm/profile-tools'
import { inSettingsOrder } from '@/lib/profiles/settings-order'
import type { ConnectionProfile } from '@/lib/schemas/types'
import type { ConsoleRepos } from './persona'

const logger = createServiceLogger('ConsoleToolProfile')

// The rule itself lives with the profile's other capabilities; re-exported
// for the console modules that find a profile by it.
export { profileAllowsTools }

/**
 * The user's default profile if it allows tools, else the first profile that
 * does in Settings order (the order the Console's own picker shows, #623).
 * Null when no profile allows tools.
 */
export async function findToolEnabledProfile(repos: ConsoleRepos): Promise<ConnectionProfile | null> {
  const defaultProfile = await repos.connections.findDefault()
  if (defaultProfile && profileAllowsTools(defaultProfile)) return defaultProfile
  const profiles = await repos.connections.findAll()
  const toolEnabled = inSettingsOrder(profiles).find(profileAllowsTools) ?? null
  logger.debug('Default profile allows no tools (or is absent); looked for one that does', {
    defaultProfileId: defaultProfile?.id ?? null,
    chosenProfileId: toolEnabled?.id ?? null,
  })
  return toolEnabled
}

/**
 * A console persona's last resort: `findToolEnabledProfile`, else the plain
 * default (or null). With no tool-enabled profile at all the default is
 * returned so that `consoleProfileRefusal` can say why it will not do.
 */
export async function findToolEnabledProfileOrDefault(
  repos: ConsoleRepos,
): Promise<ConnectionProfile | null> {
  const toolEnabled = await findToolEnabledProfile(repos)
  if (toolEnabled) return toolEnabled
  logger.debug('No profile allows tools; falling back to the plain default')
  return repos.connections.findDefault()
}
