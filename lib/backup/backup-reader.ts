/**
 * The one way a backup reads the repositories.
 *
 * A backup of a damaged instance is made all the same, and names what it lacks,
 * because a Replace restore deletes the instance's data first. So no read of
 * one may answer empty in silence: a read that fails and a row that no longer
 * validates both go into {@link BackupGaps}. Every repository call of
 * `backup-service.ts` stands in a callback handed to a {@link BackupReader};
 * the gate is `__tests__/unit/lib/backup/backup-reader-chokepoint.test.ts`.
 *
 * A mistake in our own code (a column that is not there) is no gap. It is
 * thrown, and stops the backup.
 *
 * @module backup/backup-reader
 */

import { logger } from '@/lib/logger';
import { isDatabaseUnavailableError, isUnreadableError } from '@/lib/database/repository-errors';
import { skippedIds, type EveryRow, type SkippedRow } from '@/lib/database/repositories/every-row';
import { getErrorMessage } from '@/lib/error-utils';
import { forEachRow } from '@/lib/utils/for-each-row';
import { noLossBecause, type BackupPart } from './backup-parts';
import type { BackupGaps } from './unread-parts';

const moduleLogger = logger.child({ module: 'backup:reader' });

/** How many titles or ids a gap names before the rest is only counted. */
const NAMED = 20;

