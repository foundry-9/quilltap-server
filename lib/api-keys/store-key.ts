/**
 * Store an API key, or answer the one already stored (#646).
 *
 * The setup wizard remembers the keys it stored only in the browser tab that
 * stored them, so a second wizard session (another tab, another browser, a
 * reload) stored the same key again under the same label. With
 * `reuseMatching`, a key is stored only when no active key of the same
 * provider holds the same value; otherwise that key is answered and nothing
 * is written. Providers are compared by the catalogue's one comparison
 * (`isSameProvider`), values after decryption, through the key repository:
 * keys are encrypted at rest, so no SQL could compare them.
 *
 * Stores run one at a time in this process, so two wizard sessions saving the
 * same key at the same moment still leave one row.
 *
 * @module api-keys/store-key
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { isSameProvider } from '@/lib/plugins/provider-catalogue';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import type { ApiKey, Provider } from '@/lib/schemas/types';

const LOG_CONTEXT = 'api-keys.store-key';

/** One lock for every store: a store is rare, and a match may cross provider spellings. */
const runStore = createKeyedLock('api-keys.store');
const STORE_LOCK_KEY = 'store';

export interface StoreApiKeyInput {
  provider: string;
  label: string;
  /** The key itself, stored exactly as given. */
  apiKey: string;
}

export interface StoreApiKeyResult {
  key: ApiKey;
  /** True when an existing key was answered and nothing was written. */
  reused: boolean;
}

/**
 * The first active stored key saved for `provider` whose value is `apiKey`,
 * or null. A failed read throws: answering "none" would store a duplicate.
 */
export async function findMatchingStoredKey(provider: string, apiKey: string): Promise<ApiKey | null> {
  const keys = await getRepositories().connections.getApiKeysOrThrow();
  const match = keys.find((key) => key.isActive && isSameProvider(key.provider, provider) && key.key_value === apiKey) ?? null;
  logger.debug('[API Keys] Looked for a stored key with the same provider and value', {
    context: LOG_CONTEXT,
    provider,
    storedKeys: keys.length,
    matchedKeyId: match?.id ?? null,
  });
  return match;
}

/**
 * Store a new active key, or with `reuseMatching` answer the matching stored
 * key instead (see the module note). Never logs the key.
 */
export async function storeApiKey(
  input: StoreApiKeyInput,
  options: { reuseMatching?: boolean } = {},
): Promise<StoreApiKeyResult> {
  return runStore(STORE_LOCK_KEY, async () => {
    if (options.reuseMatching) {
      const existing = await findMatchingStoredKey(input.provider, input.apiKey);
      if (existing) {
        logger.info('[API Keys] Reused a stored key with the same provider and value', {
          context: LOG_CONTEXT,
          keyId: existing.id,
          provider: existing.provider,
        });
        return { key: existing, reused: true };
      }
    }
    const key = await getRepositories().connections.createApiKey({
      provider: input.provider as Provider,
      label: input.label,
      key_value: input.apiKey,
      isActive: true,
    });
    logger.debug('[API Keys] Stored a new key', {
      context: LOG_CONTEXT,
      keyId: key.id,
      provider: key.provider,
      reuseMatching: options.reuseMatching === true,
    });
    return { key, reused: false };
  });
}
