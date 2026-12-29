/**
 * Character Rename / Replace service.
 *
 * Powers the Aurora "Rename/Replace" tab: a bulk search-and-replace that sweeps
 * a character's own data — the managed character fields (name, the vantage-point
 * fields, manifesto, scenarios, system prompts, example dialogues), the physical
 * description and its prompt variants, the character's memories, and the titles
 * and message bodies of every chat the character appears in.
 *
 * It runs in two modes off the same code path:
 *   - `dryRun: true`  → a preview: counts and per-occurrence detail, no writes.
 *   - `dryRun: false` → the same scan, then the writes are committed.
 *
 * Character-field writes route through `repos.characters.update`, which projects
 * the vault-managed fields (identity/description/manifesto/personality/title/
 * firstMessage/exampleDialogues/aliases/physicalDescription/systemPrompts/
 * scenarios) into the character's document-store vault; only `name` lands on the
 * row. Memories and chat messages go through the same doors as the Search &
 * Replace tools: memories through `rewriteMemories` (each row via
 * `updateMemory`, so its embedding is refreshed with its text) and message
 * bodies through `replaceInChatMessages` (only spoken USER / ASSISTANT rows,
 * every rewrite validated before any is written, then an archive render is
 * queued). The executed run holds the shared search-and-replace run lock
 * (#441), so it never overlaps the Library's instance-wide replace.
 *
 * History note: this replaces the legacy `POST /api/characters/[id]/rename`
 * route removed in the v1 cleanup. The shape that the Rename/Replace tab expects
 * (the `RenamePreviewResponse` below) is preserved verbatim.
 */

import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/api/middleware';
import type { Character } from '@/lib/schemas/character.types';
import type { ChatEvent, ChatMetadata, Memory, MessageEvent } from '@/lib/schemas/types';
import { planMemoryRewrite } from '@/lib/search-replace/memory-plan';
import { embeddingStopNote, rewriteMemories } from '@/lib/search-replace/memory-rewrite';
import {
  PartialMessageReplaceError,
  partialReplaceNote,
  planMessageReplacement,
  type MessageReplaceClass,
} from '@/lib/search-replace/message-plan';
import { replaceInChatMessages } from '@/lib/search-replace/replace-chat-messages';
import { withScopedReplace } from '@/lib/search-replace/run-lock';
import { createTextMatcher, type TextMatcher } from '@/lib/search-replace/text-matcher';
import {
  applyCharacterRewrite,
  characterRewriteIsEmpty,
  planCharacterRewrite,
  rewriteText,
  type TextRewriteHit,
} from '@/lib/search-replace/character-plan';
import { getErrorMessage } from '@/lib/error-utils';
import { isUnreadableError } from '@/lib/database/repository-errors';
import { publicErrorMessage } from '@/lib/public-error-text';
import { forEachRow } from '@/lib/utils/for-each-row';

type Repos = RequestContext['repos'];

export interface ReplacementPair {
  oldValue: string;
  newValue: string;
  caseSensitive: boolean;
}

export interface RenameRequest {
  /** Primary character-name replacement (oldValue is the current name). */
  primaryRename?: ReplacementPair;
  /** Additional replacements for nicknames, aliases, or arbitrary terms. */
  additionalReplacements: ReplacementPair[];
  /** When true, scan and report without committing any writes. */
  dryRun: boolean;
}

export interface ReplacementResult {
  field: string;
  location: string;
  oldText: string;
  newText: string;
  context?: string;
}

export interface RenameSummary {
  characterFields: number;
  physicalDescriptions: number;
  memories: number;
  chatTitles: number;
  chatMessages: number;
  total: number;
}

export interface RenamePreviewResponse {
  characterId: string;
  characterName: string;
  dryRun: boolean;
  replacements: ReplacementResult[];
  summary: RenameSummary;
  /** What an executed run could not write (a memory whose new text could not be embedded, a chat that failed). */
  errors: string[];
}

/** A rename rewrites only what was spoken; Staff lines are left to the Search & Replace tool. */
const RENAME_MESSAGE_CLASSES: readonly MessageReplaceClass[] = ['spoken'];

