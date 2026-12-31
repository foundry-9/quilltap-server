/**
 * Shared avatar generation trigger for wardrobe changes.
 *
 * Checks whether a chat has avatar generation enabled, resolves the
 * appropriate image profile, and enqueues a character avatar generation job.
 * Automatic refreshes wait for the chat's next turn; the manual regenerate
 * button runs at once.
 * Failures are caught and logged — they must never affect the caller's result.
 */

import { logger } from '@/lib/logger';
import { enqueueCharacterAvatarGeneration } from '@/lib/background-jobs/queue-service';
import { resolveAvatarImageProfile } from '@/lib/image-gen/profile-resolution';
import type { EquippedSlots } from '@/lib/schemas/wardrobe.types';
import type { getRepositories } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { guardCharacterVault } from '@/lib/file-storage/character-vault-bridge';

interface AvatarGenerationParams {
  userId: string;
  chatId: string;
  characterId: string;
  /** Identifies the call site in log messages (e.g. 'wardrobe-create-item-handler') */
  callerContext: string;
  /**
   * One-shot override: use this image profile instead of the chat's default.
   * The chat's stored `imageProfileId` is NOT mutated. Used when the user
   * picks a non-default model from the wardrobe dialog.
   */
  imageProfileIdOverride?: string | null;
  /**
   * One-shot equipped-slots override: when set, the avatar prompt is built
   * from these slots instead of whatever is stored on the chat. Used by the
   * dialog's "fitting room" — a transient outfit composition that has not
   * been committed to the chat's equipped state.
   */
  equippedSlotsOverride?: EquippedSlots | null;
  /**
   * Reroll: bypass the avatar configuration cache and generate unconditionally.
   * Set by the manual regenerate button; automatic triggers leave it unset.
   */
  force?: boolean;
  /**
   * Hold the job until the chat's next turn is triggered (automatic refreshes
   * only): several changes between turns cost one avatar per character.
   */
  awaitingTurn?: boolean;
}

export type AvatarGenerationResult =
  | { queued: true }
  | { queued: false; reason: 'chat-not-found' | 'no-image-profile' | 'store-shut' | 'error'; message: string };

/**
 * Unconditionally trigger avatar generation. Resolves the image profile
 * through `resolveAvatarImageProfile` (override → chat → default). Used by
 * the manual regenerate-avatar button — the chat-level toggle does NOT gate
 * this path. Returns a structured result so callers can surface failures
 * (e.g. "no image profile configured") to the user.
 */
export async function triggerAvatarGeneration(
  repos: ReturnType<typeof getRepositories>,
  params: AvatarGenerationParams
): Promise<AvatarGenerationResult> {
  const {
    chatId,
    characterId,
    callerContext,
    imageProfileIdOverride,
    equippedSlotsOverride,
    force,
    awaitingTurn,
  } = params;

  try {
    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      return { queued: false, reason: 'chat-not-found', message: 'Chat not found.' };
    }

    // Override → chat-level → the user's default, each checked for an API key.
    const profile = await resolveAvatarImageProfile(repos, {
      override: imageProfileIdOverride,
      chat,
    });
    const imageProfileId = profile?.id ?? null;
    logger.debug('Avatar image profile resolved', {
      context: callerContext,
      chatId,
      characterId,
      imageProfileId,
      overrideRequested: !!imageProfileIdOverride,
      overrideHonoured: !!imageProfileIdOverride && imageProfileId === imageProfileIdOverride,
    });

    if (!imageProfileId) {
      return {
        queued: false,
        reason: 'no-image-profile',
        message: 'No image profile is configured. Set one in Settings → Images before generating avatars.',
      };
    }

    // The job skips quietly when the vault cannot keep the portrait; a person who asked for one is told.
    if (force) await guardCharacterVault(characterId, 'regenerate avatar');

    await enqueueCharacterAvatarGeneration({
      chatId,
      characterId,
      imageProfileId,
      ...(equippedSlotsOverride ? { equippedSlotsOverride } : {}),
      ...(force ? { force: true } : {}),
      ...(awaitingTurn ? { awaitingTurn: true } : {}),
    });

    return { queued: true };
  } catch (error) {
    logger.warn('Failed to enqueue avatar generation', {
      context: callerContext,
      chatId,
      characterId,
      error: getErrorMessage(error),
    });
    return {
      queued: false,
      reason: isStoreShut(error) ? 'store-shut' : 'error',
      message: getErrorMessage(error, 'Failed to queue avatar generation.'),
    };
  }
}

/**
 * Trigger avatar generation only if the chat has avatarGenerationEnabled.
 * Used by automatic triggers (wardrobe changes etc.) where the user has
 * opted in to auto-regeneration. Failures are swallowed — automatic paths
 * must never affect the caller's result.
 *
 * The job is held until the chat's next turn (`awaitingTurn`): every change
 * before then collapses into one held job per character, and the turn's start
 * releases them all at once (`releaseHeldAvatarRefreshes`).
 */
export async function triggerAvatarGenerationIfEnabled(
  repos: ReturnType<typeof getRepositories>,
  params: AvatarGenerationParams
): Promise<void> {
  try {
    const chat = await repos.chats.findById(params.chatId);
    if (!chat?.avatarGenerationEnabled) {
      return;
    }
    // Autonomous rooms (4.6 Private Character Rooms): automatic avatar refresh is
    // disabled by design — wardrobe state still advances, but no image is
    // generated. Character-invoked image-generation tool calls are unaffected.
    if (chat.chatType === 'autonomous') {
      return;
    }
    await triggerAvatarGeneration(repos, { ...params, awaitingTurn: true });
  } catch (error) {
    logger.warn('Failed to enqueue avatar generation after outfit change', {
      context: params.callerContext,
      chatId: params.chatId,
      characterId: params.characterId,
      error: getErrorMessage(error),
    });
  }
}
