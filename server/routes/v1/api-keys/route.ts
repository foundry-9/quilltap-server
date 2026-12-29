/**
 * API Keys API v1 - Collection Endpoint
 *
 * GET /api/v1/api-keys - List all API keys for current user
 * POST /api/v1/api-keys - Create a new API key (or, with `reuseMatching`,
 *   answer a stored key of the same provider and value)
 * POST /api/v1/api-keys?action=auto-associate - Trigger auto-association
 * POST /api/v1/api-keys?action=export - Export keys encrypted with passphrase
 * POST /api/v1/api-keys?action=import - Import keys from export file
 * POST /api/v1/api-keys?action=import-preview - Preview import file
 */

import { createContextHandler } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { getRepositories } from '@/lib/repositories/factory';
import { maskApiKey, encryptWithPassphrase, decryptWithPassphrase, signWithPassphrase, verifyWithPassphrase } from '@/lib/encryption';
import { getAllAvailableProviders } from '@/lib/llm';
import { logger } from '@/lib/logger';
import { autoAssociateApiKeys, autoAssociateAllKeys, type ProfileAssociation } from '@/lib/api-keys/auto-associate';
import { importApiKeys, previewKeyImport } from '@/lib/api-keys/import-keys';
import { storeApiKey } from '@/lib/api-keys/store-key';
import { releaseEmbeddingJobsAwaitingKey } from '@/lib/background-jobs/embedding-key-hold';
import { badRequest, serverError, successResponse, created } from '@/lib/api/responses';
import type { ApiKeyListResponse } from '@/lib/api/contract/responses/api-keys';
import { z } from 'zod';
import {
  API_KEY_EXPORT_FORMAT,
  API_KEY_EXPORT_VERSION,
  ApiKeyCreateSchema,
  ApiKeyExportSchema,
  ApiKeyImportSchema,
  ApiKeyImportPreviewSchema,
  ApiKeyExportPayloadSchema,
  type ApiKeyExportFile,
} from '@/lib/api-keys/api-key-input';
import { API } from '@/lib/api/contract';
import { toError } from '@/lib/error-utils';

/** What an export file seals: the plaintext keys. */
interface ExportPayload {
  keys: Array<{
    provider: string;
    label: string;
    apiKey: string;
  }>;
}

/**
 * Open an export file's payload with the passphrase. Null when the passphrase
 * is wrong, the file is corrupt, or what decrypts is not a key list.
 */
function openExportFile(
  file: ApiKeyExportFile,
  passphrase: string
): z.infer<typeof ApiKeyExportPayloadSchema> | null {
  let decrypted: unknown;
  try {
    decrypted = decryptWithPassphrase<unknown>(
      {
        salt: file.encryption.salt,
        iv: file.payload.iv,
        ciphertext: file.payload.ciphertext,
        authTag: file.payload.authTag,
        iterations: file.encryption.kdfIterations,
      },
      passphrase
    );
  } catch {
    logger.debug('[API Keys v1] Export file did not decrypt');
    return null;
  }
  const parsed = ApiKeyExportPayloadSchema.safeParse(decrypted);
  return parsed.success ? parsed.data : null;
}


/**
 * GET /api/v1/api-keys
 * List all API keys for the authenticated user (masked)
 */
export const GET = createContextHandler(async (req) => {
  try {

    const repos = getRepositories();
    const apiKeys = await repos.connections.getApiKeys();

    // Sort by creation date (newest first)
    const sortedKeys = apiKeys.sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    // Mask the encrypted keys for security
    const maskedKeys = sortedKeys.map((key) => ({
      id: key.id,
      provider: key.provider,
      label: key.label,
      isActive: key.isActive,
      lastUsed: key.lastUsed,
      createdAt: key.createdAt,
      updatedAt: key.updatedAt,
      keyPreview: maskApiKey(key.key_value),
    }));

    const response = Response.json({
      apiKeys: maskedKeys,
      count: maskedKeys.length,
    } satisfies ApiKeyListResponse);
    response.headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
    response.headers.set('Pragma', 'no-cache');
    response.headers.set('Expires', '0');
    return response;
  } catch (error) {
    logger.error('[API Keys v1] Error listing keys', {}, toError(error));
    return serverError('Failed to fetch API keys');
  }
});

/**
 * POST /api/v1/api-keys - Create a new API key (default action). With
 * `reuseMatching` (the setup wizard, #646), an active stored key of the same
 * provider and value is answered instead, `200` with `reused: true`.
 */
async function handleCreate(req: Request) {
  const { provider, label, apiKey, reuseMatching } = ApiKeyCreateSchema.parse(await req.json());

  // Check if provider is registered (warn but allow for future plugins)
  if (!getAllAvailableProviders().includes(provider)) {
    logger.warn('[API Keys v1] Key created for unregistered provider', { provider });
  }

  const { key: newKey, reused } = await storeApiKey({ provider, label, apiKey }, { reuseMatching });

  // Auto-associate the key with profiles that need it
  const associationResult = await autoAssociateApiKeys([newKey.id]);
  // Embedding jobs held for want of a key run now (#648).
  await releaseEmbeddingJobsAwaitingKey();

  logger.info(reused ? '[API Keys v1] Matching key reused' : '[API Keys v1] Key created', {
    keyId: newKey.id,
    provider: newKey.provider,
    reused,
    associations: associationResult.associations.length,
  });

  const body = {
    apiKey: {
      id: newKey.id,
      provider: newKey.provider,
      label: newKey.label,
      isActive: newKey.isActive,
      createdAt: newKey.createdAt,
      updatedAt: newKey.updatedAt,
      associations: associationResult.associations,
      reused,
    },
  };
  return reused ? successResponse(body) : created(body);
}

