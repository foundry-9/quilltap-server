/**
 * How a tag comes in: with a `.qtap` import, or with a backup imported as new
 * data (refactor 5.1, S14.P7).
 *
 * A tag is the same as one here when its id is here, or else when its name is
 * (`lib/tags/name.ts`). Then the one here is used, under every conflict
 * strategy: it is never renamed and never made twice. The tags here are read
 * once for a whole import. When they cannot be read, nobody knows which are here:
 * a `.qtap` import makes no tag, writes no row with the tags of the file
 * (`import/quilltap-import/unread-tags.ts`) and gives one warning, and Import as
 * New Data stops before it has written anything.
 *
 * A restore that replaces what is here has nothing to match, and writes the
 * backup's tags as they are.
 *
 * @module backup/arrival/tags
 */

import { DomainError } from '@/lib/domain-error';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { Tag } from '@/lib/schemas/types';
import { TagsByName, tagNameKey } from '@/lib/tags/name';
import { insertUnderPolicy, type InsertOutcome } from '../insert-policy';
import type { UuidRemapper } from '../uuid-remapper';

const moduleLogger = logger.child({ module: 'backup:arrival-tags' });

type TagsRepository = RepositoryContainer['tags'];
interface NamedTag { id: string; name: string }

/** The tags that are here, and those that this import has added. */
class TagsHere {
  private readonly byId = new Map<string, { id: string }>();
  private readonly byName: TagsByName<NamedTag>;

  constructor(tags: readonly NamedTag[], damagedIds: readonly string[] = []) {
    this.byName = new TagsByName(tags);
    // A damaged tag is here all the same; only its name is not known.
    for (const id of damagedIds) this.byId.set(id, { id });
    for (const tag of tags) this.byId.set(tag.id, tag);
  }

  find(tag: NamedTag): { id: string } | null {
    return this.byId.get(tag.id) ?? this.byName.find(tag.name) ?? null;
  }

  add(tag: NamedTag): void {
    this.byId.set(tag.id, tag);
    this.byName.add(tag);
  }
}

/** @throws RepositoryReadError */
export async function readTagsHere(repo: Pick<TagsRepository, 'readEvery'>): Promise<TagsHere> {
  const { rows, skipped } = await repo.readEvery();
  moduleLogger.debug('Read the tags that are here', { tags: rows.length, damaged: skipped.length });
  return new TagsHere(rows, skipped.flatMap(({ id }) => id ?? []));
}

/** What is known of an arriving tag: a whole row, or only the name beside an id. */
export type ArrivingTag = NamedTag & Partial<Pick<Tag, 'quickHide' | 'visualStyle'>>;

/** The tags of one `.qtap` import. */
export class TagArrivals {
  private here?: Promise<TagsHere | null>;
  /** Tags made for the rows that name them, which the file does not list as tags. */
  madeByName = 0;

  constructor(private readonly repo: TagsRepository, private readonly warnings: string[]) {}

  /** The tags here, or null with the one warning when they cannot be read. */
  private tagsHere(): Promise<TagsHere | null> {
    return (this.here ??= readTagsHere(this.repo).catch((error: unknown) => {
      moduleLogger.warn('The tags that are here could not be read; no tag is brought in', { error: getErrorMessage(error) });
      this.warnings.push('The tags that are here could not be read, so no tags were imported. New items arrived without their tags. A character, chat, profile or template that was overwritten kept the tags it had; an overwritten file or picture may have lost some of its tags. Import the file again with Overwrite once the tags can be read.');
      return null;
    }));
  }

  async areReadable(): Promise<boolean> {
    return (await this.tagsHere()) !== null;
  }

  /**
   * Bring one tag in. `overwrite` gives a tag that is here the look and the
   * quick-hide of the arriving one, and leaves its name.
   */
  async arrive(
    tag: ArrivingTag,
    options: { overwrite: boolean; preserveIds?: boolean; idMap: Map<string, string> },
  ): Promise<InsertOutcome> {
    const here = await this.tagsHere();
    if (!here) return { status: 'failed' };

    let addedMeanwhile = false;
    const outcome = await insertUnderPolicy<{ id: string }>({
      kind: 'tag',
      label: tag.name,
      incomingId: tag.id,
      strategy: options.overwrite ? 'overwrite' : 'skip',
      preserveIds: options.preserveIds,
      findExisting: async () => here.find(tag),
      create: async ({ id }) => {
        try {
          const made = await this.repo.create(
            { name: tag.name, nameLower: tagNameKey(tag.name), quickHide: tag.quickHide ?? false, visualStyle: tag.visualStyle },
            id ? { id } : undefined,
          );
          here.add(made);
          return made;
        } catch (error) {
          // A person can add a tag of this name while a long import runs.
          const added = await this.repo.findByName(tag.name);
          if (!added) throw error;
          moduleLogger.debug('A tag of this name was added during the import', { incomingId: tag.id, tagId: added.id });
          addedMeanwhile = true;
          here.add(added);
          return added;
        }
      },
      overwrite: {
        update: (existing) => this.repo.update(existing.id, {
          ...(tag.visualStyle !== undefined && { visualStyle: tag.visualStyle }),
          ...(tag.quickHide !== undefined && { quickHide: tag.quickHide }),
        }),
      },
      idMap: options.idMap,
      warnings: this.warnings,
    });
    return addedMeanwhile ? { ...outcome, status: 'skipped' } : outcome;
  }

