/**
 * Who has a store as its own: the characters whose vault it is, and the projects
 * and groups whose official store it is. Whatever goes by the answer (a write, a
 * delete, a rename, a change of type, a move) asks here.
 *
 * The answer comes from the id, name and pointer columns, so an owner has its store
 * whether or not the rest of its row validates, and a read that fails throws: an
 * empty answer means that every table was read and nobody has the store. Asked each
 * time and kept nowhere. Reads only, so the job child asks it too.
 *
 * General is a setting's store and has no holder here (`classifyMountOrThrow` asks for it
 * as well, as `built-in-store-ids.ts` does for all three). For a label or a list,
 * `classifyMount` (`reach.ts`) will do. Held by
 * `__tests__/unit/lib/mount-index/store-holders-chokepoint.test.ts`.
 *
 * @module mount-index/store-holders
 */

import { isInvalidRowError } from '@/lib/database/repository-errors';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/locator';

const LOG_CONTEXT = 'mount-index.store-holders';

export type StoreHolderKind = 'character' | 'project' | 'group';

const tables = () => {
  const { characters, projects, groups } = getRepositories();
  return { character: characters, project: projects, group: groups };
};

/** One that has a store as its own. */
export interface StoreHolder {
  kind: StoreHolderKind;
  id: string;
  /** As a refusal names it. */
  name: string;
  mountPointId: string;
  /** True only for an archived character. */
  archived: boolean;
}

/** In the order in which a store that has several holders names one. */
const EVERY_KIND: readonly StoreHolderKind[] = ['character', 'project', 'group'];

/**
 * The holders of these stores, one question to each table asked, however many
 * stores there are. Those that are not archived come first; of these the characters,
 * then the projects, then the groups, and of one kind the oldest. Whether a store may
 * take anything new is asked of all of them, since one archived character keeps it
 * from that; whose shelf it is, of {@link mainHolder}.
 *
 * @param kinds the tables to ask, for a caller that only some holders concern
 * @throws RepositoryReadError when one of them cannot be read
 */
export async function holdersOfStores(
  mountPointIds: readonly string[],
  kinds: readonly StoreHolderKind[] = EVERY_KIND,
): Promise<StoreHolder[]> {
  const table = tables();
  const asked = EVERY_KIND.filter((kind) => kinds.includes(kind));
  const found = await Promise.all(asked.map(async (kind) =>
    (await table[kind].findHoldersOfStores(mountPointIds)).map((row): StoreHolder => ({
      kind,
      id: row.id,
      name: typeof row.name === 'string' && row.name.trim() !== '' ? row.name : `an unnamed ${kind}`,
      mountPointId: row.mountPointId,
      archived: !!row.archivedAt,
    }))));
  const holders = found.flat();
  logger.debug('Asked who has a store as its own', {
    context: LOG_CONTEXT, stores: mountPointIds.length, kinds: asked, holders: holders.map(({ kind, id }) => `${kind}:${id}`),
  });
  return [...holders.filter((holder) => !holder.archived), ...holders.filter((holder) => holder.archived)];
}

/** {@link holdersOfStores} of one store. */
export function holdersOfStore(mountPointId: string, kinds?: readonly StoreHolderKind[]): Promise<StoreHolder[]> {
  return holdersOfStores([mountPointId], kinds);
}

/**
 * The one of a store's holders whose shelf it is, where only one can be: whose
 * scenario, disguise or Inventory is in it. It is the first that is not archived;
 * where several of that one's kind are not, the first of them whose record is sound,
 * because nothing can be looked up of another. A character has its vault whatever the
 * state of its record, and whichever projects and groups have the store too. Null
 * when nobody has the store.
 *
 * @throws RepositoryReadError when it goes by the records and one cannot be read
 */
export async function mainHolder(holders: readonly StoreHolder[]): Promise<StoreHolder | null> {
  const awake = holders.filter((holder) => !holder.archived);
  const first = awake.filter(({ kind }) => kind === awake[0].kind);
  if (first.length > 1) {
    for (const holder of first) if (!(await recordIsDamaged(holder))) return holder;
  }
  return first[0] ?? holders[0] ?? null;
}

/** Whether the record of a holder is damaged. @throws RepositoryReadError when it cannot be read */
async function recordIsDamaged({ kind, id }: Pick<StoreHolder, 'kind' | 'id'>): Promise<boolean> {
  try {
    await withStrictRepositoryFailures(async () => { await tables()[kind].findByIdRaw(id); });
    return false;
  } catch (error) {
    const damaged = isInvalidRowError(error);
    logger.debug('The record of a holder was looked at', { context: LOG_CONTEXT, kind, id, damaged, error: getErrorMessage(error) });
    if (damaged) return true;
    throw error;
  }
}

/** A holder as a refusal names it. */
export interface NamedHolder {
  id: string;
  /** The name; for one whose record is damaged, with its id and that fact in brackets. */
  label: string;
  damaged: boolean;
}

/**
 * The words in which a refusal names a holder. One whose record is damaged is in no
 * list of characters, projects or groups, so its id is told with its name. Asked only
 * once an act is refused: the refusal stands whatever this finds, and a record that
 * cannot be read just now is named without more.
 */
export async function nameHolder({ kind, id, name }: Pick<StoreHolder, 'kind' | 'id' | 'name'>): Promise<NamedHolder> {
  // A failed read has been logged, and changes no more than the words.
  const damaged = await recordIsDamaged({ kind, id }).catch(() => false);
  return { id, label: damaged ? `${name} (id ${id}; the record of this ${kind} is damaged)` : name, damaged };
}

/** "Ada", "Ada and Bertram", "Ada, Bertram and Cleo". */
export function inOneList(labels: readonly string[]): string {
  return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}` : labels[0] ?? '';
}

/** Every holder of a store, as a refusal names them. */
export interface NamedHolders {
  /** As {@link inOneList} writes them. */
  label: string;
  /** The ids of those whose record is damaged. */
  damagedIds: string[];
}

/** {@link nameHolder} of all of a store's holders: none of them is left for the next refusal to name. */
export async function nameHolders(holders: readonly Pick<StoreHolder, 'kind' | 'id' | 'name'>[]): Promise<NamedHolders> {
  const named = await Promise.all(holders.map(nameHolder));
  return {
    label: inOneList(named.map(({ label }) => label)),
    damagedIds: named.filter(({ damaged }) => damaged).map(({ id }) => id),
  };
}
