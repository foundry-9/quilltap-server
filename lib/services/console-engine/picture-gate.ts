/**
 * Console engine — the picture gate (#657).
 *
 * For a persona that asks before a picture goes to a describer
 * (`ConsolePersona.pictureConsent`, Calliope): when the conversation's model
 * cannot read images, a picture attached to a Send goes to one describer, the
 * one the composer named, and only once per Send. On failure nothing is sent
 * and the answer names the next describer in the describer's own order
 * (`resolveDescriberOrder`), so the user chooses whether it goes there.
 *
 *  - `resolveConsolePictureRoute` answers the composer before Send: what Send
 *    would do with a picture now, and the describer's name. It calls no
 *    provider.
 *  - `gateConsolePictures` runs at Send, before anything is stored: it refuses
 *    when the composer showed a route that is no longer the server's (a stale
 *    name, or a Send made before the new name was on screen), describes each
 *    picture with one call (`singleAttempt`), and hands the descriptions to
 *    the turn, which reuses them.
 *
 * @module lib/services/console-engine/picture-gate
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { loadChatFilesForLLM } from '@/lib/chat-files'
import {
  generateImageDescription,
  isImageFile,
  needsFallbackProcessing,
  resolveNextDescriber,
  type FallbackResult,
} from '@/lib/chat/file-attachment-fallback'
import { getProviderFacts, isSameProvider } from '@/lib/plugins/provider-catalogue'
import type { ChatMetadata, ConnectionProfile } from '@/lib/schemas/types'
import type {
  ExpectedPictureRoute,
  PictureDescriber,
  PictureRefusal,
  PictureRoute,
} from '@/lib/console-engine/picture-consent'
import { getErrorMessage } from '@/lib/error-utils'
import { readOr } from '@/lib/database/repositories/read-or'
import { resolveConsoleConnectionProfile } from './engine'
import type { ConsolePersona, ConsoleRepos, ConsoleTurnPlanBase } from './persona'

const logger = createServiceLogger('ConsolePictureGate')

/** Pictures are stored as WebP (`storeMountFile`); the capability question is asked of that type. */
const STORED_PICTURE_MIME = 'image/webp'

/** What a model that may see no picture is told in its place. */
const NO_DESCRIBER_NOTE = 'No model here can read pictures, so this picture was not described.'

/** The conversation's model: pinned, else the persona's own; a conversation not yet opened gets the persona's. */
async function conversationProfile<Plan extends ConsoleTurnPlanBase>(
  persona: Pick<ConsolePersona<Plan>, 'defaultConnectionProfile'>,
  repos: ConsoleRepos,
  chat: Pick<ChatMetadata, 'consoleConnectionProfileId'> | null,
): Promise<ConnectionProfile | null> {
  return chat
    ? resolveConsoleConnectionProfile(repos, chat.consoleConnectionProfileId, persona)
    : persona.defaultConnectionProfile(repos)
}

/** A describer as the composer names it: the profile's name and its provider's. */
export function pictureDescriberOf(describer: ConnectionProfile, conversation: ConnectionProfile): PictureDescriber {
  const providerName = getProviderFacts(describer.provider)?.displayName || describer.provider
  return {
    profileId: describer.id,
    name: `${describer.name} (${providerName})`,
    sameProviderAsConversation: isSameProvider(describer.provider, conversation.provider),
  }
}

/** The route for a model, given the describers already tried. Reads only. */
async function routeFor(
  repos: ConsoleRepos,
  userId: string,
  profile: ConnectionProfile,
  chatId: string | null,
  tried: readonly string[],
): Promise<PictureRoute> {
  if (!needsFallbackProcessing(profile, STORED_PICTURE_MIME)) return { kind: 'sees' }
  const next = await resolveNextDescriber(repos, userId, { chatId, tried })
  return next ? { kind: 'described', describer: pictureDescriberOf(next, profile) } : { kind: 'none' }
}

/**
 * What a Send would do with a picture now, for the composer. `chat` is null
 * before the conversation exists (the persona's own model is used then).
 * Calls no provider.
 */
export async function resolveConsolePictureRoute<Plan extends ConsoleTurnPlanBase>(
  persona: Pick<ConsolePersona<Plan>, 'defaultConnectionProfile' | 'label'>,
  repos: ConsoleRepos,
  userId: string,
  args: { chat: (Pick<ChatMetadata, 'id' | 'consoleConnectionProfileId'>) | null; tried: readonly string[] },
): Promise<PictureRoute> {
  const profile = await conversationProfile(persona, repos, args.chat)
  if (!profile) {
    // No model at all: the Send is refused for that reason, so no line here.
    logger.debug('Picture route: no connection profile to ask about', { persona: persona.label, chatId: args.chat?.id ?? null })
    return { kind: 'sees' }
  }
  const route = await routeFor(repos, userId, profile, args.chat?.id ?? null, args.tried)
  logger.debug('Picture route resolved', {
    persona: persona.label,
    chatId: args.chat?.id ?? null,
    profileId: profile.id,
    tried: args.tried.length,
    kind: route.kind,
    describerProfileId: route.kind === 'described' ? route.describer.profileId : null,
  })
  return route
}

