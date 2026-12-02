/**
 * Who signs a letter, and whom it reaches — the post's two resolvers.
 *
 * A disguise can send letters and receive them, and the letter a
 * correspondent holds is shaped exactly like any other (the disguise spec's
 * rule 2): a letter signed by a disguise is stamped `from: P` and
 * `fromCharacterId: <the disguise's id>` — the sender's *postal id* — and the
 * wearer's own name and id appear nowhere in it.
 *
 * `send_mail` and the Salon's Compose Mail both go through these.
 *
 * Design of record: docs/developer/features/disguises.md ("The post").
 *
 * @module post-office/address
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { foldItemName } from '@/lib/mount-index/item-rules';
import { resolveCharacterByNameOrId } from '@/lib/services/character-resolver';
import { buildDisguiseLedger, type DisguiseLedger } from '@/lib/disguises/ledger';
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader';
import { isParticipantPresent } from '@/lib/schemas/chat.types';
import type { CharacterRow } from '@/lib/schemas/character.types';
import { readLetter, resolveMailPath } from './mailbox';

const logger = createServiceLogger('PostOffice:Address');

/** The name and postal id a letter is signed with. */
export interface PostalIdentity {
  name: string;
  /** A character's id, or the id of the disguise the letter is sent under. */
  postalId: string;
  /** Set when the letter is signed by a disguise. */
  disguiseId: string | null;
}

/** Whom a letter reaches. */
export type MailRecipient =
  | { kind: 'character'; character: CharacterRow }
  | {
      kind: 'disguise';
      disguiseId: string;
      disguiseName: string;
      /** The present seat's character in the sending chat wearing it, or null: the letter is held. */
      wearer: CharacterRow | null;
    };

type SenderRow = Pick<CharacterRow, 'id' | 'name' | 'characterDocumentMountPointId'>;

/** The letter being answered, read from the sender's own postbox. */
async function originalLetter(sender: SenderRow, inReplyTo: string | null | undefined) {
  if (!inReplyTo || !sender.characterDocumentMountPointId) return null;
  const path = resolveMailPath(inReplyTo);
  if (!path) return null;
  try {
    return await readLetter(sender.characterDocumentMountPointId, path);
  } catch {
    return null;
  }
}

/** The seat a character holds in a chat (present first). */
function seatOf(chat: { participants: Array<{ id: string; characterId?: string | null; status: string; type: string }> }, characterId: string) {
  const seats = chat.participants.filter(p => p.type === 'CHARACTER' && p.characterId === characterId);
  return seats.find(p => p.status === 'active' || p.status === 'silent') ?? seats.find(p => p.status !== 'removed') ?? null;
}

/**
 * Who signs a letter:
 *   1. A reply to a letter that was addressed to a disguise is signed by that
 *      disguise, in whichever chat it is written.
 *   2. Otherwise, the disguise the sender's seat is wearing in the chat the
 *      letter is sent from.
 *   3. Otherwise, the character.
 */
export async function postalIdentityFor(
  chatId: string | null | undefined,
  sender: SenderRow,
  inReplyTo: string | null | undefined,
): Promise<PostalIdentity> {
  const original = await originalLetter(sender, inReplyTo);
  if (original?.frontmatter.forDisguiseId && original.frontmatter.forDisguiseName) {
    logger.debug('Reply signed by the disguise it was addressed to', { senderId: sender.id, disguiseId: original.frontmatter.forDisguiseId });
    return { name: original.frontmatter.forDisguiseName, postalId: original.frontmatter.forDisguiseId, disguiseId: original.frontmatter.forDisguiseId };
  }
  if (chatId) {
    const chat = await getRepositories().chats.findById(chatId);
    const seat = chat ? seatOf(chat, sender.id) : null;
    if (seat) {
      const wearing = (await loadDisguiseLedger(chatId)).currentWearing(seat.id);
      if (wearing) {
        logger.debug('Letter signed by the disguise the sender wears', { senderId: sender.id, chatId, disguiseId: wearing.disguiseId });
        return { name: wearing.snapshot.name, postalId: wearing.disguiseId, disguiseId: wearing.disguiseId };
      }
    }
  }
  return { name: sender.name, postalId: sender.id, disguiseId: null };
}