  /**
   * The tags of a row that this import wrote (a character, a chat, a template),
   * by the names the file gives beside their ids. Each is mapped to the one
   * here, or made. Never asked for a row that was skipped: that one keeps the
   * tags it has, and no tag is made for it.
   */
  async arriveNamedBy(row: TagNaming, options: { preserveIds?: boolean; idMap: Map<string, string> }): Promise<void> {
    for (const tag of namedTagsOf(row)) {
      if (options.idMap.has(tag.id)) continue;
      const { status } = await this.arrive(tag, { ...options, overwrite: false });
      if (status === 'created') this.madeByName++;
    }
  }
}

/** The part of an exported row that says what its tags are called. */
export interface TagNaming {
  tags?: unknown;
  _tags?: unknown;
  _tagNames?: unknown;
}

/**
 * The tags of an exported row that the file names. A file from before `_tags`
 * has `_tagNames` alone, without the names that could not be read: its names
 * belong to the ids only when there is one for each.
 */
export function namedTagsOf(row: TagNaming): NamedTag[] {
  const ids: unknown[] = Array.isArray(row.tags) ? row.tags : [];
  let named: unknown[] = [];
  if (Array.isArray(row._tags)) named = row._tags;
  else if (Array.isArray(row._tagNames) && row._tagNames.length === ids.length) {
    const names: unknown[] = row._tagNames;
    named = ids.map((id, index) => ({ id, name: names[index] }));
  } else if (ids.length > 0) {
    moduleLogger.debug('The file does not say which names the tags of a row have', { tags: ids.length });
  }
  const carried = new Set(ids);
  return named.flatMap((entry) => {
    const { id, name } = (entry ?? {}) as Partial<NamedTag>;
    if (typeof id !== 'string' || !carried.has(id) || typeof name !== 'string' || name.trim() === '') return [];
    return [{ id, name: name.trim() }];
  });
}

/** Import as New Data was given up before its first write: the tags here could not be read. */
export class TagsUnreadableError extends DomainError {
  constructor(cause: unknown) {
    super(
      'The tags that are here could not be read, so it is not known which tags of the backup you already have. Nothing was imported. '
        + 'Try again; if it keeps failing, restart Quilltap.',
      { status: 503, code: 'TAGS_UNREADABLE' },
    );
    this.name = 'TagsUnreadableError';
    this.cause = cause;
  }
}

/**
 * For a backup imported as new data, before its rows are remapped: give each of
 * its tags the id it will have here, so that every reference follows. A tag
 * that is here gives its own; of two with one name in the backup, the second
 * gets the first one's. Answers the new ids of the tags that are to be written.
 *
 * @throws TagsUnreadableError when the tags here cannot be read: every reference
 *   would have to be written with an id that may name nothing
 */
export async function matchBackupTags(
  tags: readonly NamedTag[],
  remapper: UuidRemapper,
  repo: Pick<TagsRepository, 'readEvery'>,
): Promise<Set<string>> {
  const toWrite = new Set<string>();
  if (tags.length === 0) return toWrite;
  let here: TagsHere;
  try {
    here = await readTagsHere(repo);
  } catch (error) {
    moduleLogger.warn('The tags that are here could not be read; nothing is imported', { error: getErrorMessage(error) });
    throw new TagsUnreadableError(error);
  }
  for (const tag of tags) {
    const existing = here.find(tag);
    if (existing) {
      remapper.adopt(tag.id, existing.id);
      continue;
    }
    const id = remapper.remap(tag.id);
    toWrite.add(id);
    here.add({ id, name: tag.name });
  }
  moduleLogger.debug('Matched the tags of a backup with those here', { tags: tags.length, toWrite: toWrite.size });
  return toWrite;
}
