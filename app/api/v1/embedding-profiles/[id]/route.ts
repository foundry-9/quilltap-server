/**
 * Embedding Profiles API v1 - Individual Profile Endpoint
 *
 * GET /api/v1/embedding-profiles/[id] - Get a specific profile
 * PUT /api/v1/embedding-profiles/[id] - Update a profile
 * DELETE /api/v1/embedding-profiles/[id] - Delete a profile
 * POST /api/v1/embedding-profiles/[id]?action=refit - Manually trigger vocabulary refit (BUILTIN only)
 * POST /api/v1/embedding-profiles/[id]?action=reindex - Manually trigger re-embedding. Body `{ scope: 'all' | 'mismatched-dim' }` (defaults to 'all'); 'mismatched-dim' re-embeds only rows whose stored vector dim differs from the profile's target.
 * POST /api/v1/embedding-profiles/[id]?action=reapply - Slice + renormalize stored vectors to match the profile's truncateToDimensions (Matryoshka, no provider call)
 */

import { createContextParamsHandler, enrichProfile } from '@/lib/api/middleware';
import { withActionDispatch } from '@/lib/api/middleware/actions';
import { notFound, badRequest, serverError, messageResponse, successResponse, conflict } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { z } from 'zod';
import { EmbeddingProfileUpdateSchema } from '@/lib/embedding/embedding-profile-input';
import { apiKeyExists } from '@/lib/schemas/profile-input';
import { embeddingProviderRefusal } from '@/lib/plugins/provider-validation';
import { invalidateAllEmbeddings } from '@/lib/embedding/embedding-service';
import {
  enqueueEmbeddingRefit,
  enqueueEmbeddingReindexAll,
  enqueueEmbeddingReapplyProfile,
} from '@/lib/background-jobs/queue-service';
import { API } from '@/lib/api/contract';
import { profileNameTakenMessage } from '@/lib/profiles/names';

/**
 * GET /api/v1/embedding-profiles/[id]
 */
export const GET = createContextParamsHandler<{ id: string }>(
  async (req, { repos }, { id }) => {
    try {

      const profile = await repos.embeddingProfiles.findById(id);

      if (!profile) {
        return notFound('Embedding profile');
      }

      // Enrich with API key and tag details
      const enriched = await enrichProfile(profile, repos);

      return successResponse({
        ...profile,
        ...enriched,
      });
    } catch (error) {
      logger.error('[Embedding Profiles v1] Error fetching profile', { profileId: id }, error instanceof Error ? error : undefined);
      return serverError('Failed to fetch embedding profile');
    }
  }
);

/**
 * PUT /api/v1/embedding-profiles/[id]
 */
