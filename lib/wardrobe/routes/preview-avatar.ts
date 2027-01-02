/**
 * Wardrobe Avatar Preview API v1
 *
 * POST /api/v1/wardrobe?action=preview-avatar (formerly the
 * `/api/v1/wardrobe/preview-avatar` path, removed in 4.14)
 *
 * Generates a one-off character avatar against an arbitrary equipped-slot
 * snapshot the dialog is showing. The result is saved as a regular generated
 * image (so the user can download it from the dialog), but is NOT persisted
 * onto the character's `avatarOverrides` or any chat's `characterAvatars`.
 * Out-of-chat avatars never overwrite the canonical character avatar.
 *
 * It is drawn the way the chat avatar job draws one: the same profile choice
 * (`resolveAvatarImageProfile`), the same prompt, the same portrait shape from
 * the shared params builder, the same logged attempt, and the Concierge's
 * image failover — a refusal is retried once on an uncensored understudy
 * while the Concierge is on duty. There is no chat, so nothing is announced
 * and no ledger is kept; the trail comes back in the response instead. The
 * dangerous-content pre-screen is still skipped: the operator chose the model
 * and the outfit by hand.
 *
 * Body: { characterId, equippedSlots, imageProfileId? }
 *
 * Response: { fileId, url, mimeType, prompt, rerouted, trail }
 */

import { z } from 'zod';
import type { RequestContext } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { badRequest, errorResponse, storeWriteErrorResponse, serverError } from '@/lib/api/responses';
import { buildCharacterAvatarPrompt } from '@/lib/image-gen/avatar-prompt';
import { outwardOf, OPERATOR_VIEWER } from '@/lib/characters/outward';
import { resolveAesthetic } from '@/lib/image-gen/aesthetic';
import { resolveAvatarImageProfile } from '@/lib/image-gen/profile-resolution';
import { describeKeyFailure, resolveProfileApiKey } from '@/lib/profiles/resolve-api-key';
import { decodeProviderImage, makeLoggedImageAttempt } from '@/lib/image-gen/image-attempt';
import { linkMetaForGenerated, type GeneratedPicture } from '@/lib/files/generated-file-row';
import { storedFileUrl } from '@/lib/files/stored-file-ref';
import { saveFileToCharacterGallery } from '@/lib/photos/character-gallery-service';
import { trackActivity } from '@/lib/background-jobs/activity-registry';
import {
  getCharacterVaultStore,
  guardCharacterVault,
  writeCharacterAvatarToVault,
} from '@/lib/file-storage/character-vault-bridge';
import { resolveConciergeSettings } from '@/lib/concierge/resolver';
import {
  generateImageWithConciergeFailover,
  getConciergeTrail,
} from '@/lib/services/dangerous-content/image-failover';
import type { ImageProfile } from '@/lib/schemas/types';
import { EquippedSlotsSchema } from '@/lib/schemas/wardrobe.types';
import { getInstanceSettings } from '@/lib/instance-settings';

const LOG_CONTEXT = 'api.v1.wardrobe.preview-avatar';

const previewAvatarSchema = z.object({
  characterId: z.string().min(1, 'characterId is required'),
  equippedSlots: EquippedSlotsSchema,
  imageProfileId: z.string().min(1).optional(),
});

const NO_IMAGE_PROFILE_MESSAGE =
  'No image profile is configured. Set one in Settings → Images before generating avatars.';