/** `“A”, “B” and 3 more`. */
export function someOf(names: readonly string[]): string {
  const more = names.length - NAMED;
  return names.slice(0, NAMED).join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/** What rows hang on: a chat or a character. */
export interface Owner {
  id: string;
  /** Its title or name in quotation marks, or its id. */
  label: string;
  /** Whether its own row is in the backup. Without it nothing can hold what hangs on it. */
  carried: boolean;
}

export interface Owners {
  one: string;
  many: string;
  all: Owner[];
}

/** The owners a read found, those among them whose own row is damaged. */
export function ownersOf<T extends { id: string }>(
  noun: Pick<Owners, 'one' | 'many'>,
  every: EveryRow<T>,
  nameOf: (row: T) => string | null | undefined,
): Owners {
  return {
    ...noun,
    all: [
      ...every.rows.map((row) => ({ id: row.id, label: nameOf(row) ? `“${nameOf(row)}”` : row.id, carried: true })),
      ...skippedIds(every.skipped).map((id) => ({ id, label: id, carried: false })),
    ],
  };
}

/** `the chat “A”`, `3 chats (“A”, “B”, “C”)`. */
function phraseFor({ one, many }: Owners, list: readonly Owner[], adjective = ''): string {
  const labels = list.map(({ label }) => label);
  return list.length === 1 ? `the ${adjective}${one} ${labels[0]}` : `${list.length} ${adjective}${many} (${someOf(labels)})`;
}

const counted = ({ one, many }: BackupPart, count: number): string => `${count} ${count === 1 ? one : many}`;

/** Rows left out, and whose they are. */
class LeftOut {
  count = 0;
  readonly owners: Owner[] = [];

  add(owner: Owner, count: number): void {
    if (count === 0) return;
    this.count += count;
    this.owners.push(owner);
  }
}

export class BackupReader {
  /** The databases already said to be closed. */
  private readonly closed = new Set<string>();

  constructor(readonly gaps: BackupGaps) {}

  /** The rows of one part of the instance. What could not be read, or does not validate, is a gap. */
  async rows<T>(part: BackupPart, read: () => Promise<EveryRow<T>>): Promise<T[]> {
    return (await this.every(part, read))?.rows ?? [];
  }

  /** {@link rows} for a caller that also needs to know which rows were left out. Null: nothing could be read. */
  async every<E extends EveryRow<unknown>>(part: BackupPart, read: () => Promise<E>): Promise<E | null> {
    const every = await this.attempt(part, read, () => this.gaps.notRead(
      { kind: 'table', name: part.name, contents: part.whole ?? `the ${part.many}` },
      noLossBecause(part),
    ));
    if (every) {
      this.damaged(part, every.skipped.length, part.namesIds ? idsOf(every.skipped) : '');
      moduleLogger.debug('Read a part for the backup', { part: part.name, rows: every.rows.length, skipped: every.skipped.length });
    }
    return every;
  }

  /**
   * The rows that hang on each owner, by its id. All that could not be read is
   * one gap, however many owners it concerns, and so are the damaged rows. What
   * hangs on an owner whose own row is damaged is left out, and is a gap too.
   */
  async rowsOf<T>(part: BackupPart, owners: Owners, read: (ownerId: string) => Promise<EveryRow<T>>): Promise<Map<string, T[]>> {
    const rows = new Map<string, T[]>();
    const unread: Owner[] = [];
    const damaged = new LeftOut();
    const homeless = new LeftOut();
    await forEachRow(owners.all, async (owner) => {
      const every = await this.attempt(part, () => read(owner.id), () => { unread.push(owner); });
      if (!every) return;
      if (owner.carried) {
        rows.set(owner.id, every.rows);
        damaged.add(owner, every.skipped.length);
      } else {
        homeless.add(owner, every.rows.length + every.skipped.length);
      }
    });

    if (unread.length > 0) {
      this.gaps.notRead({ kind: 'rows', name: part.name, contents: `the ${part.many} of ${phraseFor(owners, unread)}` }, noLossBecause(part));
    }
    if (damaged.count > 0) this.damaged(part, damaged.count, ` of ${phraseFor(owners, damaged.owners)}`);
    this.homeless(part, owners, homeless);
    moduleLogger.debug('Read what hangs on each owner for the backup', {
      part: part.name, owners: owners.all.length, unread: unread.length, damaged: damaged.count, homeless: homeless.count,
    });
    return rows;
  }

  /**
   * {@link rows} of a table read whole whose rows hang on an owner each. Those
   * of an owner whose own row is damaged are left out, and are a gap.
   */
  async rowsHeldBy<T>(part: BackupPart, owners: Owners, ownerIdOf: (row: T) => string, read: () => Promise<EveryRow<T>>): Promise<T[]> {
    const rows = await this.rows(part, read);
    const damagedOwners = new Map(owners.all.filter(({ carried }) => !carried).map((owner) => [owner.id, owner]));
    if (damagedOwners.size === 0) return rows;
    const counts = new Map<Owner, number>();
    const held = rows.filter((row) => {
      const owner = damagedOwners.get(ownerIdOf(row));
      if (owner) counts.set(owner, (counts.get(owner) ?? 0) + 1);
      return !owner;
    });
    const homeless = new LeftOut();
    for (const [owner, count] of counts) homeless.add(owner, count);
    this.homeless(part, owners, homeless);
    moduleLogger.debug('Left out what hangs on a damaged owner', { part: part.name, rows: held.length, homeless: homeless.count });
    return held;
  }

  /** What hangs on damaged owners, which nothing in the backup can hold. Search data of a chat that is lost is no loss of its own. */
  private homeless(part: BackupPart, owners: Owners, left: LeftOut): void {
    if (left.count === 0 || part.derived) return;
    const contents = `${counted(part, left.count)} of ${phraseFor(owners, left.owners, 'damaged ')}`;
    const [are, them] = left.count === 1 ? ['is', 'it'] : ['are', 'them'];
    this.gaps.unreadPart(
      `${contents} ${are} not in this backup, which cannot hold ${them} without the ${left.owners.length === 1 ? owners.one : owners.many}; restoring it in replace mode will remove ${them} for good`,
      { kind: 'rows', name: part.name, count: left.count, contents },
    );
  }

  /** Null, and `missed` told, when the part could not be read. */
  private async attempt<R>(part: BackupPart, read: () => Promise<R>, missed: () => void): Promise<R | null> {
    try {
      return await read();
    } catch (error) {
      if (!isUnreadableError(error)) throw error;
      moduleLogger.error('Could not read a part for the backup', { part: part.name, error: getErrorMessage(error) });
      if (part.database && isDatabaseUnavailableError(error.cause)) {
        if (!this.closed.has(part.database.kind)) this.gaps.notRead(part.database);
        this.closed.add(part.database.kind);
      } else {
        missed();
      }
      return null;
    }
  }

  private damaged(part: BackupPart, count: number, whose: string): void {
    if (count === 0) return;
    const contents = `${counted(part, count)}${whose}`;
    const [are, them] = count === 1 ? ['is', 'it'] : ['are', 'them'];
    const sentence = `${contents} did not validate and ${are} not in this backup`;
    const noLoss = noLossBecause(part);
    if (noLoss) {
      this.gaps.note(`${sentence}. ${noLoss}`);
    } else {
      this.gaps.unreadPart(
        `${sentence}; restoring it in replace mode will remove ${them} for good`,
        { kind: 'rows', name: part.name, count, contents },
      );
    }
  }
}

function idsOf(skipped: readonly SkippedRow[]): string {
  const ids = skippedIds(skipped);
  return ids.length > 0 ? ` (${someOf(ids)})` : '';
}
