/**
 * What a backup could not read, and what that means for a restore.
 *
 * A backup of a damaged instance is still made, short of what could not be
 * read. A replace-mode restore deletes the instance's data first, so what such
 * a backup lacks would be gone for good. The manifest therefore names each
 * missing part (`unread`), and the restore refuses to replace over it until
 * the operator accepts the loss ({@link assertReplaceKeepsNothingUnread}).
 *
 * The decision is made from `manifest.unread` alone, never from the wording of
 * `manifest.warnings`. A backup without the field restores as it always did.
 *
 * @module backup/unread-parts
 */

import { logger } from '@/lib/logger';
import type { BackupManifest, BackupUnreadPart } from './types';

const moduleLogger = logger.child({ module: 'backup:unread-parts' });

/**
 * What a backup being made could not carry: the sentences for people and the
 * parts for the restore. Something that could not be *read* goes in through
 * {@link unreadPart}, which takes both, so neither is recorded without the
 * other; {@link note} is for what is missing though nothing failed to be read
 * (a file deleted while the backup was being made), and for what a Replace does
 * not lose (search data, rows a restore leaves where they are). The
 * repositories are read through `BackupReader` (`backup-reader.ts`), which
 * records what is missing by itself.
 */
export class BackupGaps {
  readonly warnings: string[] = [];
  readonly unread: BackupUnreadPart[] = [];

  /** Something could not be read. A null warning means there was nothing of the kind. */
  unreadPart(warning: string | null, part: BackupUnreadPart): void {
    if (warning === null) return;
    this.note(warning);
    this.unread.push(part);
  }

  /**
   * A whole part could not be read. `noLoss` says why a Replace takes nothing
   * away for good all the same (`noLossBecause` in `backup-parts.ts`): the
   * backup then only tells of it, and a Replace does not ask.
   */
  notRead(part: BackupUnreadPart, noLoss: string | null = null): void {
    const sentence = `Not in this backup, because it could not be read: ${part.contents}.`;
    if (noLoss) this.note(`${sentence} ${noLoss}`);
    else this.unreadPart(`${sentence} Restoring the backup in replace mode would remove that for good`, part);
  }

  /** Worth saying, though nothing here failed to be read. */
  note(warning: string): void {
    moduleLogger.warn('The backup is not whole', { warning });
    this.warnings.push(warning);
  }

  /** The manifest fields: each only when there is something to say. */
  manifestFields(): Pick<BackupManifest, 'warnings' | 'unread'> {
    return {
      ...(this.warnings.length > 0 && { warnings: this.warnings }),
      ...(this.unread.length > 0 && { unread: this.unread }),
    };
  }
}

/** A restore in replace mode was refused: the backup lacks something it could not read. */
export class IncompleteBackupError extends Error {
  readonly code = 'BACKUP_INCOMPLETE';

  constructor(readonly unread: BackupUnreadPart[]) {
    super(
      `This backup does not hold everything: when it was made, Quilltap could not read ${unread
        .map((part) => part.contents)
        .join('; ')}. Replacing your data with it would remove those for good, so nothing has been deleted. ` +
        'Confirm that you accept the loss, or import the backup as new data instead.',
    );
    this.name = 'IncompleteBackupError';
  }
}

/**
 * The parts a manifest says were not read. The manifest is a file from outside:
 * a field that is not a list names nothing, and an entry that does not say what
 * is missing is dropped.
 */
export function unreadPartsOf(manifest: { unread?: unknown } | null | undefined): BackupUnreadPart[] {
  const listed = manifest?.unread;
  if (!Array.isArray(listed)) return [];
  return listed.flatMap((entry): BackupUnreadPart[] => {
    if (!entry || typeof entry !== 'object') return [];
    const { kind, name, count, contents } = entry as Record<string, unknown>;
    if (typeof contents !== 'string' || contents.trim() === '') return [];
    return [{
      kind: (typeof kind === 'string' ? kind : 'table') as BackupUnreadPart['kind'],
      ...(typeof name === 'string' && { name }),
      ...(typeof count === 'number' && Number.isFinite(count) && { count }),
      contents,
    }];
  });
}

/**
 * The parts that a replace-mode restore would take away for good. An installed
 * theme or plugin that could not be copied is not one: a restore leaves what
 * is installed where it is.
 */
export function partsLostByReplace(manifest: { unread?: unknown } | null | undefined): BackupUnreadPart[] {
  return unreadPartsOf(manifest).filter(({ kind }) => kind !== 'files-on-disk');
}

/**
 * The gate before a replace-mode restore deletes anything. Throws
 * {@link IncompleteBackupError} when the backup says part of the instance was
 * not read and the operator has not accepted losing it.
 */
export function assertReplaceKeepsNothingUnread(
  manifest: { unread?: unknown } | null | undefined,
  accepted: boolean,
): void {
  const unread = partsLostByReplace(manifest);
  const kinds = unread.map((part) => part.name ?? part.kind);
  if (unread.length === 0) {
    moduleLogger.debug('The backup names nothing that a replace would lose; replacing');
    return;
  }
  if (accepted) {
    moduleLogger.info('Replacing with a backup that is missing parts; the operator accepted the loss', { unread: kinds });
    return;
  }
  moduleLogger.warn('Refusing to replace with a backup that is missing parts', { unread: kinds });
  throw new IncompleteBackupError(unread);
}
