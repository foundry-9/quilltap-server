/**
 * File Attachment Fallback Handling
 *
 * Handles file attachments for providers that don't support them:
 * 1. Text files → Convert to inline text in message
 * 2. Images → Use image description LLM to generate description
 */

import { findPersistedImageDescription } from '@/lib/photos/persisted-image-description'
import { truncateText } from '@/lib/utils/truncate-text'
import { describerFailureOf } from '@/lib/chat/describer-answer'
import { providerCanTransportImages, profileCanReceiveAttachment } from '@/lib/llm/image-transport'
import { imageTransportingProviderNames } from '@/lib/plugins/provider-catalogue'
import { buildFallbackChain } from '@/lib/llm/fallback'
import { trackActivity } from '@/lib/background-jobs/activity-registry'
import { getErrorMessage } from '@/lib/error-utils'
import { damagedVisionChoice, resolveVisionProfile, sendVisionRequest } from '@/lib/llm/vision-request'

import type { ChatMetadata, ConnectionProfile } from '@/lib/schemas/types'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { profileParams } from '@/lib/llm/cheap-llm'
import { isTruncatedFinishReason } from '@/lib/llm/extract-finish-reason'
import { resolveSamplingParams } from '@/lib/llm/sampling-params'
import type { FileAttachment } from '@/lib/llm/base'
import { logger } from '@/lib/logger'
import { getInstanceSettings } from '@/lib/instance-settings'
import { readOr } from '@/lib/database/repositories/read-or'

/**
 * Hard ceiling on a single vision-description call. Uncensored describers can
 * be slow or degraded, and this runs inline while assembling a chat reply — a
 * stalled call would wedge the whole turn. On timeout we drop the image rather
 * than block. Generously sized: real describes finish in seconds.
 */
const IMAGE_DESCRIPTION_TIMEOUT_MS = 60_000

/** The instruction sent to the vision model. Shared with the LLM-call log. */
const IMAGE_DESCRIPTION_INSTRUCTION =
  'Please describe this image in great detail. Include all visible elements, colors, composition, mood, and any text or notable features. Be thorough and descriptive.'

/**
 * The describer: the configured Image Description profile (honoured even when
 * it cannot see, so the refusal can say why), else a profile that can receive
 * images, cheap first — it runs on every unseen image.
 */
async function getImageDescriptionProfile(
  repos: any
): Promise<ConnectionProfile | null> {
  return resolveVisionProfile(repos, { prefer: 'cheap', configured: 'honour' })
}

/**
 * Resolve the configured uncensored vision fallback profile, if any — the
 * Concierge desk's `conciergeSettings.uncensoredVisionProfileId`, as the chat's
 * resolved policy allows it. Returns null when the Concierge is off duty, when
 * the chat is Locked or exempt, when no vision profile is configured, or when
 * the referenced profile no longer exists. Distinct from the primary
 * getter: we never auto-pick a fallback — the user must explicitly opt in by
 * picking one.
 */
async function getUncensoredImageDescriptionProfile(
  repos: any,
  chatId?: string | null
): Promise<ConnectionProfile | null> {
  const chatSettings = await getInstanceSettings()
  // With a chat in hand its state decides (Locked and exempt chats have an
  // empty desk); without one — a file described outside any chat — only the
  // global on-duty switch does.
  const chat: ChatMetadata | null = chatId
    ? await readOr(null, () => repos.chats.findById(chatId), 'only the ordinary describer is asked')
    : null
  if (chatId && !chat) {
    // The chat's state decides, and there is none to ask.
    logger.debug('Only the ordinary describer is asked: the chat is gone or cannot be read', { chatId })
    return null
  }
  const policy = resolveConciergeSettings(chatSettings, chat)
  const id = policy.desk.visionProfileId
  if (!id) {
    logger.debug('Uncensored vision fallback unavailable for this chat', {
      chatId: chatId ?? null,
      conciergeSource: policy.source,
    })
    return null
  }
  const profile = await repos.connections.findById(id)
  return profile ?? null
}