export const PUT = createContextParamsHandler<{ id: string }>(
  async (req, { repos }, { id }) => {
    try {
      const existingProfile = await repos.embeddingProfiles.findById(id);
      if (!existingProfile) {
        return notFound('Embedding profile');
      }

      // A malformed body is the middleware's 400 (rethrown below).
      const patch = EmbeddingProfileUpdateSchema.parse(await req.json());
      const { provider, modelName, dimensions, truncateToDimensions, isDefault } = patch;
      logger.debug('[Embedding Profiles v1] Update requested', { profileId: id, provider, modelName });

      // The schema takes any name (#511); a provider the body names must be one
      // an installed plugin provides. A body without one leaves a profile for a
      // removed plugin editable.
      if (provider !== undefined) {
        const providerRefusal = embeddingProviderRefusal(provider);
        if (providerRefusal) {
          return badRequest(providerRefusal);
        }
      }

      // Names are unique within the kind, ignoring case and surrounding
      // spaces; a profile may keep its own name.
      if (patch.name !== undefined && (await repos.embeddingProfiles.isNameTaken(patch.name, id))) {
        logger.debug('[Embedding Profiles v1] Rejected a taken name on update', { profileId: id, name: patch.name });
        return conflict(profileNameTakenMessage('embedding profile', patch.name));
      }

      if (!(await apiKeyExists(patch.apiKeyId, repos))) {
        return notFound('API key');
      }

      // Update the profile
      const updatedProfile = await repos.embeddingProfiles.update(id, patch);

      if (!updatedProfile) {
        return serverError('Failed to update profile');
      }

      // A new default stands alone: the others lose the flag in one statement.
      if (isDefault) {
        await repos.embeddingProfiles.makeDefault(id);
      }

      // Enrich with API key and tag details
      const enriched = await enrichProfile(updatedProfile, repos);

      logger.info('[Embedding Profiles v1] Profile updated', { profileId: id });

      // Any change that alters which vectors the default profile produces
      // forces a full re-embed. There is one embedding standard per instance:
      // the default profile's output. That includes a DIFFERENT profile
      // becoming the default (the previous corpus was built by the old
      // default and is now non-conforming wholesale) — not just provider/
      // model/dimension edits to an already-default profile.
      const providerChanged = provider !== undefined && provider !== existingProfile.provider;
      const modelChanged = modelName !== undefined && modelName !== existingProfile.modelName;
      const dimensionsChanged =
        dimensions !== undefined && (dimensions ?? null) !== (existingProfile.dimensions ?? null);
      const becameDefault = isDefault === true && !existingProfile.isDefault;
      const truncateChanged =
        truncateToDimensions !== undefined &&
        (truncateToDimensions ?? null) !== (existingProfile.truncateToDimensions ?? null);

      const needsFullReindex =
        updatedProfile.isDefault &&
        (providerChanged || modelChanged || dimensionsChanged || becameDefault);

      if (needsFullReindex) {
        logger.info('[Embedding Profiles v1] Default embedding output changed, triggering re-embedding', {
          profileId: id,
          providerChanged,
          modelChanged,
          dimensionsChanged,
          becameDefault,
          newProvider: updatedProfile.provider,
          newModel: updatedProfile.modelName,
        });

        // Invalidate all existing embeddings
        await invalidateAllEmbeddings(id);

        // Trigger appropriate re-embedding job
        if (updatedProfile.provider === 'BUILTIN') {
          // For BUILTIN, refit vocabulary first (which will trigger reindex)
          await enqueueEmbeddingRefit({
            profileId: id,
            triggerReindex: true,
          });
        } else {
          // For external providers, directly reindex all
          await enqueueEmbeddingReindexAll({
            profileId: id,
          });
        }
      } else if (truncateChanged && updatedProfile.isDefault) {
        // Matryoshka truncation change alone: shrinking is a pure-local
        // slice+renormalise (no provider calls). Growing can't be done
        // locally — vectors can't grow — so that needs the full reindex.
        const oldEffective =
          existingProfile.truncateToDimensions ?? existingProfile.dimensions ?? null;
        const newTarget = updatedProfile.truncateToDimensions ?? null;
        if (newTarget !== null && oldEffective !== null && newTarget <= oldEffective) {
          logger.info('[Embedding Profiles v1] Truncation narrowed, triggering local re-apply', {
            profileId: id,
            oldEffective,
            newTarget,
          });
          await enqueueEmbeddingReapplyProfile({ profileId: id });
        } else {
          logger.info('[Embedding Profiles v1] Truncation widened, triggering full re-embedding', {
            profileId: id,
            oldEffective,
            newTarget,
          });
          await invalidateAllEmbeddings(id);
          await enqueueEmbeddingReindexAll({ profileId: id });
        }
      }

      return successResponse({
        ...updatedProfile,
        ...enriched,
        reembeddingTriggered: needsFullReindex || (truncateChanged && updatedProfile.isDefault),
      });
    } catch (error) {
      // A validation failure is the middleware's 400, not a 500 (#166).
      if (error instanceof z.ZodError) throw error;
      logger.error('[Embedding Profiles v1] Error updating profile', { profileId: id }, error instanceof Error ? error : undefined);
      return serverError('Failed to update embedding profile');
    }
  }
);

/**
 * DELETE /api/v1/embedding-profiles/[id]
 */
// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string }>(
  async (req, { repos }, { id }) => {
    try {

      // Verify ownership
      const existingProfile = await repos.embeddingProfiles.findById(id);

      if (!existingProfile) {
        return notFound('Embedding profile');
      }

      // Delete the profile
      await repos.embeddingProfiles.delete(id);

      logger.info('[Embedding Profiles v1] Profile deleted', { profileId: id });

      return messageResponse('Embedding profile deleted successfully');
    } catch (error) {
      logger.error('[Embedding Profiles v1] Error deleting profile', { profileId: id }, error instanceof Error ? error : undefined);
      return serverError('Failed to delete embedding profile');
    }
  }
);

/**
 * POST /api/v1/embedding-profiles/[id]?action=refit - Manually trigger vocabulary refit
 * POST /api/v1/embedding-profiles/[id]?action=reindex - Manually trigger re-embedding
 */