/** A short snippet of surrounding text for the preview table. */
function getContext(text: string, searchTerm: string): string {
  const MAX_LENGTH = 100;
  const index = text.toLowerCase().indexOf(searchTerm.toLowerCase());
  if (index === -1) return text.slice(0, MAX_LENGTH);

  const start = Math.max(0, index - 30);
  const end = Math.min(text.length, index + searchTerm.length + 30);

  let context = text.slice(start, end);
  if (start > 0) context = '...' + context;
  if (end < text.length) context = context + '...';
  return context;
}

/** The matcher for one replacement pair. The replacement text is always literal. */
function matcherFor(pair: ReplacementPair): TextMatcher {
  return createTextMatcher(pair.oldValue, pair.newValue, {
    caseSensitive: pair.caseSensitive,
    wholeWord: false,
  });
}

/** One matcher's hit on one field, as the preview table shows it. */
function toReplacementResult(hit: TextRewriteHit): ReplacementResult {
  return {
    field: hit.field,
    location: hit.location,
    oldText: hit.matcher.searchText,
    newText: hit.matcher.replaceText,
    context: getContext(hit.before, hit.matcher.searchText),
  };
}

/** One preview row for a matcher's hit on text as it stood when the matcher ran. */
function previewRow(field: string, location: string, matcher: TextMatcher, before: string): ReplacementResult {
  return {
    field,
    location,
    oldText: matcher.searchText,
    newText: matcher.replaceText,
    context: getContext(before, matcher.searchText),
  };
}

/**
 * Apply every replacement to a single string field in sequence, recording a
 * preview row per matched pair. Returns the rewritten value and total matches.
 */
function rewriteField(
  value: string | null | undefined,
  matchers: readonly TextMatcher[],
  field: string,
  location: string,
  out: ReplacementResult[]
): { value: string | null | undefined; matches: number } {
  const hits: TextRewriteHit[] = [];
  const rewritten = rewriteText(value, matchers, field, location, hits);
  out.push(...hits.map(toReplacementResult));
  return { value: rewritten.value, matches: rewritten.occurrences };
}

/**
 * Run a character rename / bulk replace. Always scans; only writes when
 * `request.dryRun` is false. The returned shape matches what the Rename/Replace
 * tab renders.
 *
 * Every read and write here is a synchronous SQLite call, so the loops are walks
 * that give the event loop its turns (`forEachRow`, #966). Records can therefore
 * be edited while the run is going: the commit re-reads each one and rewrites its
 * text as it stands then, never the text the scan saw.
 *
 * @param character The overlay-resolved character (vault fields rehydrated).
 */