/** Where an image is being described — the chat decides whether the uncensored vision fallback may stand in. */
export interface ImageDescriptionOptions {
  chatId?: string | null
  /**
   * One describe call, no retries (#657). The image goes to the first profile
   * in the describer's own order (`resolveDescriberOrder`) that is not in
   * `tried`, and the result's `describeStep` names the one after it, so a
   * surface that asks the user before each provider (Calliope's composer) can
   * offer the next one by name. Without it the full chain runs, as the Salon's
   * describe always has.
   */
  singleAttempt?: { tried: readonly string[] }
  /**
   * Descriptions already made for this request, by attachment id. An image
   * found here is answered from it and never put to a describer again (the
   * console's picture gate describes before the turn; the turn reuses them).
   */
  described?: ReadonlyMap<string, FallbackResult>
  /**
   * Look at the bytes (#661): skip the reuse of a description on file — the
   * generation prompt or the stored caption — and put the picture to the
   * vision model. `describe_image` with `look: true` asks for this, because a
   * prompt says what was requested, not what the image model drew.
   */
  freshLook?: boolean
}

/**
 * Check if a file attachment needs fallback processing.
 *
 * Two questions have to answer yes before raw bytes are worth sending, and
 * bug 91 was asking only the first:
 *
 *  1. **Does the model read this?** — `profileSupportsMimeType`, which for
 *     images is the operator's per-profile `supportsImageUpload` tick.
 *  2. **Can the plugin put it on the wire?** — `providerCanTransportImages`.
 *     NanoGPT, DeepSeek and OpenAI-Compatible all inherit a base that marks
 *     every attachment failed, so the answer is no however vision-capable the
 *     routed model happens to be.
 *
 * When (1) says yes and (2) says no, the old predicate returned `false`, which
 * suppressed the describer *and* left the bytes for a plugin that discarded
 * them: the model got nothing, and nothing said so. Now that combination
 * routes to the describe-fallback, which is exactly what it's for.
 */
export function needsFallbackProcessing(
  profile: ConnectionProfile,
  mimeType: string
): boolean {
  if (profileCanReceiveAttachment(profile, mimeType)) return false
  if (mimeType.startsWith('image/') && !providerCanTransportImages(profile.provider)) {
    logger.info('[Attachment] Plugin cannot transport images; routing to describe-fallback', {
      profileId: profile.id,
      provider: profile.provider,
      modelName: profile.modelName,
      supportsImageUpload: profile.supportsImageUpload,
    })
  }
  return true
}

/**
 * Check if a MIME type is a text file
 */
export function isTextFile(mimeType: string): boolean {
  return mimeType.startsWith('text/') ||
         mimeType === 'application/json' ||
         mimeType === 'application/xml'
}

/**
 * Check if a MIME type is an image
 */
export function isImageFile(mimeType: string): boolean {
  return mimeType.startsWith('image/')
}

/**
 * Result of processing a file attachment fallback
 */
export interface FallbackResult {
  type: 'text' | 'image_description' | 'unsupported'
  textContent?: string
  imageDescription?: string
  processingMetadata?: {
    usedImageDescriptionLLM?: boolean
    /** True when the uncensored fallback profile produced the description. */
    usedUncensoredFallback?: boolean
    /**
     * Who was asked and how each one failed, in order, when the primary
     * describer did not answer. Present only when at least one stand-in was
     * tried; the first entry is always the primary itself.
     */
    fallbackAttemptTrail?: string[]
    /**
     * A single-attempt describe (`singleAttempt`): the profile this call asked
     * (null when no describer was left to ask) and the next one in the
     * describer's order that has not been tried, or null when none is left.
     */
    describeStep?: { attemptedProfileId: string | null; nextProfileId: string | null }
    /** True when a persisted description/generation-prompt was reused (no vision call). */
    reusedPersistedDescription?: boolean
    descriptionProfileId?: string
    descriptionProvider?: string
    descriptionModel?: string
    originalFilename: string
    originalMimeType: string
  }
  error?: string
}

/**
 * Decode text content from base64 data
 * @param data - Base64 encoded file data
 * @returns Decoded text content
 */
function decodeTextFromBase64(data: string): string {
  try {
    // Decode base64 to UTF-8 string
    return Buffer.from(data, 'base64').toString('utf-8')
  } catch (error) {
    throw new Error(`Failed to decode text file: ${getErrorMessage(error)}`)
  }
}

/**
 * Convert text file to inline message content
 * @param file - File metadata
 * @param base64Data - Base64 encoded file data (already loaded from S3)
 */
