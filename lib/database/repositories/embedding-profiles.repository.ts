/**
 * Embedding Profiles Repository
 *
 * Backend-agnostic repository for EmbeddingProfile entities.
 * Works with SQLite through the database abstraction layer.
 */

import { logger } from '@/lib/logger';
import { EmbeddingProfile } from '@/lib/schemas/types';
import { DefaultableProfileRepository } from './defaultable-profile.repository';
import { embeddingProfiles } from '../tables/settings';

/**
 * Embedding Profiles Repository
 * CRUD for embedding profiles with user-scoping, tag support and
 * default-profile management, inherited from
 * {@link DefaultableProfileRepository}. Its finders answer null when the read
 * itself fails, where the image-profile finders rethrow.
 */
export class EmbeddingProfilesRepository extends DefaultableProfileRepository<EmbeddingProfile> {
  constructor() {
    super(embeddingProfiles, { noun: 'embedding profile', onFinderFailure: 'null' });
  }

  /**
   * Find the instance's default embedding profile, whoever owns it — for
   * instance-level passes (boot, scheduled maintenance) that have no user in
   * hand. Single-user instances hold one default.
   */
  async findInstanceDefault(): Promise<EmbeddingProfile | null> {
    return this.safeQuery(
      async () => (await this.findOneByFilter({ isDefault: true })) ?? null,
      'Error finding the instance default embedding profile',
      {},
      null
    );
  }

  /**
   * Fail unless this profile is still the default. The job child buffers it with
   * the job's writes (`METHOD_OVERRIDES`), so the parent asks inside the job's
   * transaction, and a job whose profile was replaced while it ran lands nothing.
   *
   * @throws when another profile is the default, none is, or it cannot be read.
   */
  async requireStillDefault(id: string): Promise<void> {
    const current = await this.findOneByFilterOrThrow({ isDefault: true });
    logger.debug('Checked that an embedding profile is still the default', { id, defaultProfileId: current?.id ?? null });
    if (current?.id !== id) throw new Error('The embedding profile is no longer the default, so nothing was changed for it');
  }
}
