/**
 * Character edits → the compiled identity stacks of the chats that seat them.
 *
 * The compiler does not invalidate a chat's cached stack when the character
 * behind a seat is edited (see the compiler's header); a change that must
 * reach running conversations fans out from here instead. Subprompt edits
 * (`lib/subprompts/chat-fanout.ts`), the Humanoid flag on the physical
 * description (the character PUT handler) and a character's own doc-tool
 * write of one of her core files or system prompts (`managedFieldNoteFor`,
 * `lib/tools/handlers/doc-edit/shared.ts`) call it.
 *
 * Every LLM-controlled, non-removed seat of the character is a candidate;
 * `seatFilter` narrows that, and `prepareSeat` may write to the seat (and
 * return the updated chat) before it is recompiled. Everything fails soft: a
 * seat that cannot be recompiled logs, the compiler drops its old stack, and
 * its turns build their own. Parent process only.
 *
 * @module system-prompt-compiler/character-fanout
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { compileIdentityStackForParticipant } from '@/lib/services/system-prompt-compiler/compiler';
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
  /** Runs before a seat's recompile; returns the updated chat when it wrote one. */
  prepareSeat?: (chat: ChatMetadataBase, seat: ChatParticipantBase) => Promise<ChatMetadataBase | null>;
}

/**
 * The chat as it is now, for the next seat's recompile, which merges into the
 * stacks it is handed: from the row as it was before the fan-out, it would put
 * another seat's old stack back. Null when the chat is gone. When it cannot be
 * read, no stack of it is taken over, and the other seats' turns build their own.
 */
async function chatNow(chat: ChatMetadataBase): Promise<ChatMetadataBase | null> {
  try {
    return await withStrictRepositoryFailures(() => getRepositories().chats.findById(chat.id));
  } catch (error) {
    logger.warn('Could not read a chat again in an identity-stack fan-out; no stored stack of it is kept', {
      chatId: chat.id,
      error: getErrorMessage(error),
    });
    return { ...chat, compiledIdentityStacks: {} };
  }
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
      let current: ChatMetadataBase | null = null;
      if (options.prepareSeat) {
        try {
          current = await options.prepareSeat(chat, seat);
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
      current ??= await chatNow(chat);
      if (!current) break;
      try {
        await compileIdentityStackForParticipant(current, seat.id);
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