export async function convertTextFileToInline(
  file: { filepath: string; filename: string; mimeType: string },
  base64Data: string
): Promise<FallbackResult> {
  try {
    const content = decodeTextFromBase64(base64Data)

    // Format the text with a header
    const textContent = `[User attached text file: ${file.filename}]\n\n${content}\n\n[End of attached file]`

    return {
      type: 'text',
      textContent,
      processingMetadata: {
        originalFilename: file.filename,
        originalMimeType: file.mimeType,
      },
    }
  } catch (error) {
    logger.error('[Text Fallback] Failed to convert text file', {
      filename: file.filename,
      mimeType: file.mimeType,
    }, error instanceof Error ? error : new Error(String(error)))

    return {
      type: 'unsupported',
      error: `Failed to process text file: ${getErrorMessage(error)}`,
      processingMetadata: {
        originalFilename: file.filename,
        originalMimeType: file.mimeType,
      },
    }
  }
}

/**
 * The failure shape every describe attempt shares: which describer was asked,
 * which file, and what went wrong.
 */
function unsupportedResult(
  profile: ConnectionProfile,
  file: FileAttachment,
  error: string
): FallbackResult {
  return {
    type: 'unsupported',
    error,
    processingMetadata: {
      originalFilename: file.filename,
      originalMimeType: file.mimeType,
      descriptionProfileId: profile.id,
      descriptionProvider: profile.provider,
      descriptionModel: profile.modelName,
    },
  }
}

/**
 * Run one describe attempt against a specific vision profile. Pure helper:
 * does not consult chat settings or pick a profile. Caller is responsible for
 * deciding whether to retry against a fallback profile.
 */
