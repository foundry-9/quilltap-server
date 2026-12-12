/**
 * Avatar configuration cache.
 *
 * One avatar per character *per configuration*. `buildCharacterAvatarPrompt` is
 * a pure function, so the prompt it returns is already the canonical
 * serialization of every deterministic input — the head-and-shoulders physical
 * variant, the expanded leaf outfit, the carried objects flagged to show in an
 * avatar, the pronoun subject noun, the bare-top crop branch, the capped
 * art-direction preamble. There is nothing to hash separately; the prompt *is*
 * the digest.
 *
 * **The key is the prompt and nothing else.** Which image profile, model, LoRAs
 * or size would paint it is deliberately not part of a configuration: a
 * character who already has a portrait in this outfit keeps it whichever
 * profile the chat happens to use. A different painter's take is asked for by
 * hand (the Salon's repaint button, `force`), and the new roll then holds the
 * key — the lookup prefers the newest.
 *
 * This module is the only place a key is derived or looked up. Never compute
 * one at a call site: a second derivation is a second format, and the two drift.
 *
 * Key formats, told apart by the `v` discriminator so they can never collide:
 *   - v2 (current): the prompt. Written by the avatar job; every older row is
 *     re-keyed to it by `rekey-avatar-rolls-prompt-only-v1`.
 *   - v1 (retired): provider + image profile + the whole built params object.
 *   - v0 (migration only): model + prompt, what
 *     `collapse-duplicate-avatar-rolls-v1` groups pre-cache rows on.
 *
 * @module image-gen/avatar-cache
 */

import { createHash } from 'crypto';
import { logger } from '@/lib/logger';
import { mountBlobExists } from '@/lib/file-storage/store-blob';
import type { FileEntry } from '@/lib/schemas/types';
import { isUncensoredGeneration } from '@/lib/schemas/file.types';
import type { getRepositories } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';

/** Inputs for the v0 key the collapse migration groups pre-cache rows on. */
export interface LegacyAvatarCacheKeyInput {
  /** `files.generationModel` as recorded at generation time. */
  modelName: string | null | undefined;
  /** `files.generationPrompt` as recorded at generation time. */
  prompt: string;
}

/**
 * Stable JSON: object keys sorted recursively, so a reordered params object can
 * never produce a different hash. Arrays keep their order — a LoRA list is
 * ordered and two orderings are two configurations.
 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    // `undefined` and a missing key mean the same thing to a provider, so they
    // must hash the same way.
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * The key for a configuration: its avatar prompt, exactly as
 * `buildCharacterAvatarPrompt` returned it. `v: 2` is the format discriminator.
 */
export function deriveAvatarCacheKey(prompt: string): string {
  return sha256Hex(canonicalJson({ v: 2, prompt }));
}

/**
 * The v0 key, for `collapse-duplicate-avatar-rolls-v1` alone: it groups rows
 * that predate the cache on prompt and model. Never looked up at run time.
 */
export function deriveLegacyAvatarCacheKey(input: LegacyAvatarCacheKeyInput): string {
  return sha256Hex(
    canonicalJson({
      v: 0,
      modelName: input.modelName ?? null,
      prompt: input.prompt,
    }),
  );
}

/**
 * Look up a cached avatar for a configuration.
 *
 * A row whose blob has since been deleted counts as a miss. Deleting the row
 * (`deleteMountBlob`) takes its link, and with the last link the blob, while a
 * cache means many chats point at one file id, so this check is what keeps
 * one deletion from wedging every chat that shared the image: the caller
 * regenerates and rebinds the key.
 *
 * The key is the prompt alone, so one portrait is shared across chats in
 * different Concierge states. A chat that may not use an uncensored painter
 * (Locked, or a Concierge off duty, with an ordinary profile of its own) never
 * reuses a portrait whose `generationModeration` says an uncensored profile
 * drew it; it paints its own instead.
 *
 * @param options.allowUncensored Whether the asking chat may show a portrait
 *   an uncensored profile drew. Decided by the caller from the chat's
 *   Concierge policy and its own profile.
 * @returns the cached file, or null when the configuration has no usable image.
 */
export async function lookupCachedAvatar(
  repos: ReturnType<typeof getRepositories>,
  key: string,
  characterId: string,
  options: { allowUncensored: boolean },
): Promise<FileEntry | null> {
  let rows: FileEntry[];
  try {
    rows = await repos.files.findByGenerationKey(key);
  } catch (error) {
    // A cache lookup must never be the reason an avatar fails to generate.
    logger.warn('[AvatarCache] Lookup failed, treating as a miss', {
      context: 'wardrobe.avatar-cache',
      characterId,
      error: getErrorMessage(error),
    });
    return null;
  }

  // Newest first — several rolls may hold one key (other painters' takes, a
  // forced repaint), and the newest holder is the one that won it.
  const ordered = [...rows].sort((a, b) =>
    String(b.createdAt).localeCompare(String(a.createdAt)),
  );

  for (const row of ordered) {
    // The key is the prompt, and two characters can share a name and a
    // description. Never hand one character another's face.
    if (!row.tags?.includes(characterId)) {
      continue;
    }
    if (!row.storageKey) {
      continue;
    }
    if (!options.allowUncensored && isUncensoredGeneration(row.generationModeration)) {
      logger.debug('[AvatarCache] Skipping an uncensored portrait for a chat that may not use one', {
        context: 'wardrobe.avatar-cache',
        characterId,
        fileId: row.id,
        generationModeration: row.generationModeration,
      });
      continue;
    }
    if (!(await mountBlobExists(row.storageKey))) {
      logger.info('[AvatarCache] Cached avatar blob is gone, regenerating', {
        context: 'wardrobe.avatar-cache',
        characterId,
        fileId: row.id,
      });
      continue;
    }

    logger.debug('[AvatarCache] Hit', {
      context: 'wardrobe.avatar-cache',
      characterId,
      fileId: row.id,
      holders: ordered.length,
    });
    return row;
  }

  logger.debug('[AvatarCache] Miss', {
    context: 'wardrobe.avatar-cache',
    characterId,
  });
  return null;
}
