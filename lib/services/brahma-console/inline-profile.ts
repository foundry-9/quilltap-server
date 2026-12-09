/**
 * Inline Brahma connection-profile resolution.
 *
 * Decides which connection profile (model) answers an inline `@Brahma:` /
 * `@Brahma?` consultation from inside a Salon chat. This is the one place that
 * order is spelt out:
 *
 *  1. the chat's project's `brahmaConnectionProfileId` (project properties.json),
 *  2. the global `brahmaConsole.inlineConnectionProfileId` instance setting,
 *  3. the user's default connection profile.
 *
 * The order is the chat-setting ladder's `brahmaInlineProfile` row
 * (`lib/settings/chat-ladder.ts`).
 *
 * A configured id that no longer names a profile the user owns falls through to
 * the next step with a warning — a deleted profile never leaves Brahma mute.
 *
 * Brahma works with tools (SQL, search, the web), so no step ever yields a
 * profile with tool use switched off: a configured one falls through with a
 * warning, and the last step is the default profile only if it allows tools,
 * else the first profile that does (`findToolEnabledProfile`).
 *
 * The standalone Brahma Console does not come through here: it has its own
 * per-chat picker (`resolveBrahmaConnectionProfile`). The Atlas's lore wizard
 * does, by project (`resolveBrahmaConnectionProfileForProject`).
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { getBrahmaConsoleSettings } from '@/lib/instance-settings'
import { walkChatSetting } from '@/lib/settings/chat-ladder'
import { findToolEnabledProfile, profileAllowsTools } from '@/lib/services/console-engine/tool-profile'
import type { getRepositories } from '@/lib/repositories/factory'
import type { ConnectionProfile } from '@/lib/schemas/types'

const logger = createServiceLogger('BrahmaInlineProfile')

type Repos = ReturnType<typeof getRepositories>

/** Look up a configured profile id; null (with a warning) when it is stale. */
async function findConfiguredProfile(
  repos: Repos,
  userId: string,
  profileId: string,
  source: 'project' | 'global',
  context: Record<string, unknown>,
): Promise<ConnectionProfile | null> {
  const profile = await repos.connections.findById(profileId)
  if (profile && profile.userId === userId) {
    if (profileAllowsTools(profile)) return profile
    logger.warn('Inline Brahma connection profile has tool use switched off; falling through', {
      source,
      profileId,
      ...context,
    })
    return null
  }
  logger.warn('Inline Brahma connection profile no longer exists; falling through', {
    source,
    profileId,
    ...context,
  })
  return null
}

/**
 * Resolve the connection profile an inline Brahma query in `chatId` should use.
 * Returns null only when no step resolves (the user has no tool-enabled profile).
 */
export async function resolveInlineBrahmaConnectionProfile(
  repos: Repos,
  userId: string,
  chatId: string,
): Promise<ConnectionProfile | null> {
  let projectId: string | null = null
  try {
    const chat = await repos.chats.findById(chatId)
    projectId = chat?.projectId ?? null
  } catch (error) {
    logger.warn('Could not read chat for inline Brahma profile resolution; skipping project override', {
      chatId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
  return resolveBrahmaConnectionProfileForProject(repos, userId, projectId, { chatId })
}

/**
 * The same order for a surface that has a project (or none) rather than a
 * chat — the Atlas's "new entry from lore" wizard. Returns null only when the
 * user has no tool-enabled profile.
 */
export async function resolveBrahmaConnectionProfileForProject(
  repos: Repos,
  userId: string,
  projectId: string | null,
  context: Record<string, unknown> = {},
): Promise<ConnectionProfile | null> {
  const projectReadFailed = (error: unknown) =>
    logger.warn('Could not read project for Brahma profile resolution; skipping project override', {
      ...context,
      projectId,
      error: error instanceof Error ? error.message : String(error),
    })

  // The order is the chat-setting ladder's `brahmaInlineProfile` row:
  // project → instance → the default profile. Each source is read only when
  // the walk reaches it.
  const found = await walkChatSetting(
    'brahmaInlineProfile',
    {},
    async (profileId, source): Promise<ConnectionProfile | null | undefined> => {
      if (source === 'project') {
        try {
          const profile = await findConfiguredProfile(repos, userId, profileId!, 'project', { ...context, projectId })
          if (!profile) return undefined
          logger.debug('Brahma using project connection profile', { ...context, projectId, profileId: profile.id })
          return profile
        } catch (error) {
          projectReadFailed(error)
          return undefined
        }
      }
      if (source === 'instance') {
        const profile = await findConfiguredProfile(repos, userId, profileId!, 'global', context)
        if (!profile) return undefined
        logger.debug('Brahma using global connection profile', { ...context, profileId: profile.id })
        return profile
      }
      // The user's default profile, or the first that allows tools
      const fallback = await findToolEnabledProfile(repos, userId)
      logger.debug('Brahma using default connection profile', { ...context, profileId: fallback?.id ?? null })
      return fallback
    },
    {
      project: projectId
        ? async () => {
          try {
            return await repos.projects.findById(projectId)
          } catch (error) {
            projectReadFailed(error)
            return null
          }
        }
        : undefined,
      instance: async () => {
        try {
          return { brahmaConsole: await getBrahmaConsoleSettings() }
        } catch (error) {
          logger.warn('Could not read Brahma Console settings; skipping global inline profile', {
            ...context,
            error: error instanceof Error ? error.message : String(error),
          })
          return null
        }
      },
    },
  )
  return found?.value ?? null
}