async function describeImageWithProfile(
  file: FileAttachment,
  imageDescProfile: ConnectionProfile,
  repos: any,
  userId: string,
  chatId?: string | null
): Promise<FallbackResult> {
  try {
    // Get parameters from profile, with sensible defaults for description task
    const modelParams = profileParams(imageDescProfile) ?? {}
    const sampling = resolveSamplingParams(modelParams)
    const temperature = sampling.temperature ?? 0.7
    let maxTokens = sampling.maxTokens ?? 1000
    const topP = sampling.topP

    // Detect reasoning models (o1, o3, gpt-5) which need more tokens
    // They use internal reasoning tokens that don't appear in output
    const isReasoningModel = imageDescProfile.modelName.toLowerCase().match(/o1|o3|gpt-5|reasoning/)
    if (isReasoningModel && maxTokens < 4000) {
      logger.warn('[Image Fallback] Reasoning model detected, increasing maxTokens from ' + maxTokens + ' to 4000')
      maxTokens = 4000
    }

    // The shared vision request: capability check (both halves — a describer
    // whose plugin drops the bytes would answer from the prompt alone and
    // invent a picture), transport shrink, a hard timeout so a slow describer
    // can never wedge the inline reply, the IMAGE_DESCRIPTION log row, and the
    // arrival check (bug 116) — which has to run ahead of every content check
    // below, because the failure it catches produces the healthiest-looking
    // response in the file. The caller persists whatever we return onto
    // `files.description`, from where it short-circuits every future reader,
    // so a wrong answer here is permanent.
    const sent = await sendVisionRequest({
      profile: imageDescProfile,
      repos,
      userId,
      attachment: file,
      instruction: IMAGE_DESCRIPTION_INSTRUCTION,
      sampling: { temperature, maxTokens, topP },
      timeoutMs: IMAGE_DESCRIPTION_TIMEOUT_MS,
      logType: 'IMAGE_DESCRIPTION',
      chatId,
    })

    if (!sent.ok) {
      switch (sent.refusal) {
        case 'model-cannot-read':
          return unsupportedResult(
            imageDescProfile,
            file,
            `Image description profile (${imageDescProfile.provider} ${imageDescProfile.modelName}) does not support image files`
          )
        case 'plugin-cannot-send': {
          // The providers named are the installed plugins whose attachment
          // declaration carries an image/* MIME type (the provider catalogue).
          const transporting = imageTransportingProviderNames()
          logger.debug('[FileAttachmentFallback] Describer plugin cannot send images', {
            provider: imageDescProfile.provider,
            transporting,
          })
          return unsupportedResult(
            imageDescProfile,
            file,
            `Image description profile (${imageDescProfile.provider} ${imageDescProfile.modelName}) cannot send images — the ${imageDescProfile.provider} plugin does not forward image attachments. Pick a describer on a provider that does${transporting.length > 0 ? ` (${transporting.join(', ')})` : ''}.`
          )
        }
        case 'image-not-received':
          return unsupportedResult(
            imageDescProfile,
            file,
            `Image description profile (${imageDescProfile.provider} ${imageDescProfile.modelName}) did not process the image — ${sent.detail}. Pick a describer on a model that genuinely reads images; a gateway may accept an image and route to a model that ignores it.`
          )
        default:
          return unsupportedResult(imageDescProfile, file, sent.detail)
      }
    }
    const response = sent.response

    // Check for empty or invalid responses
    const trimmedContent = response.content.trim()

    if (trimmedContent.length === 0) {
      logger.error('[Image Fallback] Empty response from image description LLM', {
        provider: imageDescProfile.provider,
        model: imageDescProfile.modelName,
        filename: file.filename,
        mimeType: file.mimeType,
        finishReason: response.finishReason ?? null,
        contentLength: response.content.length,
        completionTokens: response.usage?.completionTokens ?? null,
      })

      // Check if this is a reasoning model that hit the token limit
      if (isTruncatedFinishReason(response.finishReason) && isReasoningModel) {
        return unsupportedResult(
          imageDescProfile,
          file,
          `Image description failed - ${imageDescProfile.modelName} is a reasoning model that used all ${response.usage?.completionTokens || maxTokens} tokens for internal reasoning and didn't output a description. Reasoning models are expensive and slow for this task. Switch to gpt-4o-mini, a Claude Haiku model, or gemini-2.0-flash instead.`
        )
      }

      // Generic empty response error
      return unsupportedResult(
        imageDescProfile,
        file,
        `Image could not be processed - ${imageDescProfile.provider} ${imageDescProfile.modelName} returned empty response. The model may not support vision. Try using gpt-4o-mini, a Claude Haiku model, or gemini-2.0-flash as your image description profile.`
      )
    }

    // A refusal or an error that came back as an ordinary answer. Told by the
    // stop reason and how the answer opens, never by a word inside it: a
    // description of an error dialog says "error".
    const failure = describerFailureOf({ content: trimmedContent, finishReason: response.finishReason })
    logger.debug('[Image Fallback] Judged the describer\'s answer', {
      profileId: imageDescProfile.id,
      failure,
      finishReason: response.finishReason ?? null,
      contentLength: trimmedContent.length,
    })
    if (failure) {
      logger.warn('[Image Fallback] Suspicious response from image description LLM', {
        failure,
        finishReason: response.finishReason ?? null,
        contentLength: response.content.length,
        provider: imageDescProfile.provider,
        model: imageDescProfile.modelName
      })

      return unsupportedResult(
        imageDescProfile,
        file,
        `The image description profile responded with: "${truncateText(trimmedContent, 100, { ellipsis: '' })}...". This appears to be an error rather than an image description. The model may not support images or there's a parameter mismatch. Try using gpt-4o-mini, a Claude Haiku model, or gemini-2.0-flash.`
      )
    }

    logger.info('[Image Fallback] Successfully generated description', {
      filename: file.filename,
      descriptionLength: trimmedContent.length,
      profileId: imageDescProfile.id,
    })

    return {
      type: 'image_description',
      imageDescription: response.content,
      processingMetadata: {
        usedImageDescriptionLLM: true,
        descriptionProfileId: imageDescProfile.id,
        descriptionProvider: imageDescProfile.provider,
        descriptionModel: imageDescProfile.modelName,
        originalFilename: file.filename,
        originalMimeType: file.mimeType,
      },
    }
  } catch (error) {
    logger.error('[Image Fallback] Error generating description:', {}, error instanceof Error ? error : new Error(String(error)))
    // sendVisionRequest has already logged the failed/timed-out call.
    return unsupportedResult(
      imageDescProfile,
      file,
      `Failed to generate image description: ${getErrorMessage(error)}`
    )
  }
}

/**
 * A description already on file for this attachment, as a fallback result —
 * the generation's revised prompt, its prompt, then the stored caption
 * (`findPersistedImageDescription`) — or null when there is none or the
 * lookup fails.
 */
