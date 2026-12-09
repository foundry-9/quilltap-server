/**
 * Loading a chat's ladder context — the server-side half of the chat-setting
 * ladder (`chat-ladder.ts`).
 *
 * `loadChatLadderContext` reads what the ladder's rungs need for one chat: its
 * project, the character the caller names, `getInstanceSettings()`, and on
 * request the instance's default image profile. Each read that fails reads as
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
import { getInstanceSettings } from '@/lib/instance-settings'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { Character, Project } from '@/lib/schemas/types'
import type { InstanceSettings } from '@/lib/schemas/settings.types'
import type { ChatLike, ChatSettingContext } from './chat-ladder'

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
}

/** The instance's default image profile id, when it has a key; null otherwise or on a failed read. */
export async function loadInstanceDefaultImageProfileId(
  repos: Pick<RepositoryContainer, 'imageProfiles'>,
  userId: string,
): Promise<string | null> {
  try {
    const profile = await repos.imageProfiles.findDefault(userId)
    return profile?.apiKeyId ? profile.id : null
  } catch (error) {
    logger.warn('[ChatLadder] Could not read the default image profile', {
      context: LOG_CONTEXT,
      userId,
      error: getErrorMessage(error),
    })
    return null
  }
}

/** A loaded context: the rows themselves, for callers that need more of them than the rungs. */
export interface LoadedChatLadderContext extends ChatSettingContext {
  project: Project | null
  character: Character | null
  instance: InstanceSettings
}

/** Read the ladder context for one chat. Never throws for a failed read. */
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

  const instance = await getInstanceSettings()

  const instanceDefaultImageProfileId = input.instanceDefaultImageProfile && input.userId
    ? await loadInstanceDefaultImageProfileId(repos, input.userId)
    : undefined

  logger.debug('[ChatLadder] Loaded chat ladder context', {
    context: LOG_CONTEXT,
    chatId: chat?.id,
    projectId: chat?.projectId ?? null,
    hasProject: !!project,
    characterId: input.characterId ?? null,
    hasCharacter: !!character,
    instanceDefaultImageProfileId: instanceDefaultImageProfileId ?? null,
  })

  return {
    chat,
    project,
    character,
    instance,
    ...(instanceDefaultImageProfileId !== undefined ? { instanceDefaultImageProfileId } : {}),
  }
}
