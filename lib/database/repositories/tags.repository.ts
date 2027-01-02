/**
 * Tags Repository
 *
 * Backend-agnostic repository for Tag entities.
 * Works with SQLite through the database abstraction layer.
 */

import { logger } from '@/lib/logger';
import { Tag } from '@/lib/schemas/types';
import { AbstractBaseRepository, CreateOptions } from './base.repository';
import type { TypedQueryFilter } from '../interfaces';
import { sanitizeGlyphSvgForWrite } from '@/lib/glyph/write';
import { tags } from '../tables/settings';
import { TagsByName, tagNameKey } from '@/lib/tags/name';

/**
 * A tag's style with its SVG glyph cleaned — the one place tag styles are
 * written. Throws `GlyphSvgError` (a 400 at the route) for an SVG that will
 * not do.
 */
function withSanitisedGlyph<T extends Partial<Tag>>(data: T, id: string | null): T {
  const style = data.visualStyle;
  if (!style || style.svg === undefined) return data;
  return { ...data, visualStyle: { ...style, svg: sanitizeGlyphSvgForWrite(style.svg, { surface: 'tag', id }) } };
}

/**
 * Tags Repository
 * Implements CRUD operations for tags with case-insensitive search.
 */
export class TagsRepository extends AbstractBaseRepository<Tag> {
  constructor() {
    super(tags);
  }

  /**
   * The tag with this name, by the one comparison (`lib/tags/name.ts`). It reads
   * every tag, because `nameLower` of an older row can be spelled another way.
   *
   * @throws RepositoryReadError
   */
  async findByName(name: string): Promise<Tag | null> {
    const { rows } = await this.readEvery();
    return new TagsByName(rows).find(name) ?? null;
  }

  /**
   * The tag with this name ({@link findByName}), created if there is none.
   * A caller that brings tags in by name (a character card) uses this rather
   * than a find-then-create of its own. An import has many, and reads the tags
   * once (`lib/backup/arrival/tags.ts`).
   */
  async findOrCreateByName(name: string): Promise<Tag> {
    const trimmed = name.trim();
    const existing = await this.findByName(trimmed);
    if (existing) {
      return existing;
    }
    logger.debug('Creating tag by name', { name: trimmed });
    return this.create({ name: trimmed, nameLower: tagNameKey(trimmed), quickHide: false });
  }

  /**
   * Find tags by multiple IDs
   */
  async findByIds(ids: string[]): Promise<Tag[]> {
    if (ids.length === 0) {
      return [];
    }

    return this.findByFilter({ id: { $in: ids } } as TypedQueryFilter<Tag>);
  }

  /**
   * Create a new tag
   * @param data The tag data
   * @param options Optional CreateOptions to specify ID and createdAt (for sync)
   */
  async create(
    data: Omit<Tag, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<Tag> {
    data = withSanitisedGlyph(data, options?.id ?? null);
    return this.safeWrite(
      async () => {
        // Auto-generate nameLower from name if not provided
        const nameLower = data.nameLower ? data.nameLower.toLowerCase() : tagNameKey(data.name);
        const quickHide = typeof data.quickHide === 'boolean' ? data.quickHide : false;

        const tagData = {
          ...data,
          nameLower,
          quickHide,
        };

        const tag = await this._create(tagData, options);

        logger.info('Tag created successfully', {
          tagId: tag.id,
          name: data.name,
        });

        return tag;
      },
      'Error creating tag',
      { name: data.name }
    );
  }

  /**
   * Update a tag
   */
  async update(id: string, data: Partial<Tag>): Promise<Tag | null> {
    data = withSanitisedGlyph(data, id);
    return this.safeWrite(
      async () => {
        const updateData = { ...data };
        if (data.name) {
          // A name that is still the same one keeps its `nameLower`: two tags from
          // before `tagNameKey` can share a key, and only the old spelling parts them.
          const stored = await this.readForUpdate(id);
          if (!stored || tagNameKey(stored.name) !== tagNameKey(data.name)) updateData.nameLower = tagNameKey(data.name);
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