async function reusePersistedDescription(file: FileAttachment, repos: any): Promise<FallbackResult | null> {
  try {
    // The attachment id is a link id: its meta holds the generation record,
    // the link (or an older file's row) the caption (refactor 4.17 Phase 8).
    const persisted = file.id ? await findPersistedImageDescription(file.id, repos) : null
    const reused = persisted?.text
    if (persisted && reused) {
      logger.info('[Image Fallback] Reusing persisted description (no vision call)', {
        fileId: file.id,
        source: persisted.source,
        descriptionLength: reused.length,
      })
      return {
        type: 'image_description',
        imageDescription: reused,
        processingMetadata: {
          usedImageDescriptionLLM: false,
          reusedPersistedDescription: true,
          originalFilename: file.filename,
          originalMimeType: file.mimeType,
        },
      }
    }
  } catch (err) {
    logger.warn('[Image Fallback] Persisted-description lookup failed; falling back to vision', {
      fileId: file.id,
      error: getErrorMessage(err),
    })
  }
  return null
}

/**
 * Generate image description using the configured vision profile, with an
 * automatic fallback to the Concierge's `uncensoredVisionProfileId` when the primary
 * refuses or returns an unusable response. The fallback only runs when the
 * user has explicitly configured one — there's no auto-pick at the fallback
 * layer.
 */
export async function generateImageDescription(
  file: FileAttachment,
  repos: any,
  userId: string,
  options: ImageDescriptionOptions = {}
): Promise<FallbackResult> {
  // Reading an image with a vision model is image work — it lights "Img" for
  // as long as the call takes, the same as generating one. The persisted-
  // description shortcut below returns fast enough not to register as a blip.
  return trackActivity('image', async () => {
    try {
      return await runGenerateImageDescription(file, repos, userId, options)
    } catch (error) {
      // A damaged choice of describer costs the picture its description, not
      // the reply, the upload or the attachment it came with.
      const reason = damagedVisionChoice(error)
      if (!reason) throw error
      logger.warn('[Image Fallback] The saved image description profile is damaged; no describer asked', {
        fileId: file.id,
        chatId: options.chatId ?? null,
        error: getErrorMessage(error),
      })
      return {
        type: 'unsupported',
        error: reason,
        processingMetadata: { originalFilename: file.filename, originalMimeType: file.mimeType },
      }
    }
  })
}