/**
 * POST /api/v1/api-keys?action=auto-associate
 * Trigger auto-association of API keys with profiles
 */
async function handleAutoAssociate(req: Request) {
  try {

    const result = await autoAssociateAllKeys();
    // Embedding jobs held for want of a key run now (#648).
    await releaseEmbeddingJobsAwaitingKey();

    logger.info('[API Keys v1] Auto-association completed', {
      associations: result.associations.length,
      errors: result.errors.length,
    });

    return successResponse({
      success: true,
      associations: result.associations,
      errors: result.errors,
    });
  } catch (error) {
    logger.error('[API Keys v1] Error in auto-association', {}, toError(error));
    return serverError('Failed to run auto-association');
  }
}

/**
 * POST /api/v1/api-keys?action=export
 * Export all API keys encrypted with a user-provided passphrase
 */
async function handleExport(req: Request) {
  const { passphrase } = ApiKeyExportSchema.parse(await req.json());
  try {

    // Strict: a failed read is not "no keys to export".
    const apiKeys = await getRepositories().connections.getApiKeysOrThrow();

    if (apiKeys.length === 0) {
      return badRequest('No API keys to export');
    }

    // Build the payload from plaintext keys
    const decryptedKeys: ExportPayload['keys'] = apiKeys.map((key) => ({
      provider: key.provider,
      label: key.label,
      apiKey: key.key_value,
    }));

    const payload: ExportPayload = { keys: decryptedKeys };

    // Encrypt the payload with the passphrase
    const encrypted = encryptWithPassphrase(payload, passphrase);

    // Sign the encrypted payload for integrity verification
    const payloadJson = JSON.stringify({
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
    });
    const signature = signWithPassphrase(payloadJson, passphrase, encrypted.iterations);

    // Build the export file
    const exportFile = {
      format: API_KEY_EXPORT_FORMAT,
      version: API_KEY_EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      keyCount: decryptedKeys.length,
      encryption: {
        algorithm: 'aes-256-gcm',
        kdf: 'pbkdf2',
        kdfIterations: encrypted.iterations,
        salt: encrypted.salt,
      },
      payload: {
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
      },
      signature,
    };

    logger.info('[API Keys v1] Export completed', {
      keyCount: decryptedKeys.length,
    });

    return successResponse(exportFile);
  } catch (error) {
    logger.error('[API Keys v1] Error exporting keys', {}, toError(error));
    return serverError('Failed to export API keys');
  }
}

/**
 * POST /api/v1/api-keys?action=import
 * Import API keys from export file. What becomes of each key is decided and
 * written by `importApiKeys`; stored keys that cannot be read fail the whole
 * import, and the middleware answers it.
 */
async function handleImport(req: Request) {
  const { file, passphrase, duplicateHandling } = ApiKeyImportSchema.parse(await req.json());
  const payload = openExportFile(file, passphrase);
  if (!payload) {
    return badRequest('Invalid passphrase or corrupted file');
  }

  const { keyIds, ...counts } = await importApiKeys(payload.keys, duplicateHandling);
  const result = { ...counts, associations: [] as ProfileAssociation[] };

  // Auto-associate new keys with profiles that need them
  if (keyIds.length > 0) {
    const associationResult = await autoAssociateApiKeys(keyIds);
    result.associations = associationResult.associations;
    result.errors.push(...associationResult.errors);
    // Embedding jobs held for want of a key run now (#648).
    await releaseEmbeddingJobsAwaitingKey();
  }

  logger.info('[API Keys v1] Import completed', {
    imported: result.imported,
    skipped: result.skipped,
    replaced: result.replaced,
    associations: result.associations.length,
    errors: result.errors.length,
  });

  return successResponse(result);
}

/**
 * POST /api/v1/api-keys?action=import-preview
 * Preview keys in an import file
 */
async function handleImportPreview(req: Request) {
  // A malformed file or passphrase is the middleware's 400; the preview's own
  // `{ valid: false, error }` answers are for a file that is well-formed but
  // will not open. Stored keys that cannot be read are the middleware's to answer.
  const { file: importFile, passphrase } = ApiKeyImportPreviewSchema.parse(await req.json());
  // Verify signature (warn but don't block if invalid)
  const payloadJson = JSON.stringify({
    ciphertext: importFile.payload.ciphertext,
    iv: importFile.payload.iv,
    authTag: importFile.payload.authTag,
  });
  // Files written before the iteration count was raised carry 100,000.
  const signatureValid = verifyWithPassphrase(
    payloadJson,
    importFile.signature,
    passphrase,
    importFile.encryption.kdfIterations ?? 100_000,
  );

  if (!signatureValid) {
    logger.warn('[API Keys v1] Import file signature verification failed');
  }

  const payload = openExportFile(importFile, passphrase);
  if (!payload) {
    return Response.json({ valid: false, error: 'Invalid passphrase or corrupted file' }, { status: 400 });
  }

  const keys = await previewKeyImport(payload.keys);
  const duplicateCount = keys.filter((key) => key.isDuplicate).length;

  logger.info('[API Keys v1] Import preview completed', {
    keyCount: keys.length,
    duplicateCount,
    signatureValid,
  });

  return successResponse({
    valid: true,
    signatureValid,
    keyCount: keys.length,
    keys,
    duplicateCount,
  });
}

/**
 * POST /api/v1/api-keys - Action dispatch or create
 */
export const POST = createContextHandler(async (req) =>
  dispatchAction(
    req,
    API['/api/v1/api-keys'].POST,
    {
      'auto-associate': () => handleAutoAssociate(req),
      export: () => handleExport(req),
      import: () => handleImport(req),
      'import-preview': () => handleImportPreview(req),
    },
    () => handleCreate(req)
  )
);
