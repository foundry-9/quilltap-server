/**
 * The delete of a project or a group.
 *
 * What the main database holds of it goes in one transaction or stays: its chats
 * stop naming it, and its history goes with the cursors and the filings, then the
 * row. Everything is found by value, so a row that does not validate goes like any
 * other, and nothing of its store is read: a store that is gone or damaged does not
 * keep its owner. The store itself stays, with the documents a history filed.
 *
 * What the mount index holds follows, each step on its own: the links to stores, a
 * group's memberships, a project's id on files (`deleteWithItsId`, which owes it in
 * the same transaction). Those tables are read before, so that while one cannot be,
 * nothing changes and the delete can be asked for again. A step that fails after the
 * commit is logged and does not make the delete a failure: the owner has gone.
 *
 * This is the one writer of the history tables beside `lib/history/` and
 * `lib/scene-close/`. Parent only: a person deletes a project or a group.
 *
 * @module projects/delete-owner
 */

import { getErrorMessage } from '@/lib/error-utils';
import type { StillFiledUnder } from '@/lib/api/contract/responses';
import { withConnectionTurn } from '@/lib/database/connection-turn';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { readTable } from '@/lib/database/table';
import { groups, projects } from '@/lib/database/tables/characters';
import { chats } from '@/lib/database/tables/chats';
import { histories, historyFilings, historySweepCursors } from '@/lib/database/tables/memory';
import { unitOfWork } from '@/lib/database/unit-of-work';
import { deleteWithItsId } from '@/lib/file-storage/deleted-ids';
import { logger } from '@/lib/logger';
import { publishRealtime } from '@/lib/realtime/bus';
import { getRepositories } from '@/lib/repositories/factory';

const log = logger.child({ module: 'projects:delete-owner' });

export type StoreOwnerKind = 'project' | 'group';

/** What went, or was changed, with a project or a group. */
export interface DeletedStoreOwner {
  /** The chats that are in no project now. */
  chats: number;
  /** The files its id came off. */
  files: number;
  /** The stores whose files still carry its id. */
  owedBy: StillFiledUnder[];
}

/**
 * The rows of the main database. Null, with nothing changed, when there is no such
 * owner. In a turn of its own, so that it lands in no other work's open transaction
 * and cannot be undone with it once the steps after it have run.
 */
function deleteRows(kind: StoreOwnerKind, id: string, owe: () => void): Promise<{ chats: number; histories: number } | null> {
  const who = `Delete of a ${kind}`;
  return withConnectionTurn('main', who, async () => unitOfWork('main', who, (tx) => {
    if (!tx.table(kind === 'project' ? projects : groups).deleteById(id)) return null;
    const unfiled = kind === 'project' ? tx.table(chats).updateWhere({ projectId: id }, { projectId: null }) : 0;
    const kept = tx.table(histories).select({ ownerKind: kind, ownerId: id }, { columns: ['id'] });
    for (const { id: historyId } of kept) {
      tx.table(historySweepCursors).deleteWhere({ historyId });
      tx.table(historyFilings).deleteWhere({ historyId });
      tx.table(histories).deleteById(historyId);
    }
    owe();
    tx.afterCommit(() => {
      if (kind === 'project') publishRealtime('projects');
      if (unfiled > 0) publishRealtime('chatLists');
      if (kept.length > 0) publishRealtime('histories');
    });
    return { chats: unfiled, histories: kept.length };
  }));
}

/** A step after the commit. */
async function follow(step: string, ids: object, work: () => Promise<number>): Promise<void> {
  try {
    log.debug('Cleaned up after a deleted owner', { ...ids, step, rows: await work() });
  } catch (error) {
    log.warn('A clean-up after the delete of an owner failed; its rows are left behind', { ...ids, step, error: getErrorMessage(error) });
  }
}

/**
 * Delete a project or a group with all that is its own.
 *
 * @returns null when there is no such owner
 * @throws when something of it cannot be read or a row cannot be deleted; all of it is
 *   then as it was
 */
export async function deleteStoreOwner(kind: StoreOwnerKind, id: string): Promise<DeletedStoreOwner | null> {
  const ids = { kind, id };
  // By the column: the finders read the store, or leave out a damaged row.
  if (readTable(kind === 'project' ? projects : groups, requireMainDb(`Delete of a ${kind}`)).count({ id }) === 0) {
    log.debug('No such owner to delete', ids);
    return null;
  }

  const repos = getRepositories();
  const history = await repos.histories.countOrThrow({ ownerKind: kind, ownerId: id });
  const links = kind === 'project'
    ? await repos.projectDocMountLinks.countOrThrow({ projectId: id })
    : await repos.groupDocMountLinks.countOrThrow({ groupId: id });
  const members = kind === 'group' ? await repos.groupCharacterMembers.countOrThrow({ groupId: id }) : 0;
  log.debug('All that goes with an owner can be read', { ...ids, history, links, members });

  const { removed, files, owedBy } = kind === 'project'
    ? await deleteWithItsId('project', id, (owe) => deleteRows(kind, id, owe))
    : { removed: await deleteRows(kind, id, () => undefined), files: 0, owedBy: [] };
  if (!removed) {
    log.debug('The owner went while its delete was under way', ids);
    return null;
  }

  if (kind === 'project') {
    await follow('store links', ids, () => repos.projectDocMountLinks.deleteByProjectId(id));
  } else {
    await follow('store links', ids, () => repos.groupDocMountLinks.deleteByGroupId(id));
    await follow('memberships', ids, () => repos.groupCharacterMembers.deleteByGroupId(id));
  }
  log.info('Deleted a store\'s owner', { ...ids, ...removed, files, owedBy: owedBy.length });
  return { chats: removed.chats, files, owedBy };
}