async function runGenerateImageDescription(
  file: FileAttachment,
  repos: any,
  userId: string,
  options: ImageDescriptionOptions
): Promise<FallbackResult> {
  // A description this request already made (the console's picture gate).
  const already = file.id ? options.described?.get(file.id) : undefined
  if (already) {
    logger.debug('[Image Fallback] Reusing this request\'s description (no vision call)', {
      fileId: file.id,
      type: already.type,
    })
    return already
  }

  // Reuse a persisted description before spending a (slow, uncensored) vision
  // call. Images Quilltap generated already carry the exact prompt that made
  // them — the most faithful description available, and free — so we prefer
  // that. User uploads may have been auto-described earlier (the link's
  // caption, else an older file's row description).
  // Either way, this takes the vision call off the inline reply path entirely.
  if (options.freshLook) {
    logger.debug('[Image Fallback] Fresh look asked for; not reusing a persisted description', {
      fileId: file.id,
    })
  } else {
    const reused = await reusePersistedDescription(file, repos)
    if (reused) return reused
  }

  if (options.singleAttempt) {
    return describeWithSingleAttempt(file, repos, userId, options.chatId, options.singleAttempt.tried)
  }

  // Get image description profile
  const imageDescProfile = await getImageDescriptionProfile(repos)

  if (!imageDescProfile) {
    return {
      type: 'unsupported',
      error: 'No image description profile available. Configure one in Settings → Chat Settings → Image Description Profile',
      processingMetadata: {
        originalFilename: file.filename,
        originalMimeType: file.mimeType,
      },
    }
  }

  const primaryResult = await describeImageWithProfile(file, imageDescProfile, repos, userId, options.chatId)
  if (primaryResult.type === 'image_description') {
    return primaryResult
  }

  // The describer failed. Three escapes, in this order:
  //
  //   1. the primary's own fallback chain — an *availability* answer;
  //   2. the configured uncensored describer — a *content* answer, and the
  //      long-standing escape hatch for a refusal;
  //   3. that profile's own chain, run dangerous so a tier pick stays cleared.
  //
  // The chain comes first because it is cheaper to be right about: a describer
  // that is rate-limited or misconfigured is not a content problem, and
  // spending the uncensored profile on it wastes the one escape that can
  // actually answer a refusal.
  const attemptTrail: string[] = [
    `${imageDescProfile.name}: ${primaryResult.error ?? 'failed'}`,
  ]

  const chainResult = await describeViaFallbackChain(
    file, imageDescProfile, repos, userId,
    { dangerous: false, alreadyTried: [imageDescProfile.id], chatId: options.chatId },
    attemptTrail
  )
  if (chainResult) return chainResult

  // Primary and its understudies failed/refused. If an uncensored fallback is
  // configured and it's a *different* profile, give it a shot.
  const fallbackProfile = await getUncensoredImageDescriptionProfile(repos, options.chatId)
  if (!fallbackProfile || fallbackProfile.id === imageDescProfile.id) {
    return withAttemptTrail(primaryResult, attemptTrail)
  }

  logger.info('[Image Fallback] Primary profile failed, retrying with uncensored fallback', {
    primaryProfileId: imageDescProfile.id,
    fallbackProfileId: fallbackProfile.id,
    primaryError: primaryResult.error,
    chainAttempts: attemptTrail.length - 1,
  })

  const fallbackResult = await describeImageWithProfile(file, fallbackProfile, repos, userId, options.chatId)
  if (fallbackResult.type === 'image_description') {
    return {
      ...fallbackResult,
      processingMetadata: fallbackResult.processingMetadata
        ? {
            ...fallbackResult.processingMetadata,
            usedUncensoredFallback: true,
            fallbackAttemptTrail: attemptTrail,
          }
        : undefined,
    }
  }

  attemptTrail.push(`${fallbackProfile.name}: ${fallbackResult.error ?? 'failed'}`)

  // The uncensored describer is a connection profile like any other and
  // carries its own understudy. Its chain runs dangerous — whatever refused
  // the primary would refuse a mainstream stand-in too.
  const uncensoredChainResult = await describeViaFallbackChain(
    file, fallbackProfile, repos, userId,
    { dangerous: true, alreadyTried: [imageDescProfile.id, fallbackProfile.id], chatId: options.chatId },
    attemptTrail
  )
  if (uncensoredChainResult) {
    return {
      ...uncensoredChainResult,
      processingMetadata: uncensoredChainResult.processingMetadata
        ? { ...uncensoredChainResult.processingMetadata, usedUncensoredFallback: true }
        : undefined,
    }
  }

  // Everything failed — return the primary's error since that's what the user
  // configured first, but annotate what else was tried.
  return {
    ...primaryResult,
    error: `${primaryResult.error ?? 'Primary failed'} (uncensored fallback also failed: ${fallbackResult.error ?? 'unknown'})`,
    processingMetadata: primaryResult.processingMetadata
      ? { ...primaryResult.processingMetadata, fallbackAttemptTrail: attemptTrail }
      : undefined,
  }
}

/**
 * Every profile the describe step may ask, in the order the full chain asks
 * them: the describer, its understudy and automatic same-or-better-tier pick,
 * then (where the chat allows it) the Concierge's uncensored vision profile,
 * its understudy and its pick. Each profile appears once. Reads only — no
 * provider is called. The same pieces the full chain walks, in the same
 * order, so a single-attempt describe and the chain never disagree about who
 * comes next.
 */
