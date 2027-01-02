/**
 * What of a chat's stored identity stacks (`chats.compiledIdentityStacks`)
 * still holds once the chat changes.
 *
 * No turn reads them: each builds its own stack (`seatIdentityStack`). A version
 * before that change sends a stored stack as it stands, so after a downgrade
 * what is stored must still hold. Whatever a stack was built from takes it along
 * in the same write:
 * `ChatsRepository.update` asks {@link stacksAfter} of every patch to the seats
 * or the scene, and a ledger row of a seat the operator plays drops them all
 * (`appendDisguiseRow`). Compiling anew comes afterwards and may fail.
 *
 * A compile takes a while, and the chat may change under it. So each such
 * change counts ({@link promptsChanged}), inside the transaction that makes it,
 * and `ChatsRepository.storeIdentityStacks` compares the count
 * ({@link promptChangesOf}) in its own. An edit of a character changes no chat, so
 * storing counts too: a compile that began before another one stored may have
 * read the character as it was, and starts again.
 *
 * The count is the server process's, and so is every compile: a scheduled start
 * goes to the server to open its room, and a character's own document writes
 * do not fan out from the job child.
 *
 * It does not know the builder's version; a shape it does not know is dropped
 * whole.
 *
 * @module database/repositories/stored-prompts
 */

import { isJobChild } from '@/lib/process/runtime';
import { isParticipantPresent } from '@/lib/schemas/participant-seats';
import type { ChatMetadata, ChatParticipantBase } from '@/lib/schemas/types';
import { processSingleton } from '@/lib/utils/process-singleton';

type PromptInputs = Pick<ChatMetadata, 'participants' | 'scenarioText'>;
type StoredChat = PromptInputs & Pick<ChatMetadata, 'compiledIdentityStacks'>;

const changes = processSingleton('database.storedPrompts.changes', () => new Map<string, number>());

/**
 * How often what a chat's stacks are built from has changed since the server
 * started. Null, which compares nothing, in the job child: no compile runs there,
 * and one that did would not be told of the changes.
 */
export const promptChangesOf = (chatId: string): number | null => (isJobChild() ? null : changes.get(chatId) ?? 0);

/** What a chat's stacks are built from has changed, whether or not any was stored. */
export function promptsChanged(chatId: string): void {
  changes.set(chatId, (changes.get(chatId) ?? 0) + 1);
}

/** The seats `{{user}}` may be bound to, in the order that decides it. */
const playedSeats = (participants: readonly ChatParticipantBase[]): string =>
  JSON.stringify(participants
    .filter((p) => p.type === 'CHARACTER' && p.controlledBy === 'user' && p.characterId)
    .map((p) => [p.id, p.characterId, isParticipantPresent(p.status)]));

/** What of a seat goes into its own stack. */
const ownInputs = (p: ChatParticipantBase): string =>
  JSON.stringify([
    p.characterId, p.controlledBy, p.status === 'removed', p.selectedSystemPromptId ?? null,
    [...(p.selectedSubpromptIds ?? [])].sort(),
  ]);

/**
 * The stacks to store with `patch`: null for none, a map without the seats that
 * changed, or `undefined` when the patch touches nothing they were built from.
 *
 * @param before the stored row, which may not fit its schema
 */
export function stacksAfter(
  before: StoredChat,
  patch: Partial<PromptInputs>,
): ChatMetadata['compiledIdentityStacks'] | undefined {
  const stored = before.compiledIdentityStacks as { stacks?: unknown } | null | undefined;
  if (patch.scenarioText !== undefined && (patch.scenarioText ?? null) !== (before.scenarioText ?? null)) return null;
  const seats = patch.participants;
  if (seats === undefined) return undefined;
  if (!Array.isArray(before.participants) || playedSeats(before.participants) !== playedSeats(seats)) return null;

  const was = new Map(before.participants.map((p) => [p.id, ownInputs(p)]));
  const now = new Map(seats.map((p) => [p.id, ownInputs(p)]));
  const changed = [...was.keys()].filter((id) => now.get(id) !== was.get(id));
  if (changed.length === 0) return undefined;
  if (!stored?.stacks || typeof stored.stacks !== 'object') return null;
  const kept = Object.entries(stored.stacks).filter(([id]) => !changed.includes(id));
  return kept.length > 0 ? { ...stored, stacks: Object.fromEntries(kept) } : null;
}
