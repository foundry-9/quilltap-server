/**
 * System Prompt Compiler (Phase H)
 *
 * Builds and caches the per-participant character-identity stack on
 * `chats.compiledIdentityStacks`. The cached artifact is the bulk of the
 * per-turn system prompt — preamble, base prompt, manifesto, personality,
 * aliases, pronouns, physical descriptions, example dialogues — with the chat-level
 * `{{user}}`, `{{scenario}}`, and `{{persona}}` template variables resolved.
 *
 * The per-turn `buildSystemPrompt` consumes the cached stack and wraps it
 * with the chat-level roleplay template, tool instructions, and tool
 * reinforcement. The cache lets the LLM provider see a stable
 * cache-friendly prefix across turns, and lets us skip the rebuild work.
 *
 * Invalidation is the write's own: a change of the seats, of who plays one, of
 * a seat's chosen prompts or of the scene drops the stacks built from it in the
 * same UPDATE (`ChatsRepository.update`, `stacksAfter`), and so does a change of
 * face of a seat the operator plays (`appendDisguiseRow`). What follows only
 * fills the cache again:
 *   - Chat opening (compile every LLM-controlled CHARACTER participant).
 *   - Participant added or reactivated (compile that participant alone; every
 *     one when the operator plays the seat, because `{{user}}` is in each).
 *   - The operator's seat left, stepped away or changed its face (every one).
 *   - Participant `selectedSystemPromptId` changed (recompile that one).
 *   - Chat `scenarioText` changed (recompile every LLM character).
 *
 * Edits to the underlying character record (name, manifesto, personality,
 * aliases, pronouns, physical descriptions, example dialogues, systemPrompts) are NOT
 * auto-invalidated — that fan-out across chats is its own design pass.
 * Read-through fallback in `buildSystemPrompt` ensures correctness when there
 * is no stack for the seat, or one of another builder version: the stack is
 * rebuilt from current data and used for that turn (without persisting).
 *
 * Edits to the BUILDER (the wording `buildIdentityStack` emits) ARE
 * invalidated, via `IDENTITY_STACK_BUILDER_VERSION`: every write is stamped
 * with the version, reads require strict equality, and a mismatch reads as
 * "nothing cached" so the read-through path rebuilds with current wording.
 *
 * A stored stack is used as it stands, however old. So one that could not be
 * compiled anew (a read failed) is dropped, never left: the next turn then
 * builds its own. Both compile functions do so themselves and then throw, so a
 * caller that goes on has nothing to clean up. A cache write that fails throws
 * too: what is stored then is what the change left.
 */

import { loadUserBinding } from '@/lib/characters/outward';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { promptChangesOf } from '@/lib/database/repositories/stored-prompts';
import { resolveSelectedSubprompts } from '@/lib/subprompts/subprompts';
import {
  buildIdentityStack,
  IDENTITY_STACK_BUILDER_VERSION,
} from '@/lib/chat/context/system-prompt-builder';
import type { ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/types';

/**
 * Persisted form of `chats.compiledIdentityStacks`.
 *
 * The legacy shape (rows written before the version stamp) is a bare
 * `Record<participantId, stack>` with no `version` key — participant ids are
 * UUIDs, so `version` can never collide with a real entry. Legacy rows are
 * detected by the absent/non-numeric `version` and read as stale; the
 * read-through fallback in `buildSystemPrompt` then rebuilds with current
 * wording. The Zod schema for the column stays a permissive `JsonSchema`
 * precisely so the legacy shape remains readable.
 */
interface CompiledIdentityStacks {
  /** `IDENTITY_STACK_BUILDER_VERSION` at write time. */
  version: number;
  /** participantId → compiled stack. */
  stacks: Record<string, string>;
}

/**
 * Parse the stored `compiledIdentityStacks` value, returning the stack map
 * only when its version stamp STRICTLY equals the current builder version.
 * Absent, legacy (bare map), older, or newer all return null — newer matters
 * on a downgrade, where a rolled-back build must not consume stacks a later
 * build wrote.
 */
function readCurrentStacks(chat: ChatMetadataBase): Record<string, string> | null {
  const raw = chat.compiledIdentityStacks as Partial<CompiledIdentityStacks> | null | undefined;
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.version !== 'number' || raw.version !== IDENTITY_STACK_BUILDER_VERSION) {
    return null;
  }
  const stacks = raw.stacks;
  if (!stacks || typeof stacks !== 'object') return null;
  return stacks as Record<string, string>;
}

/**
 * Read the cached stack for a participant from a chat. Returns null when
 * absent or version-stale (caller should fall back to fresh build).
 */