export async function resolveDescriberOrder(
  repos: any,
  userId: string,
  options: { chatId?: string | null } = {}
): Promise<ConnectionProfile[]> {
  const order: ConnectionProfile[] = []
  const seen = new Set<string>()
  const add = (profile: ConnectionProfile) => {
    if (seen.has(profile.id)) return
    seen.add(profile.id)
    order.push(profile)
  }
  const chainOf = async (primary: ConnectionProfile, dangerous: boolean, alreadyTried: string[]) => {
    try {
      const chain = await buildFallbackChain(primary, repos, {
        userId,
        purpose: 'vision',
        dangerous,
        needsVision: true,
        needsTools: false,
        alreadyTried,
      })
      for (const candidate of chain) {
        if (candidate.profile.id !== primary.id) add(candidate.profile)
      }
    } catch (err) {
      logger.warn('[Image Fallback] Could not build a fallback chain while ordering the describers', {
        primaryProfileId: primary.id,
        error: getErrorMessage(err),
      })
    }
  }

  const describer = await getImageDescriptionProfile(repos)
  if (describer) {
    add(describer)
    await chainOf(describer, false, [describer.id])
  }
  const uncensored = await getUncensoredImageDescriptionProfile(repos, options.chatId)
  if (uncensored && uncensored.id !== describer?.id) {
    add(uncensored)
    // Everyone already in the order counts as claimed, so the tier pick
    // offers someone new rather than a profile already listed.
    await chainOf(uncensored, true, Array.from(seen))
  }

  logger.debug('[Image Fallback] Describer order resolved', {
    chatId: options.chatId ?? null,
    order: order.map(p => ({ profileId: p.id, name: p.name, provider: p.provider })),
  })
  return order
}

/**
 * The first profile in the describer's order that is not in `tried`, or null
 * when none is left (or no profile can describe at all).
 */
export async function resolveNextDescriber(
  repos: any,
  userId: string,
  options: { chatId?: string | null; tried: readonly string[] }
): Promise<ConnectionProfile | null> {
  const tried = new Set(options.tried)
  const next = (await resolveDescriberOrder(repos, userId, { chatId: options.chatId })).find(p => !tried.has(p.id)) ?? null
  logger.debug('[Image Fallback] Next describer resolved', {
    chatId: options.chatId ?? null,
    tried: options.tried.length,
    nextProfileId: next?.id ?? null,
  })
  return next
}

/**
 * One describe call (`singleAttempt`, #657): the first describer in order not
 * yet tried, and no retry. The result names the next untried one in
 * `describeStep`, for the caller to offer.
 */
async function describeWithSingleAttempt(
  file: FileAttachment,
  repos: any,
  userId: string,
  chatId: string | null | undefined,
  tried: readonly string[]
): Promise<FallbackResult> {
  const triedSet = new Set(tried)
  const untried = (await resolveDescriberOrder(repos, userId, { chatId })).filter(p => !triedSet.has(p.id))
  const attempt = untried[0] ?? null
  const next = untried[1] ?? null

  if (!attempt) {
    logger.debug('[Image Fallback] Single attempt: no describer left to ask', {
      fileId: file.id,
      tried: tried.length,
    })
    return {
      type: 'unsupported',
      error: tried.length > 0
        ? 'Every image description profile has been tried; the picture could not be described.'
        : 'No image description profile available. Configure one in Settings → Chat Settings → Image Description Profile',
      processingMetadata: {
        originalFilename: file.filename,
        originalMimeType: file.mimeType,
        describeStep: { attemptedProfileId: null, nextProfileId: null },
      },
    }
  }

  logger.info('[Image Fallback] Single attempt: asking one describer', {
    fileId: file.id,
    profileId: attempt.id,
    profileName: attempt.name,
    provider: attempt.provider,
    tried: tried.length,
    nextProfileId: next?.id ?? null,
  })
  const result = await describeImageWithProfile(file, attempt, repos, userId, chatId)
  logger.debug('[Image Fallback] Single attempt finished', {
    fileId: file.id,
    profileId: attempt.id,
    described: result.type === 'image_description',
  })
  return {
    ...result,
    processingMetadata: {
      ...(result.processingMetadata ?? { originalFilename: file.filename, originalMimeType: file.mimeType }),
      describeStep: { attemptedProfileId: attempt.id, nextProfileId: next?.id ?? null },
    },
  }
}

/** Attach the attempt trail to a result without disturbing anything else on it. */
function withAttemptTrail(result: FallbackResult, attemptTrail: string[]): FallbackResult {
  if (attemptTrail.length <= 1 || !result.processingMetadata) return result
  return {
    ...result,
    processingMetadata: { ...result.processingMetadata, fallbackAttemptTrail: attemptTrail },
  }
}