export async function runCharacterRename(
  character: Character,
  request: RenameRequest,
  userId: string,
  repos: Repos
): Promise<RenamePreviewResponse> {
  const startTime = Date.now();
  const characterId = character.id;

  // Order matters: the primary rename runs before aliases/nicknames.
  const allReplacements: ReplacementPair[] = [];
  if (request.primaryRename) allReplacements.push(request.primaryRename);
  allReplacements.push(...request.additionalReplacements);

  const { dryRun } = request;

  const replacements: ReplacementResult[] = [];
  const summary: RenameSummary = {
    characterFields: 0,
    physicalDescriptions: 0,
    memories: 0,
    chatTitles: 0,
    chatMessages: 0,
    total: 0,
  };

  // ── 1–5. The character's own fields ─────────────────────────────────────
  // Scalar fields, aliases, scenarios, system prompts and the physical
  // description: which fields are covered, and the door each is written
  // through, is `planCharacterRewrite` / `applyCharacterRewrite`, shared with
  // the Library's global Search & Replace.
  const matchers = allReplacements.map(matcherFor);
  const characterPlan = planCharacterRewrite(character, matchers);
  replacements.push(...characterPlan.hits.map(toReplacementResult));
  summary.characterFields = characterPlan.fieldOccurrences;
  summary.physicalDescriptions = characterPlan.physicalOccurrences;
  if (characterPlan.scenarios.length > 0 || characterPlan.systemPrompts.length > 0) {
    logger.debug('[CharacterRename] Prompts and scenarios to rewrite', {
      characterId,
      scenarios: characterPlan.scenarios.length,
      systemPrompts: characterPlan.systemPrompts.length,
    });
  }

  // ── 6. Memories (content / summary / keywords) ──────────────────────────
  // Planned with `planMemoryRewrite`, one matcher at a time in order, exactly
  // as the execution below rewrites them — so a keyword-only match counts too.
  const memories = await repos.memories.findByCharacterId(characterId);
  let memoriesToChange = 0;
  await forEachRow(memories, (memory) => {
    let current: Pick<Memory, 'content' | 'summary' | 'keywords'> = memory;
    const memLocation = `Memory: ${memory.id.slice(0, 8)}...`;
    let changed = false;
    for (const matcher of matchers) {
      const plan = planMemoryRewrite(current, matcher);
      if (!plan) continue;
      changed = true;
      summary.memories += plan.occurrences;
      if (plan.patch.content !== undefined) {
        replacements.push(previewRow('memory.content', memLocation, matcher, current.content));
      }
      if (plan.patch.summary !== undefined) {
        replacements.push(previewRow('memory.summary', memLocation, matcher, current.summary ?? ''));
      }
      if (plan.patch.keywords !== undefined) {
        const hit = (current.keywords ?? []).find((keyword) => matcher.count(keyword) > 0) ?? '';
        replacements.push(previewRow('memory.keywords', memLocation, matcher, hit));
      }
      current = { ...current, ...plan.patch };
    }
    if (changed) memoriesToChange++;
  });

  // ── 7. Chats (title + message bodies) ───────────────────────────────────
  // Which rows a replace may touch is `planMessageReplacement`'s rule: only
  // what was spoken (USER / ASSISTANT `message` rows). TOOL rows hold JSON
  // records and SYSTEM rows are plumbing; Staff lines (systemSender) are left
  // to the Search & Replace tool.
  const chats = await repos.chats.findByCharacterId(characterId);
  const chatUpdates: Array<{ chatId: string; titleMatched: boolean; messagesToChange: number }> = [];
  await forEachRow(chats, async (chat) => {
    const chatLocation = `Chat: ${chat.title}`;
    const titleRes = rewriteField(chat.title, matchers, 'chat.title', chatLocation, replacements);
    const titleMatched = titleRes.matches > 0;
    summary.chatTitles += titleRes.matches;

    let messagesToChange = 0;
    const messages = await repos.chats.getMessages(chat.id);
    // A walk of its own: one very large chat would otherwise hold the server until it is read (#1077).
    await forEachRow(messages, (message) => {
      let current: ChatEvent = message;
      let changed = false;
      for (const matcher of matchers) {
        const plan = planMessageReplacement(current, matcher, RENAME_MESSAGE_CLASSES);
        if (!plan) continue;
        changed = true;
        summary.chatMessages += plan.occurrences;
        replacements.push(previewRow('chat.message', chatLocation, matcher, (current as MessageEvent).content ?? ''));
        current = { ...current, ...plan.patch } as ChatEvent;
      }
      if (changed) messagesToChange++;
    });

    if (titleMatched || messagesToChange > 0) {
      chatUpdates.push({ chatId: chat.id, titleMatched, messagesToChange });
    }
  });
  logger.debug('[CharacterRename] Scan finished', {
    characterId,
    dryRun,
    memories: memories.length,
    chats: chats.length,
    chatsToChange: chatUpdates.length,
  });

  summary.total =
    summary.characterFields + summary.physicalDescriptions +
    summary.memories + summary.chatTitles + summary.chatMessages;

  // ── 8. Commit (execute mode only) ───────────────────────────────────────
  // Under the shared run lock: never alongside the Library's instance-wide
  // replace, which rewrites the same memories and messages (#441).
  const errors: string[] = [];
  if (!dryRun && summary.total > 0) {
    await withScopedReplace(async () => {
      logger.info('[CharacterRename] Executing', {
        characterId,
        characterName: character.name,
        totalChanges: summary.total,
        characterFieldsChanged: [
          ...Object.keys(characterPlan.update),
          ...(characterPlan.scenarios.length > 0 ? ['scenarios'] : []),
          ...(characterPlan.systemPrompts.length > 0 ? ['systemPrompts'] : []),
        ],
        memoriesChanged: memoriesToChange,
        chatsChanged: chatUpdates.length,
      });

      // Planned again from a fresh read: the character may have been edited
      // while the scan above was yielding.
      const currentCharacter = await repos.characters.findById(characterId);
      if (currentCharacter) {
        const currentPlan = planCharacterRewrite(currentCharacter, matchers);
        // Empty when the text is only in memories or chats: there is nothing to write, and nothing has gone.
        if (characterRewriteIsEmpty(currentPlan)) {
          logger.debug('[CharacterRename] Nothing to rewrite in the character\'s own fields', { characterId });
        } else if (!(await applyCharacterRewrite(repos, characterId, currentPlan))) {
          logger.warn('[CharacterRename] The character, or the scenarios and prompts to rewrite, went before they were written', { characterId });
          errors.push('The character, or the part of it that was to be changed, is no longer there, so none of its own fields were changed');
        }
      } else {
        logger.warn('[CharacterRename] Character could not be read again; its own fields were left unchanged', { characterId });
        errors.push('The character could not be read again, so its own fields were left unchanged');
      }

      // Memories: through `rewriteMemories` (each row via `updateMemory`, which
      // re-embeds, invalidates the frozen archive, mirrors to the Commonplace
      // Book and announces the change). One pass per matcher, in order, each
      // over a fresh read so a later pass starts from the earlier one's text.
      if (memoriesToChange > 0) {
        for (const matcher of matchers) {
          let current: Memory[];
          try {
            current = await repos.memories.findByCharacterId(characterId);
          } catch (error) {
            // Part of the rename is written by now: the rest goes on, and the answer says what did not.
            if (!isUnreadableError(error)) throw error;
            logger.error('[CharacterRename] The memories could not be read again', { characterId, error: getErrorMessage(error) });
            errors.push('The memories could not be read again, so those not yet changed were left as they are');
            break;
          }
          const run = await rewriteMemories(current, matcher, userId, (event) => {
            if (event.kind === 'embedding-failed') {
              errors.push(`Memory ${event.memory.id} left unchanged: its new text could not be embedded (${event.message})`);
            } else if (event.kind === 'error') {
              errors.push(`Failed to update memory ${event.memory.id}: ${event.message}`);
            }
          });
          logger.debug('[CharacterRename] Memory pass finished', {
            characterId,
            searchText: matcher.searchText,
            planned: run.planned,
            attempted: run.attempted,
            stoppedForEmbedding: run.stoppedForEmbedding,
          });
          if (run.stoppedForEmbedding) {
            errors.push(embeddingStopNote(run));
            break;
          }
        }
      }

      // Chats: the title on the row; message bodies through the shared door,
      // which validates every rewrite before writing any, announces the
      // transcript change and queues the archive render.
      await forEachRow(chatUpdates, async ({ chatId, titleMatched, messagesToChange }) => {
        if (titleMatched) {
          // Read again: the chat may have been renamed or deleted since the scan.
          let currentChat: ChatMetadata | null = null;
          try {
            currentChat = await repos.chats.findById(chatId);
          } catch (error) {
            if (!isUnreadableError(error)) throw error;
            logger.error('[CharacterRename] A chat could not be read again', { characterId, chatId, error: getErrorMessage(error) });
            errors.push(`The title of chat ${chatId} could not be read again, so it was left as it is`);
          }
          const title = rewriteText(currentChat?.title, matchers, 'chat.title', `Chat: ${currentChat?.title}`, []);
          if (typeof title.value === 'string' && title.occurrences > 0) {
            if ((await repos.chats.update(chatId, { title: title.value })) === null) {
              logger.debug('[CharacterRename] The chat went before its title was rewritten', { characterId, chatId });
              return;
            }
          } else {
            logger.debug('[CharacterRename] Chat title no longer matches; left as it is', { characterId, chatId, found: !!currentChat });
          }
        }
        if (messagesToChange === 0) return;
        for (const matcher of matchers) {
          try {
            const outcome = await replaceInChatMessages(chatId, matcher, RENAME_MESSAGE_CLASSES);
            logger.debug('[CharacterRename] Replaced in chat messages', {
              characterId,
              chatId,
              searchText: matcher.searchText,
              messagesUpdated: outcome.messagesUpdated,
            });
          } catch (err) {
            const message = getErrorMessage(err);
            logger.error('[CharacterRename] Failed to replace in chat messages', {
              characterId,
              chatId,
              messagesUpdated: err instanceof PartialMessageReplaceError ? err.messagesUpdated : 0,
              error: message,
            });
            errors.push(`Failed to update messages in chat ${chatId}: ${publicErrorMessage(err)}${partialReplaceNote(err)}`);
          }
        }
      });

      logger.info('[CharacterRename] Completed', {
        characterId,
        durationMs: Date.now() - startTime,
        summary,
        errors: errors.length,
      });
    });
  }

  return {
    characterId,
    characterName: character.name,
    dryRun,
    replacements,
    summary,
    errors,
  };
}
