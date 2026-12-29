/**
 * Defaultable Profile Repository
 *
 * The shared body of the connection-profile, image-profile and
 * embedding-profile repositories: named, taggable profiles of which one is
 * the default (refactor 4.17 profile kernel, §5.2).
 * A subclass supplies its table and the noun its log lines and
 * error messages use.
 *
 * Three rules live here for all three kinds:
 *
 *  - **The name rule.** A name is unique within its kind, compared with
 *    `normalizeProfileName` (trimmed, every case folded). `findByName` and
 *    `isNameTaken` read the kind's rows and compare (the tables are small);
 *    the expression unique index on `(userId, lower(trim(name)))` is the
 *    backstop.
 *  - **One default.** `makeDefault` sets one profile as the default and clears
 *    every other in one statement. There is no unique index on `isDefault`
 *    (spec §8 item 13); this method is the door.
 *  - **Every write is announced.** A created, changed or deleted row publishes
 *    the `profiles` realtime topic, so another window's lists follow (#1064).
 *    It sits in the `_create` / `_update` / `_delete` bodies every public write
 *    ends in, an import's included. The usage counters move with every model
 *    call and do not go through them.
 */

import { logger } from '@/lib/logger';
import { normalizeProfileName } from '@/lib/profiles/names';
import { publishRealtime } from '@/lib/realtime/bus';
import { CreateOptions, TaggableBaseRepository } from './base.repository';
import { TaggableEntity, TypedQueryFilter } from '../interfaces';
import type { TableDefinition } from '../tables/define-table';
import { runAtomicallyOnMainDb } from './main-db';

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

  constructor(table: TableDefinition, options: DefaultableProfileOptions) {
    super(table);
    this.noun = options.noun;
    this.onFinderFailure = options.onFinderFailure;
  }

  /** Tell every open window that this kind's list changed. A no-op in the job child. */
  private announce(change: 'created' | 'updated' | 'deleted' | 'made default', id: string): void {
    logger.debug(`Announcing a ${this.noun} change`, { change, id });
    publishRealtime('profiles');
  }

  protected override async _create(
    data: Omit<T, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<T> {
    const created = await super._create(data, options);
    this.announce('created', created.id);
    return created;
  }

  protected override async _update(id: string, data: Partial<T>, known?: T): Promise<T | null> {
    const updated = await super._update(id, data, known);
    if (updated) this.announce('updated', id);
    return updated;
  }

  protected override async _delete(id: string): Promise<boolean> {
    const deleted = await super._delete(id);
    if (deleted) this.announce('deleted', id);
    return deleted;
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

  /**
   * Find a profile by name under the name rule: trimmed, any case. Answers
   * the oldest-listed match when an older database still holds two (the
   * migration that renames them runs at start-up). A failed read follows this
   * repository's finder-failure rule.
   */
  async findByName(name: string): Promise<T | null> {
    const wanted = normalizeProfileName(name);
    logger.debug(`Finding ${this.noun} by name`, { onFinderFailure: this.onFinderFailure });
    const rows =
      this.onFinderFailure === 'throw'
        ? await this.findByFilterOrThrow({} as TypedQueryFilter<T>)
        : await this.findByFilter({} as TypedQueryFilter<T>);
    return rows.find((row) => normalizeProfileName(row.name) === wanted) ?? null;
  }

  /**
   * Whether another profile of this kind already holds `name` under the name
   * rule (trimmed, any case). `exceptId` is the profile being renamed, which
   * may keep its own name. The read is strict whatever the finder-failure
   * rule: a check that read nothing must not answer "free" (#413).
   */
  async isNameTaken(name: string, exceptId?: string): Promise<boolean> {
    const wanted = normalizeProfileName(name);
    const rows = await this.findByFilterOrThrow({} as TypedQueryFilter<T>);
    const taken = rows.some((row) => row.id !== exceptId && normalizeProfileName(row.name) === wanted);
    logger.debug(`Checked whether a ${this.noun} name is taken`, { taken, renaming: exceptId !== undefined });
    return taken;
  }

  /** Find the default profile. */
  async findDefault(): Promise<T | null> {
    return this.findOneProfile({ isDefault: true });
  }

  /**
   * Make the profile `id` this kind's default and clear the flag on every
   * other, in one statement inside one transaction on the main connection:
   * only the rows whose flag differs from the target are written (their
   * `updatedAt` too), so making the current default the default again
   * changes nothing, and an id with no row changes nothing either (the
   * statement is guarded on the row existing). Parent-only: it writes through
   * the raw connection, which is read-only in the job child.
   *
   * @returns how many rows changed
   */
  async makeDefault(id: string): Promise<number> {
    return this.safeWrite(
      async () => {
        // The table exists before the raw statement reaches it.
        await this.getCollection();
        const table = this.collectionName;
        const changed = runAtomicallyOnMainDb(`Make default ${this.noun}`, (db) =>
          db
            .prepare(
              `UPDATE "${table}" SET "isDefault" = ("id" = ?), "updatedAt" = ? ` +
                `WHERE EXISTS (SELECT 1 FROM "${table}" WHERE "id" = ?) ` +
                `AND COALESCE("isDefault", 0) <> ("id" = ?)`
            )
            .run(id, this.getCurrentTimestamp(), id, id).changes
        );
        logger.debug(`Made default ${this.noun}`, { id, changed });
        if (changed > 0) this.announce('made default', id);
        return changed;
      },
      `Error making default ${this.noun}`,
      { id }
    );
  }
}
