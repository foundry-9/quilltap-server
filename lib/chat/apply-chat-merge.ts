/**
 * Merge-conversation ("fold another thread in") backfill.
 *
 * When the Salon Organize sidebar's "Merge In…" button folds a second
 * conversation into the current one, the action handler calls this module to:
 *
 *   1. Add every character from the source chat that isn't archived or already
 *      a participant of the target chat, as an LLM-controlled participant
 *      (the target keeps its own user-controlled character as the operator's
 *      voice). Each one arrives through `seatArrival` — dressed (by default as
 *      they were in the merged chat), packed, compiled, welcomed by the Host,
 *      announced by Aurora and drawn — exactly as an opener does.
 *   2. Post a Host recap bubble at the tail of the target chat — it links back
 *      to the source chat and carries the source's rolling summary, so both the
 *      operator and the characters pick up the newcomers' thread.
 *   3. Post a reciprocal Host back-link bubble in the source chat.
 *
 * When the source is an autonomous room that is currently running or still
 * finishing a turn (`whatKeepsRoomBusy`), the merge is refused with HTTP 409.
 * The question is asked once, before the source is read. A run that starts
 * while the characters are being seated is not seen, and the back-link is then
 * posted into a running room (`lib/chat/room-busy.ts` says why; S7.P26).
 *
 * Unlike a continuation (which replays the source tail into a fresh chat), a
 * merge does NOT replay turns and does NOT touch the target's turn state — the
 * recap stands in for the history, and new participants slot into the turn
 * order naturally via `addParticipant`.
 *
 * A character who cannot be seated (a disguise that cannot be worn here, a read
 * or a write that fails) is left out and named in `notSeated`, so one
 * can't abort the whole merge; the recap and back-link are posted
 * last so we never cross-link a merge that failed to populate.
 */

import type { DisguiseSelection } from '@/lib/schemas/disguise.types';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { ChatMetadata } from '@/lib/schemas/types';
import type { OutfitSelection } from '@/lib/schemas/wardrobe.types';
import {
  postHostMergeFromAnnouncement,
  postHostMergeToAnnouncement,
} from '@/lib/services/host-notifications/writer';
import { prepareArrival, saveArrivingSeat, seatArrival } from '@/lib/chat/opening/arrival';
import { liveProfileOrDefault, loadJoiningCharacter } from '@/lib/chat/seats/joining';
import { stillThere } from '@/lib/database/repository-errors';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { ROOM_FINISHING_MESSAGE, whatKeepsRoomBusy } from '@/lib/chat/room-busy';
import { DomainError, NotFoundError } from '@/lib/domain-error';
import { publicErrorMessage } from '@/lib/public-error-text';

type Repos = RepositoryContainer;

export interface ApplyChatMergeParams {
  /** The receiving chat — newcomers and the recap land here. */
  targetChatId: string;
  /** The chat whose characters + summary are folded in. */
  sourceChatId: string;
  userId: string;
  /**
   * Optional allowlist of source character IDs to bring across. When provided,
   * only these characters merge in (still minus any already present and any
   * removed in the source); when omitted, every eligible source character
   * merges. Lets the operator gate the merge, not just de-duplicate.
   */
  includeCharacterIds?: string[];
  /** Per-character starting-outfit selections from the modal. */
  outfitSelections?: OutfitSelection[];
  /** Per-character disguises; absent → `defaultDisguiseMode` (as the source chat has them). */
  disguiseSelections?: DisguiseSelection[];
  repos: Repos;
}

export interface ApplyChatMergeResult {
  /** Character IDs actually added to the target chat. */
  mergedCharacterIds: string[];
  /** Source character IDs skipped because they were already in the target. */
  skippedAlreadyPresentCharacterIds: string[];
  /** Source character IDs left out because the character is archived. */
  skippedArchivedCharacterIds: string[];
  /** Who could not be seated, and why, in a sentence for the operator. */
  notSeated: Array<{ characterId: string; reason: string }>;
  /** Whether the recap bubble was posted in the target chat. */
  postedRecap: boolean;
  /** Whether the back-link bubble was posted in the source chat. */
  postedSourceBackLink: boolean;
}

/**
 * Add the source chat's missing characters into the target chat, then post the
 * recap and back-link bubbles. See module header for the full contract.
 *
 * @throws the first failure, when no character came across because of one
 */
