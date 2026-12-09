/**
 * Tags Repository
 *
 * Backend-agnostic repository for Tag entities.
 * Works with SQLite through the database abstraction layer.
 */

import { logger } from '@/lib/logger';
import { Tag, TagSchema } from '@/lib/schemas/types';
import { UserOwnedBaseRepository, CreateOptions, type OwnedCreateInput } from './base.repository';

/**
 * Tags Repository
 * Implements CRUD operations for tags with user-scoping and case-insensitive search.
 */
export class TagsRepository extends UserOwnedBaseRepository<Tag> {
  constructor() {
    super('tags', TagSchema);
  }

  /**
   * Find tag by name (case-insensitive)
   */
  async findByName(userId: string, name: string): Promise<Tag | null> {
    const nameLower = name.toLowerCase();

    return this.safeQuery(
      () => this.findOneByFilter({
        userId,
        nameLower,
      }),
      'Error finding tag by name',
      { userId, name }
    );
  }

  /**
   * Create a new tag
   * @param data The tag data
   * @param options Optional CreateOptions to specify ID and createdAt (for sync)
   */
  async create(
    data: OwnedCreateInput<Tag>,
    options?: CreateOptions
  ): Promise<Tag> {
    return this.safeQuery(
      async () => {
        // Auto-generate nameLower from name if not provided
        const nameLower = (data.nameLower || data.name).toLowerCase();
        const quickHide = typeof data.quickHide === 'boolean' ? data.quickHide : false;

        const tagData = {
          ...data,
          nameLower,
          quickHide,
        };

        const tag = await this._create(tagData, options);

        logger.info('Tag created successfully', {
          tagId: tag.id,
          userId: data.userId,
          name: data.name,
        });

        return tag;
      },
      'Error creating tag',
      { userId: data.userId, name: data.name }
    );
  }

  /**
   * Update a tag
   */
  async update(id: string, data: Partial<Tag>): Promise<Tag | null> {
    return this.safeQuery(
      async () => {
        // If name is being updated, update nameLower as well
        const updateData = { ...data };
        if (data.name) {
          updateData.nameLower = data.name.toLowerCase();
        }

        const tag = await this._update(id, updateData);

        if (tag) {
          logger.info('Tag updated successfully', { tagId: id });
        }

        return tag;
      },
      'Error updating tag',
      { tagId: id }
    );
  }
}