/** Whether an id is a disguise's: some ledger row names it. */
async function disguiseNamed(id: string): Promise<{ disguiseId: string; disguiseName: string } | null> {
  if (!id) return null;
  try {
    const rows = await getRepositories().disguiseTimeline.findByDisguiseId(id);
    const named = [...rows].reverse().find(r => r.disguiseName);
    return named ? { disguiseId: id, disguiseName: named.disguiseName! } : null;
  } catch {
    return null;
  }
}

/** The present seat in a chat wearing a disguise, and its character. */
async function wearerIn(chatId: string | null | undefined, disguiseId: string, ledger?: DisguiseLedger): Promise<CharacterRow | null> {
  if (!chatId) return null;
  const repos = getRepositories();
  const chat = await repos.chats.findById(chatId);
  if (!chat) return null;
  const book = ledger ?? (await loadDisguiseLedger(chatId));
  const worn = book.currentWearings().find(w => w.disguiseId === disguiseId);
  if (!worn) return null;
  const seat = chat.participants.find(p => p.id === worn.participantId);
  if (!seat || !isParticipantPresent(seat.status)) return null;
  return repos.characters.findByIdRaw(worn.characterId);
}

/**
 * Whom a letter reaches:
 *   1. A reply to a letter whose postal id is a disguise's: that disguise.
 *   2. A character by id.
 *   3. A live character by name. A real character always wins over a disguise
 *      of the same name.
 *   4. A disguise the sender has met — worn, at any time, in a chat where the
 *      sender has a seat — by name without aliases: the sending chat first,
 *      then the most recent.
 *   5. Otherwise null (the usual refusal).
 */
export async function resolveMailRecipient(
  token: string,
  ctx: { userId: string; chatId?: string | null; sender: SenderRow; inReplyTo?: string | null },
): Promise<MailRecipient | null> {
  const original = await originalLetter(ctx.sender, ctx.inReplyTo);
  if (original?.frontmatter.fromCharacterId) {
    const disguise = await disguiseNamed(original.frontmatter.fromCharacterId);
    if (disguise) {
      return { kind: 'disguise', ...disguise, wearer: await wearerIn(ctx.chatId, disguise.disguiseId) };
    }
  }

  const character = await resolveCharacterByNameOrId(ctx.userId, token);
  if (character) return { kind: 'character', character };

  const wanted = foldItemName(token.trim());
  if (!wanted) return null;
  const repos = getRepositories();
  const chats = await repos.chats.findByCharacterId(ctx.sender.id).catch(() => []);
  const chatIds = chats.map(c => c.id);
  if (chatIds.length === 0) return null;
  const rows = await repos.disguiseTimeline.findByChatIds(chatIds);
  const matches = rows.filter(r => r.kind === 'on' && r.disguiseId && r.disguiseName && foldItemName(r.disguiseName) === wanted);
  if (matches.length === 0) return null;
  const inChat = ctx.chatId ? matches.filter(r => r.chatId === ctx.chatId) : [];
  const chosen = (inChat.length > 0 ? inChat : matches).reduce((a, b) => (a.effectiveAt >= b.effectiveAt ? a : b));
  const chatLedger = ctx.chatId ? buildDisguiseLedger(rows.filter(r => r.chatId === ctx.chatId)) : undefined;
  logger.debug('Letter addressed to a disguise the sender has met', { senderId: ctx.sender.id, disguiseId: chosen.disguiseId });
  return {
    kind: 'disguise',
    disguiseId: chosen.disguiseId!,
    disguiseName: chosen.disguiseName!,
    wearer: await wearerIn(ctx.chatId, chosen.disguiseId!, chatLedger),
  };
}

/**
 * Before a character's mail check in a chat: release any letters held for a
 * disguise its seat is wearing there. Never throws.
 */
export async function releaseHeldMailForSeat(
  chatId: string,
  participantId: string,
  character: Pick<CharacterRow, 'id' | 'name' | 'userId' | 'characterDocumentMountPointId'> & Partial<CharacterRow>,
): Promise<number> {
  try {
    const wearing = (await loadDisguiseLedger(chatId)).currentWearing(participantId);
    if (!wearing) return 0;
    const { releaseHeldMail } = await import('./held-mail');
    return await releaseHeldMail(wearing.disguiseId, character);
  } catch (error) {
    logger.warn('Held-mail release at the mail check failed', {
      chatId,
      participantId,
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
}
