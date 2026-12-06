/**
 * The Post Office — shared letter-delivery service
 *
 * The single composition + delivery path used by BOTH the `send_mail` tool
 * handler (a character posting mail) and the Salon "Compose Mail" chat action
 * (the operator posting a letter as one of their player-characters). Keeping it
 * here means the tool and the UI stay in lockstep: identical vault provisioning,
 * identical `in_reply_to` quoting rules, identical filename/frontmatter stamping.
 *
 * Everything here is content read/write + folder ensure (no link/folder GC), so
 * it is safe to run from the forked background-jobs child via the buffered-write
 * path — same guarantee the mailbox storage layer carries.
 *
 * @module post-office/deliver
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';
import type { CharacterRow } from '@/lib/schemas/character.types';
import {
  resolveMailPath,
  deliverLetter,
  readLetter,
  buildReplyPreface,
  type ParsedLetter,
} from './mailbox';
import { holdLetterForDisguise } from './held-mail';
import type { MailRecipient, PostalIdentity } from './address';

const logger = createServiceLogger('PostOffice:Deliver');

export interface ComposeAndDeliverParams {
  /** The character writing the letter (sender). Only the row is needed. */
  sender: CharacterRow;
  /**
   * The name and postal id the letter is signed with (`postalIdentityFor`):
   * the sender's own, or a disguise's. Defaults to the sender's own.
   */
  signer?: PostalIdentity;
  /** The recipient: a character (only the row is needed), or a disguise (`resolveMailRecipient`). */
  recipient: CharacterRow | MailRecipient;
  /** Body markdown the sender wrote — never includes frontmatter. */
  message: string;
  /**
   * Optional `Mail/…` path of a letter in the SENDER's own mailbox being
   * replied to. When given, the delivered body is prefaced with a quoted copy.
   */
  inReplyTo?: string | null;
}

export type ComposeAndDeliverResult =
  /** Delivered to `path` in the recipient's (or the disguise's wearer's) postbox. */
  | { ok: true; path: string; held: false }
  /** Addressed to a disguise nobody in the room is wearing: held until someone puts it on. */
  | { ok: true; path: null; held: true }
  | { ok: false; reason: 'reply-not-found' };

/**
 * Compose and deliver a letter into the recipient's `Mail/` folder, applying the
 * reply-quoting rules when `inReplyTo` is given. Returns the delivered
 * vault-relative path on success, or a structured failure the caller surfaces in
 * its own voice.
 *
 * No "Sent" copy is written into the sender's vault — by design a character
 * replies to letters it RECEIVED (which sit in its own mailbox), not to letters
 * it sent.
 */
export async function composeAndDeliverLetter(
  params: ComposeAndDeliverParams,
): Promise<ComposeAndDeliverResult> {
  const { sender, message } = params;
  const recipient: MailRecipient = 'kind' in params.recipient
    ? params.recipient
    : { kind: 'character', character: params.recipient };
  const signer: PostalIdentity = params.signer ?? { name: sender.name, postalId: sender.id, disguiseId: null };
  // Store the canonical `Mail/…` path whichever form the caller named it by.
  const inReplyTo = params.inReplyTo ? (resolveMailPath(params.inReplyTo) ?? params.inReplyTo) : null;

  // Ensure the sender's vault (idempotent). Use the returned id — the raw row
  // may carry a stale/null FK before provisioning.
  const { mountPointId: senderVaultId } = await ensureCharacterVault(sender);

  let body = message;
  if (inReplyTo) {
    const original = await resolveReplyInSenderMailbox(senderVaultId, inReplyTo);
    if (!original) {
      logger.debug('Reply target not in sender mailbox', { senderVaultId, inReplyTo });
      return { ok: false, reason: 'reply-not-found' };
    }
    const preface = buildReplyPreface(original.body, original.frontmatter.sentAt);
    body = `${preface}\n\n${message}`;
  }

  const sentAt = new Date().toISOString();

  if (recipient.kind === 'disguise' && !recipient.wearer) {
    await holdLetterForDisguise({
      disguiseId: recipient.disguiseId,
      disguiseName: recipient.disguiseName,
      fromName: signer.name,
      fromPostalId: signer.postalId,
      sentAt,
      body,
      inReplyTo,
    });
    logger.debug('Letter for a disguise held', { disguiseId: recipient.disguiseId, signedByDisguise: !!signer.disguiseId });
    return { ok: true, path: null, held: true };
  }

  const target = recipient.kind === 'disguise' ? recipient.wearer! : recipient.character;
  const { mountPointId: recipientVaultId } = await ensureCharacterVault(target);
  const { path } = await deliverLetter({
    recipientVaultId,
    fromName: signer.name,
    fromCharacterId: signer.postalId,
    sentAt,
    body,
    inReplyTo,
    ...(recipient.kind === 'disguise'
      ? { forDisguise: { disguiseId: recipient.disguiseId, disguiseName: recipient.disguiseName, recipientCharacterId: target.id } }
      : {}),
  });
  logger.debug('Letter delivered', { toDisguise: recipient.kind === 'disguise', signedByDisguise: !!signer.disguiseId });

  return { ok: true, path, held: false };
}

/**
 * Resolve an `in_reply_to` reference — a letter's file name (or its `Mail/…`
 * path) — to a letter that exists in the SENDER's own mailbox. Returns the
 * parsed original, or null when the reference escapes `Mail/` or no such
 * letter exists.
 */
export async function resolveReplyInSenderMailbox(
  senderVaultId: string,
  inReplyTo: string,
): Promise<ParsedLetter | null> {
  const path = resolveMailPath(inReplyTo);
  if (!path) return null;
  return readLetter(senderVaultId, path);
}
