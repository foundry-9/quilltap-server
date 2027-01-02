/**
 * Character edits → the compiled identity stacks of the chats that seat them.
 *
 * No turn reads the stored stacks (see the compiler's header); an edit reaches
 * running conversations without this. The compiler does not invalidate a chat's
 * stored stack when the character behind a seat is edited, and the changes that
 * refresh it fan out from here. Subprompt edits
 * (`lib/subprompts/chat-fanout.ts`), the Humanoid flag on the physical
 * description (the character PUT handler) and a character's own doc-tool
 * write of one of her core files or system prompts (`managedFieldNoteFor`,
 * `lib/tools/handlers/doc-edit/shared.ts`) call it.
 *
 * Every LLM-controlled, non-removed seat of the character is a candidate;
 * `seatFilter` narrows that, and `prepareSeat` may write to the seat
 * before it is recompiled. Everything fails soft: a
 * seat that cannot be recompiled logs, the compiler drops its old stack, and
 * its turns build their own. Parent process only.
 *
 * @module system-prompt-compiler/character-fanout
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { compileAllIdentityStacks, compileIdentityStackForParticipant } from '@/lib/services/system-prompt-compiler/compiler';
import { publishRealtime } from '@/lib/realtime/bus';
import type { ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/types';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('SystemPromptCompiler:CharacterFanout');

export interface CharacterSeatFanoutResult {
  /** Chats that had at least one matching seat. */
  chatsTouched: number;
  /** Seats recompiled. */
  seatsRecompiled: number;
}

export interface CharacterSeatFanoutOptions {
  /** Why the fan-out runs, for the logs. */
  reason: string;
  /** Narrows the candidate seats. */
  seatFilter?: (seat: ChatParticipantBase) => boolean;
  /** Runs before a seat's recompile, which reads the chat after it. */
  prepareSeat?: (chat: ChatMetadataBase, seat: ChatParticipantBase) => Promise<unknown>;
}

/** Recompile the identity stack of every matching seat of `characterId`. */
export async function recompileCharacterSeats(
  characterId: string,
  options: CharacterSeatFanoutOptions,
): Promise<CharacterSeatFanoutResult> {
  const repos = getRepositories();
  let chatsTouched = 0;
  let seatsRecompiled = 0;

  let chats;
  try {
    chats = await repos.chats.findByCharacterId(characterId);
  } catch (error) {
    logger.warn('Could not list chats for identity-stack fan-out', {
      characterId,
      reason: options.reason,
      error: getErrorMessage(error),
    });
    return { chatsTouched, seatsRecompiled };
  }

  for (const chat of chats) {
    const seats = chat.participants.filter(
      (p) =>
        p.characterId === characterId &&
        p.controlledBy !== 'user' &&
        p.status !== 'removed' &&
        (options.seatFilter ? options.seatFilter(p) : true),
    );
    if (seats.length === 0) continue;
    chatsTouched += 1;

    for (const seat of seats) {
      if (options.prepareSeat) {
        try {
          await options.prepareSeat(chat, seat);
        } catch (error) {
          // The seat is compiled as it stands: its stored stack is of before the change.
          logger.warn('Failed to prepare a seat in an identity-stack fan-out', {
            chatId: chat.id,
            participantId: seat.id,
            characterId,
            reason: options.reason,
            error: getErrorMessage(error),
          });
        }
      }
      try {
        await compileIdentityStackForParticipant(chat, seat.id);
        seatsRecompiled += 1;
      } catch (error) {
        // The compiler has dropped the seat's old stack; its turns build their own.
        logger.warn('Failed to recompile a seat in an identity-stack fan-out', {
          chatId: chat.id,
          participantId: seat.id,
          characterId,
          reason: options.reason,
          error: getErrorMessage(error),
        });
      }
    }
    publishRealtime('chats', chat.id);
  }

  logger.debug('Identity-stack fan-out complete', {
    characterId,
    reason: options.reason,
    chatsTouched,
    seatsRecompiled,
  });
  return { chatsTouched, seatsRecompiled };
}

/**
 * Compile every stored prompt again in each chat where the operator plays this
 * character: for what changes its seats in all of them (an archive, a wake).
 * Fails soft, chat by chat: a turn without a stored prompt builds its own.
 */
export async function recompilePlayedChats(characterId: string, reason: string): Promise<void> {
  let compiled = 0;
  try {
    const chats = (await getRepositories().chats.findByCharacterId(characterId)).filter((chat) =>
      chat.participants.some((p) => p.characterId === characterId && p.controlledBy === 'user' && p.status !== 'removed'));
    for (const chat of chats) {
      try {
        await compileAllIdentityStacks(chat);
        compiled += 1;
      } catch (error) {
        logger.warn('Failed to recompile the prompts of a chat', { chatId: chat.id, characterId, reason, error: getErrorMessage(error) });
      }
    }
    logger.debug('Prompts compiled again in the chats where the operator plays a character', { characterId, reason, chats: chats.length, compiled });
  } catch (error) {
    logger.warn('Could not list the chats where the operator plays a character', { characterId, reason, error: getErrorMessage(error) });
  }
}
