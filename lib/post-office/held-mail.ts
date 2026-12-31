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
 * writer of `held_mail` (a grep-test holds it).
 *
 * The guarantee: each held letter reaches the postbox once. Every release runs
 * in the parent process, serialised per disguise, and strikes what it
 * delivered from the queue on the parent's RW connection before the next
 * release for that disguise may read it. A release asked for in the forked
 * job child (an autonomous-room turn's mail check, an arrival there) does not
 * run in the child: it goes to the parent by host-RPC (`releaseHeldMail`).
 * Run in the child it could not hold that promise — its serialisation is
 * per-process and its delete is buffered until the job's writes are applied,
 * so the parent and the child could both read the same letters and both
 * deliver them (#451).
 *
 * Design of record: docs/developer/features/complete/disguises.md ("The post").
 *
 * @module post-office/held-mail
 */

import { randomUUID } from 'node:crypto';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';
import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { runSerialized } from '@/lib/mount-index/item-folder-ops';
import type { CharacterRow } from '@/lib/schemas/character.types';
import type { HeldMailRow } from '@/lib/schemas/held-mail.types';
import { deliverLetter } from './mailbox';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';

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

/** The wearer fields a release needs; all of it crosses the host-RPC wire. */
export type HeldMailWearer = Pick<CharacterRow, 'id' | 'name' | 'characterDocumentMountPointId'> &
  Partial<CharacterRow>;

/**
 * Release every letter held for a disguise into its wearer's postbox, oldest
 * first, keeping each letter's `sentAt`. Never throws; returns how many were
 * delivered. In the job child this asks the parent to do it (host-RPC), so
 * every release is serialised in one process against real rows.
 */
export async function releaseHeldMail(disguiseId: string, wearer: HeldMailWearer): Promise<number> {
  if (isJobChild()) {
    logger.debug('Job child: asking the parent to release held letters', { disguiseId, wearerId: wearer.id });
    try {
      const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client');
      // Only the fields the release reads: a whole character row need not cross.
      const slim = {
        id: wearer.id,
        name: wearer.name,
        characterDocumentMountPointId: wearer.characterDocumentMountPointId ?? null,
      };
      return await callHost<number>('releaseHeldMail', { disguiseId, wearer: slim });
    } catch (error) {
      logger.warn('The parent could not release held letters; they wait for the next chance', {
        disguiseId,
        error: getErrorMessage(error),
      });
      return 0;
    }
  }
  return releaseHeldMailOnHost({ disguiseId, wearer });
}

/**
 * The release itself, in the parent (the host-RPC entry point). Serialised per
 * disguise; the delivered letters are struck before the next release for the
 * disguise reads the queue. Never throws.
 */
export function releaseHeldMailOnHost(input: { disguiseId: string; wearer: HeldMailWearer }): Promise<number> {
  const { disguiseId, wearer } = input;
  return runSerialized(`held-mail:${disguiseId}`, async () => {
    const repos = getRepositories();
    // What reached the postbox is struck from the held list even when a later
    // letter fails: left there, the next release would deliver it a second time.
    const delivered: string[] = [];
    try {
      const held = await repos.heldMail.findByDisguise(disguiseId);
      logger.debug('Releasing held letters', { disguiseId, wearerId: wearer.id, held: held.length });
      if (held.length === 0) return 0;
      const { mountPointId: vaultId } = await ensureCharacterVault(wearer as CharacterRow);
      if (!(await storeTakesWrites(vaultId, 'post-office.releaseHeldMail'))) {
        logger.debug('Held letters wait: the vault of the wearer takes no write', { disguiseId, wearerId: wearer.id, held: held.length });
        return 0;
      }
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
        error: getErrorMessage(error),
      });
    }
    if (delivered.length > 0) {
      try {
        await repos.heldMail.deleteByIds(delivered);
      } catch (error) {
        logger.warn('Delivered letters could not be struck from the held list', {
          disguiseId,
          delivered: delivered.length,
          error: getErrorMessage(error),
        });
      }
    }
    return delivered.length;
  });
}
