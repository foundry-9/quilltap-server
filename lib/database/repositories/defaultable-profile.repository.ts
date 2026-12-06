/**
 * Defaultable Profile Repository
 *
 * The shared body of the image-profile and embedding-profile repositories:
 * named, user-owned, taggable profiles of which one per user is the default.
 * A subclass supplies its collection, schema and the noun its log lines and
 * error messages use.
 */

import { z } from 'zod';
import { logger } from '@/lib/logger';
import { TaggableBaseRepository } from './base.repository';
import { TaggableEntity, TypedQueryFilter } from '../interfaces';

/** What a profile must carry for the shared operations. */
export interface DefaultableProfile extends TaggableEntity {
  name: string;
  provider: string;
  isDefault: boolean;
}

export interface DefaultableProfileOptions {
  /** The profile kind in lower case, as log lines and errors name it ("image profile"). */
  noun: string;
  /**
   * What `findByName` / `findDefault` do when the read itself fails:
   * rethrow (`'throw'`) or answer as though nothing was found (`'null'`).
   * Either way the failure is logged once, by the base finder.
   */
  onFinderFailure: 'throw' | 'null';
}

export abstract class DefaultableProfileRepository<
  T extends DefaultableProfile,
> extends TaggableBaseRepository<T> {
  private readonly noun: string;
  private readonly onFinderFailure: 'throw' | 'null';

  constructor(collectionName: string, schema: z.ZodType, options: DefaultableProfileOptions) {
    super(collectionName, schema);
    this.noun = options.noun;
    this.onFinderFailure = options.onFinderFailure;
  }

  /**
   * One profile matching `filter`, under this repository's finder-failure
   * rule. `'throw'` reads through the strict finder: the ordinary one answers
   * null for a failed read before any wrapper could rethrow it, which made the
   * two rules behave alike (#413).
   */
  private async findOneProfile(filter: Record<string, unknown>): Promise<T | null> {
    logger.debug(`Finding ${this.noun}`, { ...filter, onFinderFailure: this.onFinderFailure });
    const typed = filter as TypedQueryFilter<T>;
    if (this.onFinderFailure === 'throw') {
      return (await this.findOneByFilterOrThrow(typed)) ?? null;
    }
    return this.safeQuery(
      async () => (await this.findOneByFilter(typed)) ?? null,
      `Error finding ${this.noun}`,
      filter,
      null
    );
  }

  /** Find a user's profile by name. */
  async findByName(userId: string, name: string): Promise<T | null> {
    return this.findOneProfile({ userId, name });
  }

  /** Find a user's default profile. */
  async findDefault(userId: string): Promise<T | null> {
    return this.findOneProfile({ userId, isDefault: true });
  }

  /** Clear `isDefault` on every profile a user has, so a new default stands alone. */
  async unsetAllDefaults(userId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.updateMany(
          { userId, isDefault: true } as TypedQueryFilter<T>,
          { isDefault: false } as Partial<T>
        );
        logger.info(`All default ${this.noun}s unset for user`, { userId, modifiedCount: count });
        return count;
      },
      `Error unsetting all default ${this.noun}s`,
      { userId }
    );
  }
}