export const POST = createContextParamsHandler<{ id: string }>(
  withActionDispatch(API['/api/v1/embedding-profiles/[id]'].POST, {
    refit: async (req, { repos }, { id }) => {
      try {
        // Verify ownership
        const profile = await repos.embeddingProfiles.findById(id);

        if (!profile) {
          return notFound('Embedding profile');
        }

        // Refit is only for BUILTIN profiles
        if (profile.provider !== 'BUILTIN') {
          return badRequest('Refit is only available for built-in embedding profiles. Use reindex action for external providers.');
        }

        logger.info('[Embedding Profiles v1] Manual refit triggered', { profileId: id });

        // Enqueue refit job (which will trigger reindex after)
        const jobId = await enqueueEmbeddingRefit({
          profileId: id,
          triggerReindex: true,
        });

        return successResponse({
          message: 'Vocabulary refit job enqueued',
          jobId,
        });
      } catch (error) {
        logger.error('[Embedding Profiles v1] Error triggering refit', { profileId: id }, error instanceof Error ? error : undefined);
        return serverError('Failed to trigger refit');
      }
    },

    reindex: async (req, { repos }, { id }) => {
      try {
        // Verify ownership
        const profile = await repos.embeddingProfiles.findById(id);

        if (!profile) {
          return notFound('Embedding profile');
        }

        // Optional body: { scope: 'all' | 'mismatched-dim' }. The legacy
        // call sites POST with no body, which Next.js's req.json() would
        // reject — so guard the parse and default to 'all'.
        let scope: 'all' | 'mismatched-dim' = 'all';
        try {
          const body = await req.json();
          if (body && typeof body === 'object' && body.scope !== undefined) {
            if (body.scope === 'all' || body.scope === 'mismatched-dim') {
              scope = body.scope;
            } else {
              return badRequest(
                `Invalid scope: ${String(body.scope)}. Expected 'all' or 'mismatched-dim'.`,
              );
            }
          }
        } catch {
          // Empty body — keep default scope.
        }

        // Partial scope needs a target dim. Reject early so the caller
        // sees the gap at the API boundary instead of inside the handler.
        if (scope === 'mismatched-dim') {
          const target = profile.truncateToDimensions ?? profile.dimensions;
          if (!target || target <= 0) {
            return badRequest(
              `Profile ${id} has no truncateToDimensions or dimensions set, so 'mismatched-dim' has nothing to compare against. Use scope='all' instead.`,
            );
          }
        }

        logger.info('[Embedding Profiles v1] Manual reindex triggered', {
          profileId: id,
          scope,
        });

        // Full scope: invalidate every embedding status row up front so
        // the UI's pending counter reflects the work in flight. Partial
        // scope leaves status alone — the EMBEDDING_GENERATE jobs we're
        // about to enqueue will mark the affected rows themselves.
        let invalidatedCount = 0;
        if (scope === 'all') {
          invalidatedCount = await invalidateAllEmbeddings(id);
        }

        // Enqueue reindex job
        const jobId = await enqueueEmbeddingReindexAll({
          profileId: id,
          scope,
        });

        return successResponse({
          message:
            scope === 'mismatched-dim'
              ? 'Partial re-embedding job enqueued — only rows whose stored vector dim differs from the profile target will be re-embedded.'
              : 'Re-embedding job enqueued',
          jobId,
          scope,
          invalidatedCount,
        });
      } catch (error) {
        logger.error('[Embedding Profiles v1] Error triggering reindex', { profileId: id }, error instanceof Error ? error : undefined);
        return serverError('Failed to trigger reindex');
      }
    },

    reapply: async (req, { repos }, { id }) => {
      try {
        const profile = await repos.embeddingProfiles.findById(id);

        if (!profile) {
          return notFound('Embedding profile');
        }

        if (!profile.truncateToDimensions) {
          return badRequest(
            'Profile has no truncateToDimensions set. Re-apply only slices Matryoshka vectors; nothing to do.'
          );
        }

        logger.info('[Embedding Profiles v1] Manual re-apply (Matryoshka) triggered', {
          profileId: id,
          truncateToDimensions: profile.truncateToDimensions,
          normalizeL2: profile.normalizeL2,
        });

        const jobId = await enqueueEmbeddingReapplyProfile({
          profileId: id,
        });

        return successResponse({
          message: 'Embedding profile re-apply job enqueued. A backup of each affected database will be created before any rewrite.',
          jobId,
          targetDimensions: profile.truncateToDimensions,
        });
      } catch (error) {
        logger.error('[Embedding Profiles v1] Error triggering re-apply', { profileId: id }, error instanceof Error ? error : undefined);
        return serverError('Failed to trigger re-apply');
      }
    },
  })
);