/** Does the route the composer showed match the server's? */
function routeMatches(route: PictureRoute, expected: ExpectedPictureRoute | undefined): boolean {
  if (!expected) return false
  if (route.kind !== expected.kind) return false
  if (route.kind === 'described' && expected.kind === 'described') return route.describer.profileId === expected.profileId
  return true
}

export type PictureGateResult =
  | { ok: true; described: Map<string, FallbackResult> }
  | { ok: false; refusal: PictureRefusal }

/**
 * The gate a `pictureConsent` persona's Send passes before anything is stored.
 * Pictures the model can read, and every other attachment, pass untouched.
 */
export async function gateConsolePictures<Plan extends ConsoleTurnPlanBase>(
  persona: Pick<ConsolePersona<Plan>, 'defaultConnectionProfile' | 'label'>,
  repos: ConsoleRepos,
  userId: string,
  args: {
    chat: Pick<ChatMetadata, 'id' | 'consoleConnectionProfileId'>
    fileIds: readonly string[]
    tried: readonly string[]
    expected?: ExpectedPictureRoute
  },
): Promise<PictureGateResult> {
  const described = new Map<string, FallbackResult>()
  const chatId = args.chat.id
  if (args.fileIds.length === 0) return { ok: true, described }

  const profile = await conversationProfile(persona, repos, args.chat)
  if (!profile) return { ok: true, described } // the turn refuses with its own sentence

  if (!needsFallbackProcessing(profile, STORED_PICTURE_MIME)) {
    logger.debug('Picture gate: the model reads pictures; nothing to describe', { persona: persona.label, chatId, profileId: profile.id })
    return { ok: true, described }
  }

  const loaded = await loadChatFilesForLLM([...args.fileIds], { provider: profile.provider, operatorReach: true })
  const pictures = loaded.filter(file => isImageFile(file.mimeType) && needsFallbackProcessing(profile, file.mimeType))
  if (pictures.length === 0) {
    logger.debug('Picture gate: no picture among the attachments', { persona: persona.label, chatId, attachments: loaded.length })
    return { ok: true, described }
  }

  const route = await routeFor(repos, userId, profile, chatId, args.tried)
  if (!routeMatches(route, args.expected)) {
    logger.info('Picture gate: the composer showed a different route; nothing sent', {
      persona: persona.label,
      chatId,
      expected: args.expected ?? null,
      kind: route.kind,
      describerProfileId: route.kind === 'described' ? route.describer.profileId : null,
    })
    return { ok: false, refusal: { reason: 'route-changed', route, tried: [...args.tried] } }
  }

  if (route.kind === 'none') {
    // Nobody can describe it: the turn goes without the picture, with a note.
    for (const picture of pictures) {
      described.set(picture.id, {
        type: 'unsupported',
        error: NO_DESCRIBER_NOTE,
        processingMetadata: { originalFilename: picture.filename, originalMimeType: picture.mimeType },
      })
    }
    logger.info('Picture gate: no describer left; the turn goes without the pictures', {
      persona: persona.label,
      chatId,
      pictures: pictures.length,
      tried: args.tried.length,
    })
    return { ok: true, described }
  }
  if (route.kind === 'sees') return { ok: true, described } // unreachable: needsFallbackProcessing said otherwise

  for (const picture of pictures) {
    let result: FallbackResult
    try {
      result = await generateImageDescription(picture, repos, userId, { chatId, singleAttempt: { tried: args.tried } })
    } catch (error) {
      logger.warn('Picture gate: the describe call threw', { persona: persona.label, chatId, attachmentId: picture.id, error: getErrorMessage(error) })
      result = { type: 'unsupported', error: getErrorMessage(error), processingMetadata: { originalFilename: picture.filename, originalMimeType: picture.mimeType } }
    }
    if (result.type === 'image_description') {
      described.set(picture.id, result)
      continue
    }

    const attemptedId = result.processingMetadata?.describeStep?.attemptedProfileId ?? route.describer.profileId
    const tried = [...new Set([...args.tried, attemptedId])]
    const next = await routeFor(repos, userId, profile, chatId, tried)
    let failedName = route.describer.name
    if (attemptedId !== route.describer.profileId) {
      // The order moved between the check and the call; name the one asked.
      const attempted = await readOr(null, () => repos.connections.findById(attemptedId), 'the refusal names the describer that was offered')
      if (attempted) failedName = pictureDescriberOf(attempted, profile).name
    }
    logger.info('Picture gate: the describer could not describe a picture; nothing sent', {
      persona: persona.label,
      chatId,
      attachmentId: picture.id,
      failedProfileId: attemptedId,
      error: result.error,
      nextKind: next.kind,
      nextProfileId: next.kind === 'described' ? next.describer.profileId : null,
    })
    return {
      ok: false,
      refusal: { reason: 'not-described', route: next, tried, failed: { profileId: attemptedId, name: failedName } },
    }
  }

  logger.debug('Picture gate: every picture described', { persona: persona.label, chatId, pictures: pictures.length, describerProfileId: route.describer.profileId })
  return { ok: true, described }
}