export async function applyChatMerge(
  params: ApplyChatMergeParams,
): Promise<ApplyChatMergeResult> {
  const { targetChatId, sourceChatId, userId, includeCharacterIds, outfitSelections = [], disguiseSelections = [], repos } = params;

  const result: ApplyChatMergeResult = {
    mergedCharacterIds: [],
    skippedAlreadyPresentCharacterIds: [],
    skippedArchivedCharacterIds: [],
    notSeated: [],
    postedRecap: false,
    postedSourceBackLink: false,
  };

  if (targetChatId === sourceChatId) {
    logger.warn('[ChatMerge] Refusing to merge a chat into itself', { targetChatId });
    return result;
  }

  // Ask before reading the source chat: an autonomous room that is running or
  // finishing a turn cannot be merged mid-flight, and `whatKeepsRoomBusy`
  // serialises with a finishing turn's replay so the read that follows sees
  // committed state.
  const busy = await whatKeepsRoomBusy(sourceChatId);
  if (busy) {
    logger.info('[ChatMerge] Refusing merge: source autonomous room is busy', {
      targetChatId,
      sourceChatId,
      busy,
    });
    throw new DomainError(
      busy === 'running'
        ? 'Pause or stop the autonomous room before merging it in.'
        : ROOM_FINISHING_MESSAGE,
      { status: 409, code: busy === 'running' ? 'RUN_IN_PROGRESS' : 'TURN_IN_PROGRESS' },
    );
  }

  const sourceChat = await withStrictRepositoryFailures(() => repos.chats.findById(sourceChatId));
  if (!sourceChat) {
    logger.warn('[ChatMerge] Source chat not found, skipping merge', { targetChatId, sourceChatId });
    return result;
  }

  const targetChat = await withStrictRepositoryFailures(() => repos.chats.findById(targetChatId));
  if (!targetChat) {
    logger.error('[ChatMerge] Target chat not found, aborting merge', { targetChatId, sourceChatId });
    return result;
  }

  // Any character with a participant row in the target — regardless of status —
  // counts as "already here." Excluding removed rows too keeps us from creating
  // a duplicate participant row for a character who was previously dismissed.
  const targetCharacterIds = new Set(
    targetChat.participants
      .filter((p) => p.type === 'CHARACTER' && p.characterId)
      .map((p) => p.characterId as string),
  );

  // Optional operator allowlist: when provided, only these source characters
  // come across. Empty/undefined → no gate (every eligible character merges).
  const allowSet =
    includeCharacterIds && includeCharacterIds.length > 0 ? new Set(includeCharacterIds) : null;

  // Incoming = source CHARACTER participants that are present (not removed),
  // not already in the target, allowed by the operator's gate (if any),
  // de-duplicated by characterId, source order preserved. User-controlled
  // source characters are brought in as LLM-driven.
  const seen = new Set<string>();
  const incoming = sourceChat.participants.filter((p) => {
    if (p.type !== 'CHARACTER' || !p.characterId) return false;
    if (p.status === 'removed') return false;
    const cid = p.characterId;
    if (targetCharacterIds.has(cid)) {
      if (!result.skippedAlreadyPresentCharacterIds.includes(cid)) {
        result.skippedAlreadyPresentCharacterIds.push(cid);
      }
      return false;
    }
    if (allowSet && !allowSet.has(cid)) return false; // operator excluded this one
    if (seen.has(cid)) return false;
    seen.add(cid);
    return true;
  });

  // Character tags to fold into the chat's tag set, mirroring the add-character
  // flow (handleAddParticipant) so merged characters surface under the chat's
  // tags too. Applied once after all joins.
  const tagsToMerge = new Set<string>();

  let displayOrder = targetChat.participants.filter((p) => p.status !== 'removed').length;
  /** The first failure that kept somebody out. */
  let failure: unknown;

  for (const sourceParticipant of incoming) {
    const characterId = sourceParticipant.characterId as string;
    try {
      const joining = await loadJoiningCharacter(characterId, repos);
      if ('error' in joining) {
        if (joining.code === 'CHARACTER_ARCHIVED') result.skippedArchivedCharacterIds.push(characterId);
        else failure ??= new DomainError(joining.error, { status: joining.status, code: 'NOT_FOUND' });
        result.notSeated.push({ characterId, reason: joining.error });
        logger.warn('[ChatMerge] Source character cannot take a seat, skipping', { sourceChatId, characterId, reason: joining.error });
        continue;
      }
      const { character } = joining;

      // Anew for each seat: the ones before it may have come in disguise. What
      // the source chat's cast knew does not travel (D47).
      const prepared = await prepareArrival(repos, targetChatId, {
        character,
        disguiseSelection: disguiseSelections.find((s) => s.characterId === characterId),
      }, { source: 'merge', sourceChatId });

      // The profile they used in the source chat, while it is still there.
      const connectionProfileId = await liveProfileOrDefault(sourceParticipant.connectionProfileId, repos);

      const seat = {
        type: 'CHARACTER' as const,
        characterId,
        controlledBy: 'llm' as const,
        connectionProfileId,
        imageProfileId: null,
        displayOrder,
        isActive: true,
        status: 'active' as const,
        hasHistoryAccess: false,
        joinScenario: null,
      };
      const updatedChat = await saveArrivingSeat(targetChatId, prepared, (saved) =>
        repos.chats.addParticipant(targetChatId, seat, saved));
      if (!updatedChat) {
        logger.error('[ChatMerge] Failed to add merged participant', { targetChatId, characterId });
        throw new NotFoundError('Chat');
      }
      displayOrder += 1;

      const newParticipant = updatedChat.participants.find(
        (p) => p.type === 'CHARACTER' && p.characterId === characterId && p.status !== 'removed',
      );
      if (!newParticipant) {
        logger.error('[ChatMerge] Added participant not found after insert', { targetChatId, characterId });
        throw new NotFoundError('Participant');
      }

      result.mergedCharacterIds.push(characterId);
      for (const tagId of character.tags ?? []) tagsToMerge.add(tagId);

      // The one arrival: dressed (by default as they were in the merged chat),
      // packed, compiled, welcomed, announced and drawn. A merge changes
      // nobody's clothes, so the wear ledger credits nothing.
      const selection = outfitSelections.find((s) => s.characterId === characterId);
      await seatArrival(repos, targetChatId, {
        characterId,
        outfitSelection: selection,
        redress: true,
      }, { source: 'merge', userId, sourceChatId, chat: updatedChat, prepared });

      logger.info('[ChatMerge] Merged character into chat', {
        targetChatId,
        sourceChatId,
        characterId,
        participantId: newParticipant.id,
        outfitMode: selection?.mode ?? 'default rule',
      });
    } catch (error) {
      // Seated already when it is only what follows an arrival that failed.
      if (!result.mergedCharacterIds.includes(characterId)) {
        failure ??= error;
        result.notSeated.push({ characterId, reason: publicErrorMessage(error) });
      }
      logger.error('[ChatMerge] Failed to merge character', {
        targetChatId,
        sourceChatId,
        characterId,
        error: getErrorMessage(error),
      });
    }
  }

  // Nobody came across because something failed or was refused: that is to be
  // told, and is not a merge with nothing to do.
  if (failure && result.mergedCharacterIds.length === 0) throw failure;

  // Fold merged characters' tags into the chat's tag set (one update).
  if (tagsToMerge.size > 0) {
    try {
      const refreshed = await repos.chats.findById(targetChatId);
      const existing = new Set(refreshed?.tags ?? []);
      const merged = [...existing];
      for (const tagId of tagsToMerge) {
        if (!existing.has(tagId)) merged.push(tagId);
      }
      if (merged.length !== existing.size) {
        stillThere(await repos.chats.update(targetChatId, { tags: merged }), 'The chat');
      }
    } catch (error) {
      logger.warn('[ChatMerge] Failed to merge character tags into chat', {
        targetChatId,
        error: getErrorMessage(error),
      });
    }
  }

  // Recap + back-link only when at least one character actually came across —
  // a no-op merge (everyone already present, or every join failed) leaves no
  // orphan bubbles in either chat.
  if (result.mergedCharacterIds.length > 0) {
    // Recap bubble in the target — posted after the joins so it lands at the
    // tail (the latest point in the conversation).
    try {
      const recap = await postHostMergeFromAnnouncement({
        chatId: targetChatId,
        sourceChatId,
        sourceTitle: sourceChat.title ?? null,
        summaryText: sourceChat.contextSummary ?? null,
      });
      result.postedRecap = recap !== null;
    } catch (error) {
      logger.error('[ChatMerge] Failed to post merge recap bubble', {
        targetChatId,
        sourceChatId,
        error: getErrorMessage(error),
      });
    }

    // Back-link bubble in the source chat — last, so we never link from a chat
    // we failed to populate.
    try {
      const backLink = await postHostMergeToAnnouncement({
        chatId: sourceChatId,
        targetChatId,
        targetTitle: targetChat.title ?? null,
      });
      result.postedSourceBackLink = backLink !== null;
    } catch (error) {
      logger.error('[ChatMerge] Failed to post source back-link bubble', {
        targetChatId,
        sourceChatId,
        error: getErrorMessage(error),
      });
    }
  }

  logger.info('[ChatMerge] Merge complete', {
    targetChatId,
    sourceChatId,
    mergedCount: result.mergedCharacterIds.length,
    skippedAlreadyPresentCount: result.skippedAlreadyPresentCharacterIds.length,
    skippedArchivedCount: result.skippedArchivedCharacterIds.length,
    notSeatedCount: result.notSeated.length,
    postedRecap: result.postedRecap,
    postedSourceBackLink: result.postedSourceBackLink,
  });

  return result;
}
