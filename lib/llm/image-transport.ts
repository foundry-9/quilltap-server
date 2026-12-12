/**
 * Image transport capability — can this provider's plugin actually put image
 * bytes on the wire?
 *
 * This is a *different* question from "is this model vision-capable", and
 * conflating the two is what bug 91 was. A connection profile's
 * `supportsImageUpload` flag answers the model question: the operator ticks it
 * because `deepseek-v4-flash-vision-exp` really does read pictures. It says
 * nothing about whether the plugin routing to that model serialises an
 * `image_url` part — and three of ours don't (NanoGPT, DeepSeek and
 * OpenAI-Compatible all inherit a base that marks every attachment failed).
 *
 * When the two disagree, the old code took the profile's word for it: the
 * describe-fallback was suppressed *and* the plugin dropped the bytes, so the
 * model received nothing at all and nothing said so. Both halves have to
 * agree before raw bytes are worth sending.
 *
 * The plugin's declaration (`attachmentSupport` on its text part) is the
 * source of truth, read through the provider catalogue
 * (`lib/plugins/provider-catalogue.ts`). This module is server-only because
 * the catalogue reads the plugin registry.
 *
 * @module llm/image-transport
 */

import { logger } from '@/lib/logger';
import { providerAttachmentSupport } from '@/lib/plugins/provider-catalogue';
import { profileSupportsMimeType } from '@/lib/llm/connection-profile-utils';

/**
 * True when the provider's plugin can serialise image attachments into its
 * request payload: its declaration supports attachments with at least one
 * `image/*` MIME type. A provider no installed plugin answers to (a
 * third-party plugin since removed, or the registry before plugins load)
 * returns `true`, so a vision plugin isn't crippled by our ignorance of it.
 */
export function providerCanTransportImages(provider: string): boolean {
  const support = providerAttachmentSupport(provider.toUpperCase());
  if (!support) {
    logger.debug('[ImageTransport] No attachment declaration for provider; assuming it can send images', { provider });
    return true;
  }
  return (
    support.supportsAttachments === true &&
    (support.supportedMimeTypes ?? []).some(t => t.startsWith('image/'))
  );
}

/**
 * Can this profile actually *receive* an attachment of this MIME type?
 *
 * The single predicate behind every "should we send the bytes, or describe
 * them?" decision in the codebase. Two questions, and both have to answer yes:
 *
 *  1. **Does the model read this?** — `profileSupportsMimeType`, which for
 *     images is the operator's per-profile `supportsImageUpload` tick and for
 *     everything else is the provider's capability map.
 *  2. **Can the plugin put it on the wire?** — `providerCanTransportImages`,
 *     for images only. See the module note above for why these are different
 *     questions (bug 91).
 *
 * Callers who ask the *negative* — "does this need the describe-fallback?" —
 * want `needsFallbackProcessing` in `lib/chat/file-attachment-fallback.ts`,
 * which delegates here and logs the disagreement case.
 */
export function profileCanReceiveAttachment(
  profile: { provider: string; supportsImageUpload?: boolean | null; baseUrl?: string | null },
  mimeType: string
): boolean {
  if (!profileSupportsMimeType(profile as never, mimeType)) return false
  if (mimeType.startsWith('image/') && !providerCanTransportImages(profile.provider)) return false
  return true
}