/**
 * Walk a describer profile's fallback chain, returning the first description
 * that comes back — or null when nobody could produce one.
 *
 * `needsVision: true` is the load-bearing flag: a stand-in must both accept
 * image uploads (`supportsImageUpload`) and have a plugin that actually puts
 * the bytes on the wire (`providerCanTransportImages`). A describer that
 * silently drops the image would answer from the prompt alone and invent a
 * picture — which is worse than failing.
 */
async function describeViaFallbackChain(
  file: FileAttachment,
  primary: ConnectionProfile,
  repos: any,
  userId: string,
  opts: { dangerous: boolean; alreadyTried: string[]; chatId?: string | null },
  attemptTrail: string[]
): Promise<FallbackResult | null> {
  let chain
  try {
    chain = await buildFallbackChain(primary, repos, {
      userId,
      purpose: 'vision',
      dangerous: opts.dangerous,
      needsVision: true,
      needsTools: false,
      alreadyTried: opts.alreadyTried,
    })
  } catch (err) {
    logger.warn('[Image Fallback] Could not build a fallback chain for the describer', {
      primaryProfileId: primary.id,
      error: getErrorMessage(err),
    })
    return null
  }

  for (const candidate of chain) {
    if (candidate.profile.id === primary.id) continue

    logger.info('[Image Fallback] Trying a describer stand-in', {
      primaryProfileId: primary.id,
      standInProfileId: candidate.profile.id,
      standInName: candidate.profile.name,
      standInProvider: candidate.profile.provider,
      kind: candidate.kind,
      dangerous: opts.dangerous,
    })

    const result = await describeImageWithProfile(file, candidate.profile, repos, userId, opts.chatId)
    if (result.type === 'image_description') {
      logger.info('[Image Fallback] Describer stand-in answered', {
        standInProfileId: candidate.profile.id,
        standInName: candidate.profile.name,
        kind: candidate.kind,
      })
      return {
        ...result,
        processingMetadata: result.processingMetadata
          ? { ...result.processingMetadata, fallbackAttemptTrail: attemptTrail }
          : undefined,
      }
    }

    attemptTrail.push(`${candidate.profile.name}: ${result.error ?? 'failed'}`)
  }

  return null
}

/**
 * Process file attachment with fallback
 */
export async function processFileAttachmentFallback(
  file: { id: string; filepath: string; filename: string; mimeType: string; size: number },
  fileAttachment: FileAttachment,
  profile: ConnectionProfile,
  repos: any,
  userId: string,
  options: ImageDescriptionOptions = {}
): Promise<FallbackResult> {
  // Check if file needs fallback processing
  if (!needsFallbackProcessing(profile, file.mimeType)) {
    // No fallback needed - provider supports this file type
    return {
      type: 'unsupported',
      processingMetadata: {
        originalFilename: file.filename,
        originalMimeType: file.mimeType,
      },
    }
  }

  // Handle text files
  if (isTextFile(file.mimeType)) {
    // Use the already-loaded base64 data from fileAttachment
    if (!fileAttachment.data) {
      return {
        type: 'unsupported',
        error: 'Text file data was not loaded - file may be missing or inaccessible',
        processingMetadata: {
          originalFilename: file.filename,
          originalMimeType: file.mimeType,
        },
      }
    }
    return await convertTextFileToInline(file, fileAttachment.data)
  }

  // Handle images
  if (isImageFile(file.mimeType)) {
    return await generateImageDescription(fileAttachment, repos, userId, options)
  }

  // Unsupported file type
  return {
    type: 'unsupported',
    error: `File type ${file.mimeType} is not supported by provider ${profile.provider} and no fallback is available`,
    processingMetadata: {
      originalFilename: file.filename,
      originalMimeType: file.mimeType,
    },
  }
}

/**
 * Format fallback result as message content prefix
 */
export function formatFallbackAsMessagePrefix(result: FallbackResult): string {
  if (result.type === 'text' && result.textContent) {
    return result.textContent + '\n\n'
  }

  if (result.type === 'image_description' && result.imageDescription) {
    return `[Image: ${result.processingMetadata?.originalFilename || 'Unknown'}]\n\nImage Description (generated by AI):\n${result.imageDescription}\n\n`
  }

  if (result.type === 'unsupported' && result.error) {
    const filename = result.processingMetadata?.originalFilename || 'Unknown file'
    return `⚠️ Attachment Processing Failed: ${filename}\n${result.error}\n\n`
  }

  return ''
}