export function getCompiledIdentityStack(
  chat: ChatMetadataBase,
  participantId: string,
): string | null {
  const map = readCurrentStacks(chat);
  if (!map) return null;
  const value = map[participantId];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The `{{user}}` and `{{persona}}` binding: the operator's character as every
 * other seat is told of it, through the outward door (`loadUserBinding`, the
 * first user-controlled seat). The same for every seat, in on a disguise or
 * not. Throws when the room cannot be read: a stack is stored, and one without
 * the binding, or under the wrong name, would be read turn after turn.
 */
async function resolveUserCharacter(
  chat: ChatMetadataBase,
): Promise<{ name: string; description: string } | null> {
  const binding = await loadUserBinding(chat);
  return binding ? { name: binding.name, description: binding.description } : null;
}

interface CompileForParticipantParams {
  chat: ChatMetadataBase;
  participant: ChatParticipantBase;
}

/**
 * Build the identity stack for a single LLM-controlled participant. Returns
 * null when the participant isn't eligible (user-controlled, no characterId,
 * removed, or character lookup failed).
 */
async function buildStackFor(
  params: CompileForParticipantParams,
): Promise<string | null> {
  const { chat, participant } = params;

  if (
    participant.type !== 'CHARACTER' ||
    participant.controlledBy === 'user' ||
    !participant.characterId ||
    participant.status === 'removed'
  ) {
    return null;
  }

  const repos = getRepositories();
  const character = await repos.characters.findById(participant.characterId);
  if (!character) {
    return null;
  }

  const userCharacter = await resolveUserCharacter(chat);

  // Subprompts ticked on for this seat. Resolved here (async, from the
  // character's vault) and baked into the cached stack; a selection change
  // recompiles through `compileIdentityStackForParticipant`.
  const subprompts = await resolveSelectedSubprompts(
    participant.characterId,
    participant.selectedSubpromptIds ?? [],
  );

  const stack = buildIdentityStack({
    character,
    userCharacter,
    selectedSystemPromptId: participant.selectedSystemPromptId ?? null,
    scenarioText: chat.scenarioText ?? null,
    subprompts,
  });

  return stack.length > 0 ? stack : null;
}

/** How often a compile that was overtaken starts again. */
const TRIES = 3;

/**
 * Store what was built ({@link ChatsRepository.storeIdentityStacks}).
 *
 * @returns false when the chat changed since the compile began: nothing was stored
 * @throws when the write fails
 */
async function storeStacks(
  chatId: string,
  seats: Record<string, string | null>,
  options: { since: number | null; whole: boolean },
): Promise<boolean> {
  try {
    const outcome = await getRepositories().chats.storeIdentityStacks(chatId, IDENTITY_STACK_BUILDER_VERSION, seats, options);
    logger.debug('[SystemPromptCompiler] Stored identity stacks', {
      context: 'system-prompt-compiler', chatId, seats: Object.keys(seats).length, outcome,
    });
    return outcome !== 'overtaken';
  } catch (error) {
    logger.error('[SystemPromptCompiler] Failed to persist identity stacks', {
      context: 'system-prompt-compiler',
      chatId,
      error: getErrorMessage(error),
    }, toError(error));
    throw error;
  }
}

/** A seat whose stack could not be built, so that none is kept for it. */
function logUncompiled(chatId: string, participantId: string | null, error: unknown): void {
  logger.warn('[SystemPromptCompiler] Could not compile an identity stack; none is kept for the seat', {
    context: 'system-prompt-compiler',
    chatId,
    participantId,
    error: getErrorMessage(error),
  });
}

/** @throws when it cannot be read; null only when it is gone */
const readChat = (chatId: string): Promise<ChatMetadataBase | null> =>
  withStrictRepositoryFailures(() => getRepositories().chats.findById(chatId));

/**
 * Build and store the stacks of one seat, or of all. The chat is read here,
 * after the count of its changes is taken, so what is built is of the chat as it
 * is; when it changes meanwhile, nothing is stored and the compile starts again.
 * After {@link TRIES} the turns are left to build their own.
 */
async function compileSeats(chatId: string, onlySeat: string | null): Promise<void> {
  const whole = onlySeat === null;
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const since = promptChangesOf(chatId);
    let chat: ChatMetadataBase | null;
    try {
      chat = await readChat(chatId);
    } catch (error) {
      logUncompiled(chatId, onlySeat, error);
      if (onlySeat !== null) await storeStacks(chatId, { [onlySeat]: null }, { since: null, whole });
      throw error;
    }
    const seats = chat?.participants.filter((p) => whole || p.id === onlySeat) ?? [];
    if (!chat || (!whole && seats.length === 0)) {
      logger.debug('[SystemPromptCompiler] No such chat or seat; nothing to compile', { context: 'system-prompt-compiler', chatId, participantId: onlySeat });
      return;
    }

    const built: Record<string, string | null> = {};
    const failures: unknown[] = [];
    for (const participant of seats) {
      built[participant.id] = null;
      try {
        built[participant.id] = await buildStackFor({ chat, participant });
      } catch (error) {
        logUncompiled(chatId, participant.id, error);
        failures.push(error);
      }
    }
    if (await storeStacks(chatId, built, { since, whole })) {
      logger.info('[SystemPromptCompiler] Compiled identity stacks', {
        context: 'system-prompt-compiler',
        chatId,
        participantId: onlySeat,
        participantCount: Object.values(built).filter((stack) => stack !== null).length,
      });
      if (failures.length > 0) throw failures[0];
      return;
    }
    logger.info('[SystemPromptCompiler] The chat changed while its stacks were compiled', { context: 'system-prompt-compiler', chatId, attempt });
  }
  // What is stored for the seat may be of before the edit that asked for this.
  if (onlySeat !== null) await storeStacks(chatId, { [onlySeat]: null }, { since: null, whole });
}

/**
 * Compile the identity stack for every LLM-controlled CHARACTER participant
 * on a chat and persist the result. Used at chat creation and on chat-level
 * changes that affect every character (e.g., scenario edit). Only the chat's id
 * is used; the chat is read here.
 *
 * @throws the first failure, once every other seat is compiled and the old
 *   stacks are gone; or the failure to read the chat or to store them
 */
export async function compileAllIdentityStacks(chat: Pick<ChatMetadataBase, 'id'>): Promise<void> {
  await compileSeats(chat.id, null);
}

/**
 * Compile (or recompile) the identity stack for a single participant, merged
 * into the stored map. A seat that has none (the operator plays it, it is
 * removed) loses the one it had. Only the chat's id is used.
 *
 * @throws when it cannot be compiled, once the seat's old stack is gone, or stored
 */
export async function compileIdentityStackForParticipant(
  chat: Pick<ChatMetadataBase, 'id'>,
  participantId: string,
): Promise<void> {
  await compileSeats(chat.id, participantId);
}