const handlePreviewAvatar = async (req: Request, { user, repos }: RequestContext) => {
  let parsed: z.infer<typeof previewAvatarSchema>;
  try {
    parsed = previewAvatarSchema.parse(await req.json());
  } catch (err) {
    if (err instanceof z.ZodError) {
      return badRequest(err.issues.map((e) => e.message).join(', '));
    }
    throw err;
  }

  const { characterId, equippedSlots, imageProfileId } = parsed;

  const character = await repos.characters.findById(characterId);
  if (!character) {
    return badRequest('Character not found');
  }

  // The one-shot pick, else the user's default — each checked for usability
  // (an API key, or a provider that needs none).
  const imageProfile = (await resolveAvatarImageProfile(repos, {
    override: imageProfileId ?? null,
  })) as ImageProfile | null;
  if (!imageProfile) {
    return badRequest(NO_IMAGE_PROFILE_MESSAGE);
  }

  // The key the profile sends: its stored key, or '' when its provider needs none.
  const key = await resolveProfileApiKey(repos, imageProfile);
  if (!key.ok && key.reason === 'no-key') {
    return badRequest(NO_IMAGE_PROFILE_MESSAGE);
  }
  if (!key.ok) {
    return badRequest(key.reason === 'key-off' ? describeKeyFailure(key) : 'API key for image profile is missing or invalid');
  }

  // Before a provider is paid for a portrait that the vault could not keep.
  try {
    await guardCharacterVault(characterId, 'avatar preview');
  } catch (error) {
    const refused = storeWriteErrorResponse(error);
    if (refused) return refused;
    throw error;
  }

  // Aurora character aesthetic (global tier — a preview has no project context).
  const characterAesthetic = await resolveAesthetic({ kind: 'aurora' });

  // A preview is drawn outside any chat: the character as themself.
  const { prompt, hasAppearance, leafCounts } = await buildCharacterAvatarPrompt(
    repos,
    { characterId: character.id, outward: outwardOf(character, OPERATOR_VIEWER) },
    { equippedSlots, characterAesthetic },
  );

  if (!hasAppearance) {
    return badRequest(
      'No appearance data available — add a physical description or equip wardrobe items first',
    );
  }

  logger.debug('[Avatar Preview] Generating preview', {
    context: LOG_CONTEXT,
    characterId,
    profileId: imageProfile.id,
    profileOverride: !!imageProfileId,
    leafCounts,
  });

  // No chat: the global Concierge policy decides whether a refusal may fail
  // over; there is no Locked state to honour and nothing to announce.
  const chatSettings = await getInstanceSettings({ require: ['conciergeSettings'] });
  const conciergePolicy = resolveConciergeSettings(chatSettings, null);

  // Portrait through the shared builder, so the preview shows what the profile
  // actually produces — LoRAs, residual options and all — mapped onto the
  // provider's own shape mechanism, exactly as the chat avatar job asks.
  const attempt = makeLoggedImageAttempt({
    userId: user.id,
    logType: 'IMAGE_GENERATION',
    prompt,
    primaryProfileId: imageProfile.id,
    characterId,
    params: {
      overrides: { n: 1, style: 'natural' },
      orientation: 'portrait',
      logContext: { context: LOG_CONTEXT, characterId },
    },
  });

  let failover;
  try {
    failover = await generateImageWithConciergeFailover(
      { profile: imageProfile, apiKey: key.apiKey },
      attempt,
      { userId: user.id, chatId: null, purpose: 'avatar', conciergePolicy },
    );
  } catch (error) {
    const trail = getConciergeTrail(error);
    const refused = !!trail && trail.some((row) => row.outcome === 'refused');
    logger.warn('[Avatar Preview] Image generation failed', {
      context: LOG_CONTEXT,
      characterId,
      error: getErrorMessage(error),
      refused,
      conciergeTrail: trail?.map((row) => ({ profileName: row.profileName, outcome: row.outcome })),
    });
    return errorResponse(
      refused
        ? 'The image provider declined to draw this portrait'
        : `Image generation failed: ${publicErrorMessage(error)}`,
      // 422 is a content refusal; anything else is the provider failing.
      refused ? 422 : 502,
      { details: { trail, refused } },
    );
  }

  const decoded = await decodeProviderImage(
    failover.result,
    `avatar_preview_${character.name.replace(/[^a-zA-Z0-9]/g, '_')}`,
  );
  if (!decoded) {
    return serverError('Image provider returned no image data');
  }

  try {
    // Previews are character-scoped and never tied to a chat. The character's
    // vault is provisioned at character creation and re-asserted by startup
    // backfill, so getCharacterVaultStore should never return null in practice.
    // Refuse to write rather than leaking bytes into the catch-all _general/.
    const vault = await getCharacterVaultStore(characterId);
    if (!vault) {
      throw new Error(
        `Character ${characterId} has no linked database-backed vault; cannot persist avatar preview.`,
      );
    }
    // Linked to the character so it surfaces in the character's gallery, but
    // NOT to a chat — the caller may have no chat context, and even when they
    // do, this preview is intentionally not bound to it. No `description`
    // label (bug 132): the prompt is the account of record.
    const picture: GeneratedPicture = {
      width: decoded.width,
      height: decoded.height,
      linkedTo: [characterId],
      tags: [characterId],
      generation: {
        prompt,
        model: failover.profile.modelName,
        revisedPrompt: decoded.revisedPrompt,
      },
      generationModeration: failover.moderation,
    };
    // The link's meta and subjects are written beside it with the bytes
    // (refactor 4.17 Phase 7), and are the preview's only record: no `files`
    // row (Phase 8 part 2).
    const written = await writeCharacterAvatarToVault({
      characterId,
      kind: 'history',
      filename: decoded.filename,
      content: decoded.buffer,
      contentType: decoded.mimeType,
      ...linkMetaForGenerated(picture),
    });

    // #465: the builder promises the preview lands in the character's photos,
    // and the header count and Photo Gallery read only the album (`photos/`).
    // Hard-link the same bytes there through the gallery's own door, as
    // "Copy to album" does for a roll. A failure here leaves the roll saved
    // and the portrait returned; it is logged, not fatal.
    let albumLinkId: string | null = null;
    try {
      const saved = await saveFileToCharacterGallery({ characterId, linkId: written.linkId, repos });
      albumLinkId = saved.linkId;
    } catch (albumError) {
      logger.warn('[Avatar Preview] Could not copy the preview into the photo album', {
        context: LOG_CONTEXT,
        characterId,
        linkId: written.linkId,
        error: getErrorMessage(albumError),
      });
    }

    logger.info('[Avatar Preview] Preview saved', {
      context: LOG_CONTEXT,
      characterId,
      linkId: written.linkId,
      albumLinkId,
      profileId: failover.profile.id,
      rerouted: failover.rerouted,
    });

    // The preview is addressed by the link the vault write created (refactor
    // 4.17, Phase 3).
    return Response.json({
      fileId: written.linkId,
      albumLinkId,
      url: storedFileUrl(written.linkId),
      mimeType: written.storedMimeType,
      prompt,
      rerouted: failover.rerouted,
      trail: failover.trail.length > 0 ? failover.trail : null,
    });
  } catch (error) {
    const noRoom = storeWriteErrorResponse(error);
    if (noRoom) return noRoom;
    logger.error(
      '[Avatar Preview] Failed to save preview image',
      { context: LOG_CONTEXT, characterId },
      toError(error),
    );
    return serverError('Failed to save avatar preview');
  }
};

/**
 * Avatar previews generate synchronously rather than through the job queue, so
 * the route registers with the activity registry — the toolbar's "Img" chip
 * stays lit for the whole preview, prompt build and provider wait included.
 */
export function handlePreviewAvatarAction(req: Request, ctx: RequestContext) {
  return trackActivity('image', () => handlePreviewAvatar(req, ctx));
}
