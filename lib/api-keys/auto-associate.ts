/**
 * API Key Auto-Association Utility
 *
 * Automatically associates API keys with profiles that need them: after a key
 * is created or imported (the new keys only), and on the Settings tabs' sweep
 * (every stored key). Both run the one association loop
 * (`associateKeysOfKind`, `lib/profiles/transfer.ts`) over every profile kind
 * in turn; they differ only in which key they offer a profile.
 *
 * A profile is offered a key when its row needs one (`storedProfileNeedsKey`:
 * its provider requires a key, or no installed plugin answers to it; never a
 * Courier connection profile) and it has none that is stored. A key is
 * offered when it is active and was saved for the profile's provider, by the
 * catalogue's one comparison (`isSameProvider`): a legacy provider name and
 * the name it resolves to are one provider, and case is ignored.
 *
 * @module api-keys/auto-associate
 */

import { logger } from '@/lib/logger';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRepositories } from '@/lib/repositories/factory';
import { isSameProvider } from '@/lib/plugins/provider-catalogue';
import { PROFILE_KINDS } from '@/lib/profiles/kinds';
import { profileKindBase } from '@/lib/profiles/kind-descriptors';
import { associateKeysOfKind, type KeyAssociation, type KeyAssociationOutcome, type KeyOffer } from '@/lib/profiles/transfer';
import type { ApiKey } from '@/lib/schemas/types';

/**
 * Result of an auto-association operation
 */
export type ProfileAssociation = KeyAssociation;

/**
 * Result of the auto-associate function
 */
export type AutoAssociateResult = KeyAssociationOutcome;

/**
 * The first of the new keys, in the order given, that is active and was
 * saved for the provider.
 */
function findMatchingKey(
  profileProvider: string,
  newKeyIds: string[],
  allApiKeys: ApiKey[]
): ApiKey | null {
  for (const keyId of newKeyIds) {
    const key = allApiKeys.find(k => k.id === keyId);
    if (key && key.isActive && isSameProvider(key.provider, profileProvider)) {
      return key;
    }
  }
  return null;
}

/**
 * The first stored key that is active and was saved for the provider.
 */
function findAnyMatchingKey(
  profileProvider: string,
  allApiKeys: ApiKey[]
): ApiKey | null {
  return allApiKeys.find(key => key.isActive && isSameProvider(key.provider, profileProvider)) || null;
}

/**
 * Read every kind's profiles, then run the association loop over each kind
 * in turn. A failed read stops the run before anything is written.
 */
async function associateAcrossKinds(
  offer: KeyOffer,
  logContext: string,
  result: AutoAssociateResult
): Promise<void> {
  const repos = getRepositories();
  const bases = PROFILE_KINDS.map(profileKindBase);
  const profileLists = await Promise.all(bases.map((base) => base.repo(repos).findAll()));
  for (const [index, base] of bases.entries()) {
    const outcome = await associateKeysOfKind(base, offer, profileLists[index], { repos, logContext });
    result.associations.push(...outcome.associations);
    result.errors.push(...outcome.errors);
  }
}

/** Name a failure that stopped the whole run. */
function noteRunFailure(result: AutoAssociateResult, error: unknown, logContext: string): AutoAssociateResult {
  const message = `Failed to auto-associate API keys: ${publicErrorMessage(error)}`;
  result.errors.push(message);
  logger.error(message, { context: logContext }, toError(error));
  return result;
}

/**
 * Auto-associate profiles with any available API keys
 *
 * Called on settings tab navigation so that any profile without a valid API
 * key is linked to the first active stored key of its provider.
 *
 * @returns Result containing successful associations and any errors
 */
export async function autoAssociateAllKeys(
): Promise<AutoAssociateResult> {
  const logContext = 'auto-associate.autoAssociateAllKeys';
  const result: AutoAssociateResult = {
    associations: [],
    errors: [],
  };
  try {
    const allApiKeys = await getRepositories().connections.getApiKeys();

    if (!allApiKeys.length) {
      return result;
    }

    await associateAcrossKinds(
      { stored: allApiKeys, pick: (provider) => findAnyMatchingKey(provider, allApiKeys) },
      logContext,
      result
    );

    logger.info('API key auto-association (all keys) complete', {
      context: logContext,
      associations: result.associations.length,
      errors: result.errors.length,
    });

    return result;
  } catch (error) {
    return noteRunFailure(result, error, logContext);
  }
}

/**
 * Auto-associate new API keys with profiles that need them
 *
 * Called after API keys are imported or created: any profile without a valid
 * API key is linked to the first of the new keys, in the order given, that
 * is active and was saved for its provider.
 *
 * @param newKeyIds - IDs of newly created/imported API keys
 * @returns Result containing successful associations and any errors
 */
export async function autoAssociateApiKeys(
  newKeyIds: string[]
): Promise<AutoAssociateResult> {
  const logContext = 'auto-associate.autoAssociateApiKeys';
  const result: AutoAssociateResult = {
    associations: [],
    errors: [],
  };

  if (!newKeyIds.length) {
    return result;
  }

  logger.info('Starting API key auto-association', {
    context: logContext,
    newKeyCount: newKeyIds.length,
  });

  try {
    // Every stored key, to tell a valid reference from a dangling one.
    const allApiKeys = await getRepositories().connections.getApiKeys();

    await associateAcrossKinds(
      { stored: allApiKeys, pick: (provider) => findMatchingKey(provider, newKeyIds, allApiKeys) },
      logContext,
      result
    );

    logger.info('API key auto-association complete', {
      context: logContext,
      associations: result.associations.length,
      errors: result.errors.length,
    });

    return result;
  } catch (error) {
    return noteRunFailure(result, error, logContext);
  }
}
