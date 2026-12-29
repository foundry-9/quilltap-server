/**
 * Held-mail import: bring across the letters a bundle carried for its
 * disguises (`held_mail`), waiting for someone to put the disguise on.
 *
 * Runs after characters and document stores, so the character id map is
 * final and the disguises' files have landed. Each letter gets a fresh `id`;
 * `disguiseId` travels verbatim (a disguise's id lives in its file);
 * `fromPostalId` is a character's id or a disguise's — remapped when it names
 * a character this import brought in, kept otherwise. `inReplyTo` is a mail
 * path, not an id, and is copied as it is.
 *
 * A letter already held here for the same disguise, from the same sender, at
 * the same moment with the same body is not held twice, so importing one
 * bundle again leaves the queue as it was.
 *
 * The judgement is {@link remapHeldMailRows} (pure, unit-tested).
 *
 * @module import/quilltap-import/import-held-mail
 */

import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { HeldMailRowSchema, type HeldMailRow } from '@/lib/schemas/held-mail.types';
import type { IdMappingState } from './types';

const moduleLogger = logger.child({ module: 'import:held-mail' });

export interface HeldMailRemapContext {
  characterIds: ReadonlyMap<string, string>;
  mintId: () => string;
}

export interface HeldMailRemapResult {
  rows: HeldMailRow[];
  droppedInvalid: number;
}

/** Remap a bundle's held letters onto this instance's ids. Pure. */
export function remapHeldMailRows(incoming: readonly unknown[], ctx: HeldMailRemapContext): HeldMailRemapResult {
  const rows: HeldMailRow[] = [];
  let droppedInvalid = 0;
  for (const raw of incoming) {
    const parsed = HeldMailRowSchema.safeParse(raw);
    if (!parsed.success) {
      droppedInvalid += 1;
      continue;
    }
    const row = parsed.data;
    rows.push({
      ...row,
      id: ctx.mintId(),
      fromPostalId: ctx.characterIds.get(row.fromPostalId) ?? row.fromPostalId,
    });
  }
  return { rows, droppedInvalid };
}

/** What makes two held letters the same letter. */
function letterKey(row: HeldMailRow): string {
  return [row.disguiseId, row.fromPostalId, row.sentAt, row.body].join('\u0000');
}

/** Import the bundle's held letters. Returns the number written. */
export async function importHeldMail(
  incoming: readonly unknown[],
  idMaps: IdMappingState,
  warnings: string[],
): Promise<number> {
  if (incoming.length === 0) return 0;
  const repos = getRepositories();

  const { rows, droppedInvalid } = remapHeldMailRows(incoming, {
    characterIds: idMaps.characters,
    mintId: () => randomUUID(),
  });
  if (droppedInvalid > 0) {
    warnings.push(`Dropped ${droppedInvalid} malformed held letter(s).`);
  }

  const held = new Set((await repos.heldMail.readEvery()).rows.map(letterKey));
  const toWrite: HeldMailRow[] = [];
  let alreadyHeld = 0;
  for (const row of rows) {
    const key = letterKey(row);
    if (held.has(key)) {
      alreadyHeld += 1;
      continue;
    }
    held.add(key);
    toWrite.push(row);
  }

  const written = toWrite.length > 0 ? await repos.heldMail.upsertRows(toWrite) : 0;
  moduleLogger.info('Imported held mail', {
    incoming: incoming.length,
    written,
    droppedInvalid,
    alreadyHeld,
  });
  return written;
}
