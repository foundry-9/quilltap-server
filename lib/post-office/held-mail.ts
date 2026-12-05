/**
 * Held mail — letters addressed to a disguise nobody is wearing.
 *
 * A letter to a disguise that a present seat of the sending chat is wearing
 * goes straight into that wearer's `Mail/`. Otherwise it is **held**: a row in
 * `held_mail`, waiting. Held letters are released into the wearer's postbox,
 * oldest first, keeping their original `sentAt`, then removed from the queue:
 *
 *   - when anyone puts the disguise on, changes into it, or arrives in it
 *     (`lib/disguises/wear.ts`, the arrival step);
 *   - at the mail check of any character who is wearing it — the per-turn
 *     check and `surfaceOperatorMailForChat` — which catches a letter posted
 *     while the disguise was already on in another chat.
 *
 * This module, with the rest of `lib/post-office/`, is the only reader and
 * writer of `held_mail` (a grep-test holds it). A release is serialised per
 * disguise in the parent; in the job child the deliveries and the deletes are
 * buffered together and a letter is never read back.
 *
 * Design of record: docs/developer/features/disguises.md ("The post").
 *
 * @module post-office/held-mail
 */

import { randomUUID } from 'node:crypto';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';
import { runSerialized } from '@/lib/mount-index/item-folder-ops';
import type { CharacterRow } from '@/lib/schemas/character.types';
import type { HeldMailRow } from '@/lib/schemas/held-mail.types';
import { deliverLetter } from './mailbox';

const logger = createServiceLogger('PostOffice:HeldMail');

/** Hold one letter for a disguise nobody is wearing. */
export async function holdLetterForDisguise(input: {
  disguiseId: string;
  disguiseName: string;
  fromName: string;
  fromPostalId: string;
  sentAt: string;
  body: string;
  inReplyTo: string | null;
}): Promise<HeldMailRow> {
  const row: HeldMailRow = { id: randomUUID(), createdAt: new Date().toISOString(), ...input };
  await getRepositories().heldMail.addHeld(row);
  logger.info('Held a letter for a disguise nobody is wearing', {
    disguiseId: input.disguiseId,
    fromPostalId: input.fromPostalId,
  });
  return row;
}

/** The letters waiting for a disguise, oldest first. */
export function findHeldMail(disguiseId: string): Promise<HeldMailRow[]> {
  return getRepositories().heldMail.findByDisguise(disguiseId);
}

/** Discard held letters (the disguise editor's "discard"); only those held for `disguiseId`. */
export async function discardHeldMail(disguiseId: string, ids: readonly string[] | 'all'): Promise<number> {
  const repos = getRepositories();
  const held = await repos.heldMail.findByDisguise(disguiseId);
  const doomed = ids === 'all' ? held : held.filter((h) => ids.includes(h.id));
  await repos.heldMail.deleteByIds(doomed.map((h) => h.id));
  logger.info('Discarded held letters', { disguiseId, count: doomed.length });
  return doomed.length;
}

/** A disguise was deleted: its waiting letters go with it. */
export async function deleteHeldMailForDisguises(disguiseIds: readonly string[]): Promise<void> {
  const repos = getRepositories();
  for (const disguiseId of disguiseIds) await repos.heldMail.deleteByDisguise(disguiseId);
  logger.debug('Deleted the letters held for deleted disguises', { count: disguiseIds.length });
}

/**
 * Release every letter held for a disguise into its wearer's postbox, oldest
 * first, keeping each letter's `sentAt`. Never throws; returns how many were
 * delivered. Serialised per disguise.
 */
export function releaseHeldMail(
  disguiseId: string,
  wearer: Pick<CharacterRow, 'id' | 'name' | 'userId' | 'characterDocumentMountPointId'> & Partial<CharacterRow>,
): Promise<number> {
  return runSerialized(`held-mail:${disguiseId}`, async () => {
    const repos = getRepositories();
    // What reached the postbox is struck from the held list even when a later
    // letter fails: left there, the next release would deliver it a second time.
    const delivered: string[] = [];
    try {
      const held = await repos.heldMail.findByDisguise(disguiseId);
      if (held.length === 0) return 0;
      const { mountPointId: vaultId } = await ensureCharacterVault(wearer as CharacterRow);
      for (const letter of held) {
        await deliverLetter({
          recipientVaultId: vaultId,
          fromName: letter.fromName,
          fromCharacterId: letter.fromPostalId,
          sentAt: letter.sentAt,
          body: letter.body,
          inReplyTo: letter.inReplyTo,
          forDisguise: { disguiseId, disguiseName: letter.disguiseName, recipientCharacterId: wearer.id },
        });
        delivered.push(letter.id);
      }
      logger.info('Released held letters to the wearer of a disguise', { disguiseId, delivered: delivered.length });
    } catch (error) {
      logger.warn('Could not release every held letter; the rest wait for the next chance', {
        disguiseId,
        delivered: delivered.length,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (delivered.length > 0) {
      try {
        await repos.heldMail.deleteByIds(delivered);
      } catch (error) {
        logger.warn('Delivered letters could not be struck from the held list', {
          disguiseId,
          delivered: delivered.length,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return delivered.length;
  });
}
