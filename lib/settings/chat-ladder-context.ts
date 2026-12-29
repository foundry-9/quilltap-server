/**
 * Loading a chat's ladder context — the server-side half of the chat-setting
 * ladder (`chat-ladder.ts`).
 *
 * `loadChatLadderContext` reads what the ladder's rungs need for one chat: its
 * project, the character the caller names, `getInstanceSettings()`, and on
 * request the instance's default image profile and the two setting keys that
 * hold a rung (`webSearch`, `brahmaConsole`). Each read that fails reads as
 * absent, with a warning: a broken project or a deleted character never stops
 * a chat's settings from resolving. Reads only; it runs unchanged in the job
 * child, whose repositories and settings reader pass reads through.
 *
 * Server-only.
 *
 * @module lib/settings/chat-ladder-context
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { getBrahmaConsoleSettings, getInstanceSettings, getWebSearchSettings } from '@/lib/instance-settings'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import { isStoredProfileUsable } from '@/lib/profiles/resolve-api-key'
import type { Character, Project } from '@/lib/schemas/types'
import type { InstanceSettings } from '@/lib/schemas/settings.types'
import type { ChatLike, ChatSettingContext, InstanceLike } from './chat-ladder'

const LOG_CONTEXT = 'settings.chat-ladder-context'

/** The repositories the loader reads. */
export type ChatLadderRepos = Pick<RepositoryContainer, 'projects' | 'characters' | 'imageProfiles'>

export interface LoadChatLadderContextInput {
  repos: ChatLadderRepos
  /** Needed only with `instanceDefaultImageProfile`. */
  userId?: string
  /** The chat, already read; its `projectId` names the project rung. */
  chat: (ChatLike & { id?: string; projectId?: string | null }) | null
  /** The character whose fields take the character rung, if any. */
  characterId?: string | null
  /** Also read the instance's default image profile (only when it can draw). */
  instanceDefaultImageProfile?: boolean
  /** Also read the setting keys outside `getInstanceSettings()` that hold a rung: `webSearch`, `brahmaConsole`. */
  settingKeys?: boolean
}

/**
 * The instance's default image profile id, when it is usable (a key, or a
 * provider that needs none); null otherwise or on a failed read.
 */
export async function loadInstanceDefaultImageProfileId(
  repos: Pick<RepositoryContainer, 'imageProfiles'>,
): Promise<string | null> {
  try {
    const profile = await repos.imageProfiles.findDefault()
    return profile && isStoredProfileUsable(profile) ? profile.id : null
  } catch (error) {
    logger.warn('[ChatLadder] Could not read the default image profile', {
      context: LOG_CONTEXT,
      error: getErrorMessage(error),
    })
    return null
  }
}

/** A loaded context: the rows themselves, for callers that need more of them than the rungs. */
export interface LoadedChatLadderContext extends ChatSettingContext {
  project: Project | null
  character: Character | null
  instance: InstanceSettings & Pick<InstanceLike, 'webSearch' | 'brahmaConsole'>
}

/** The two setting keys with a rung; a failed read is absent, with a warning. */
async function loadRungSettingKeys(chatId: string | undefined): Promise<Pick<InstanceLike, 'webSearch' | 'brahmaConsole'>> {
  const keys: Pick<InstanceLike, 'webSearch' | 'brahmaConsole'> = {}
  try {
    keys.webSearch = await getWebSearchSettings()
  } catch (error) {
    logger.warn('[ChatLadder] Could not read the web search setting; its rung reads as unset', {
      context: LOG_CONTEXT,
      chatId,
      error: getErrorMessage(error),
    })
  }
  try {
    keys.brahmaConsole = await getBrahmaConsoleSettings()
  } catch (error) {
    logger.warn('[ChatLadder] Could not read the Brahma console setting; its rung reads as unset', {
      context: LOG_CONTEXT,
      chatId,
      error: getErrorMessage(error),
    })
  }
  return keys
}

/**
 * Read the ladder context for one chat. A rung that cannot be read is absent,
 * with a warning.
 *
 * @throws when the instance's settings cannot be read: they are the last rung
 *   of every setting, and a default in their place would pass for what was chosen
 */
export async function loadChatLadderContext(input: LoadChatLadderContextInput): Promise<LoadedChatLadderContext> {
  const { repos, chat } = input

  let project: Project | null = null
  if (chat?.projectId) {
    try {
      project = await repos.projects.findById(chat.projectId)
    } catch (error) {
      logger.warn('[ChatLadder] Could not read the chat\'s project; its rung reads as unset', {
        context: LOG_CONTEXT,
        chatId: chat.id,
        projectId: chat.projectId,
        error: getErrorMessage(error),
      })
    }
  }

  let character: Character | null = null
  if (input.characterId) {
    try {
      character = await repos.characters.findById(input.characterId)
    } catch (error) {
      logger.warn('[ChatLadder] Could not read the character; its rung reads as unset', {
        context: LOG_CONTEXT,
        chatId: chat?.id,
        characterId: input.characterId,
        error: getErrorMessage(error),
      })
    }
  }

  const instance = input.settingKeys
    ? { ...(await getInstanceSettings()), ...(await loadRungSettingKeys(chat?.id)) }
    : await getInstanceSettings()

  const instanceDefaultImageProfileId = input.instanceDefaultImageProfile && input.userId
    ? await loadInstanceDefaultImageProfileId(repos)
    : undefined

  logger.debug('[ChatLadder] Loaded chat ladder context', {
    context: LOG_CONTEXT,
    chatId: chat?.id,
    projectId: chat?.projectId ?? null,
    hasProject: !!project,
    characterId: input.characterId ?? null,
    hasCharacter: !!character,
    instanceDefaultImageProfileId: instanceDefaultImageProfileId ?? null,
    settingKeys: !!input.settingKeys,
  })

  return {
    chat,
    project,
    character,
    instance,
    ...(instanceDefaultImageProfileId !== undefined ? { instanceDefaultImageProfileId } : {}),
  }
}
