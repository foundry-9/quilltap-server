/**
 * How long a crafted image prompt may be, asked of the image provider's plugin.
 *
 * Every image prompt Quilltap has a cheap LLM write is sized here, and nowhere
 * else: the plugin's declared `maxPromptBytes` (its image constraints, read
 * through the provider catalogue so a legacy name such as `GOOGLE_IMAGEN`
 * finds its plugin), or {@link DEFAULT_IMAGE_PROMPT_TARGET_LENGTH} when the
 * plugin declares none or no installed plugin answers to the name. The host
 * keeps no per-provider table (#620: the old one knew three names, and every
 * other provider was told "Target length: undefined").
 *
 * Design: docs/developer/features/complete/refactor-4-17-profile-kernel.md §5.10, §8
 * decision 17.
 *
 * @module image-gen/prompt-length
 */

import { providerImageConstraints } from '@/lib/plugins/provider-catalogue'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'

/**
 * The crafting target for an image provider whose plugin declares no prompt
 * limit. 4,000 characters is what prompt crafting for OpenAI was always given
 * (the one bundled provider the old table sized under its current name), so
 * OpenAI is unchanged; it is also the limit Z.AI declares.
 */
export const DEFAULT_IMAGE_PROMPT_TARGET_LENGTH = 4000

/**
 * The most a story-background prompt is asked to be: an atmospheric scene
 * reads best short, whatever the provider would accept. A provider that
 * declares a lower limit gets its own.
 */
export const SCENE_PROMPT_GUIDANCE_LIMIT = 1200

/**
 * The plugin's declared prompt limit, or undefined. Never throws: a length
 * that cannot be read must not stop a prompt being crafted, so a failed read
 * is logged and answers undefined (the default applies).
 */
function declaredPromptLimit(provider: string): number | undefined {
  let declared: unknown
  try {
    declared = providerImageConstraints(provider)?.maxPromptBytes
  } catch (error) {
    logger.warn('[ImagePromptLength] Could not read the provider\'s prompt limit; using the default', {
      provider,
      error: getErrorMessage(error),
    })
    return undefined
  }
  return typeof declared === 'number' && Number.isFinite(declared) && declared > 0 ? Math.floor(declared) : undefined
}

/**
 * The length, in characters, an image prompt for this provider is crafted to
 * and cut at: the plugin's declared `maxPromptBytes`, else the default.
 * Always a positive number.
 */
export function imagePromptTargetLength(provider: string): number {
  const declared = declaredPromptLimit(provider)
  const targetLength = declared ?? DEFAULT_IMAGE_PROMPT_TARGET_LENGTH
  logger.debug('[ImagePromptLength] Crafting target resolved', {
    provider,
    targetLength,
    source: declared === undefined ? 'default' : 'plugin',
  })
  return targetLength
}

/**
 * The length a story-background prompt is asked to stay under: the lesser of
 * {@link SCENE_PROMPT_GUIDANCE_LIMIT} and the provider's crafting target, so
 * Grok (which declares 8,000) is asked for 1,200.
 */
export function scenePromptGuidanceLength(provider: string): number {
  return Math.min(SCENE_PROMPT_GUIDANCE_LIMIT, imagePromptTargetLength(provider))
}
