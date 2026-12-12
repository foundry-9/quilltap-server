/**
 * The Inventory's image phrase — what a character carries, as rendering
 * hints for the image pipelines.
 *
 * `renderCarryingPhrase` joins the equipped objects' `imageDescription`s into
 * one noun-phrase list ("carrying a longsword with a jewelled pommel, a brass
 * signet ring on the left hand"). An object with no
 * `imageDescription` is not depicted; a kit never is (its members are). The
 * phrase reaches the pictures through the appearance resolver
 * (`resolveCharacterAppearances`, the Lantern and the image tool) and the
 * avatar job, which hand it to the prompt builders as text — no prompt
 * builder reads the Inventory itself.
 *
 * The avatar asks for the narrower phrase (`avatarOnly`): only objects flagged
 * `showInAvatar`. A head-and-shoulders portrait shows spectacles, not a
 * fountain pen, and every object in the phrase is a new avatar configuration
 * (`lib/image-gen/avatar-cache.ts`).
 *
 * Server-only (the loader); the renderer is pure.
 *
 * @module lib/inventory/image-description
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';
import { loadEquippedSet } from '@/lib/inventory/equipped-set';
import { inventoryLabel } from '@/lib/inventory/resolve';
import { getErrorMessage } from '@/lib/error-utils';

/** Which objects a phrase is drawn from. */
export interface CarryingPhraseOptions {
  /** Only objects flagged `showInAvatar` — the avatar portrait's phrase. */
  avatarOnly?: boolean;
}

/** Render the phrase from resolved objects, or null when none is depicted. Pure. */
export function renderCarryingPhrase(
  items: readonly ResolvedInventoryItem[],
  options: CarryingPhraseOptions = {},
): string | null {
  const phrases = items
    .filter((item) => item.kind !== 'kit' && item.imageDescription?.trim())
    .filter((item) => !options.avatarOnly || item.showInAvatar)
    .sort((a, b) => inventoryLabel(a).localeCompare(inventoryLabel(b), undefined, { sensitivity: 'base' }))
    .map((item) => (item.imageDescription as string).trim().replace(/[.!?]+$/, ''));
  return phrases.length > 0 ? `carrying ${phrases.join(', ')}` : null;
}

/**
 * Load the pool and build the phrase for one character in a chat; null when
 * nothing carried is depicted. Never throws.
 */
export async function loadCarryingPhrase(
  repos: Pick<RepositoryContainer, 'characters' | 'chats'>,
  chat: { id: string; projectId?: string | null; equippedInventory?: unknown },
  characterId: string,
  options: CarryingPhraseOptions = {},
): Promise<string | null> {
  try {
    // Nothing stored reads no pool at all (`loadEquippedSet`); nothing to log either.
    const carried = await loadEquippedSet(repos, chat, characterId);
    if (carried.length === 0) return null;
    const phrase = renderCarryingPhrase(carried, options);
    logger.debug('[InventoryImages] Built the carrying phrase', {
      chatId: chat.id,
      characterId,
      present: phrase !== null,
      avatarOnly: options.avatarOnly === true,
      op: 'image-phrase',
      context: 'inventory',
    });
    return phrase;
  } catch (error) {
    logger.warn('[InventoryImages] Failed to build the carrying phrase; picture goes without it', {
      chatId: chat.id,
      characterId,
      context: 'inventory',
      error: getErrorMessage(error),
    });
    return null;
  }
}
