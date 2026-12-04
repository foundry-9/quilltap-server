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
 * row. After an executed rename that touched chat messages, each affected
 * conversation is re-rendered and re-embedded so the searchable archive reflects
 * the new text (the same path the "Refresh Archive" action uses). Memory rows are
 * updated in place; their embeddings are left to refresh on next touch.
 *
 * History note: this replaces the legacy `POST /api/characters/[id]/rename`
 * route removed in the v1 cleanup. The shape that the Rename/Replace tab expects
 * (the `RenamePreviewResponse` below) is preserved verbatim.
 */

import { logger } from '@/lib/logger';
import { enqueueConversationRender } from '@/lib/background-jobs/queue-service';
import type { RequestContext } from '@/lib/api/middleware';
import type { Character } from '@/lib/schemas/character.types';
import { createTextMatcher, type TextMatcher } from '@/lib/search-replace/text-matcher';
import {
  applyCharacterRewrite,
  planCharacterRewrite,
  rewriteText,
  type TextRewriteHit,
} from '@/lib/search-replace/character-plan';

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
}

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
  const memories = await repos.memories.findByCharacterId(characterId);
  const memoryUpdates: Array<{ id: string; updates: Partial<{ content: string; summary: string; keywords: string[] }> }> = [];
  for (const memory of memories) {
    const updates: Partial<{ content: string; summary: string; keywords: string[] }> = {};
    const memLocation = `Memory: ${memory.id.slice(0, 8)}...`;

    const contentRes = rewriteField(memory.content, matchers, 'memory.content', memLocation, replacements);
    if (contentRes.matches > 0) {
      updates.content = contentRes.value as string;
      summary.memories += contentRes.matches;
    }

    const summaryRes = rewriteField(memory.summary, matchers, 'memory.summary', memLocation, replacements);
    if (summaryRes.matches > 0) {
      updates.summary = summaryRes.value as string;
      summary.memories += summaryRes.matches;
    }

    if (memory.keywords && memory.keywords.length > 0) {
      let keywordsChanged = false;
      const updatedKeywords = memory.keywords.map((keyword) => {
        let current = keyword;
        for (const matcher of matchers) {
          const replaced = matcher.replace(current);
          if (replaced.count > 0) {
            current = replaced.text;
            keywordsChanged = true;
          }
        }
        return current;
      });
      if (keywordsChanged) updates.keywords = updatedKeywords;
    }

    if (Object.keys(updates).length > 0) {
      memoryUpdates.push({ id: memory.id, updates });
    }
  }

  // ── 7. Chats (title + message bodies) ───────────────────────────────────
  const chats = await repos.chats.findByCharacterId(characterId);
  const chatUpdates: Array<{ chatId: string; titleUpdate?: string; messageUpdates: Array<{ messageId: string; content: string }> }> = [];
  for (const chat of chats) {
    const chatLocation = `Chat: ${chat.title}`;
    const titleRes = rewriteField(chat.title, matchers, 'chat.title', chatLocation, replacements);
    const titleUpdate = titleRes.matches > 0 ? (titleRes.value as string) : undefined;
    if (titleRes.matches > 0) summary.chatTitles += titleRes.matches;

    const messageUpdates: Array<{ messageId: string; content: string }> = [];
    const messages = await repos.chats.getMessages(chat.id);
    for (const message of messages) {
      // Only genuine user/character prose. Skip non-message events and Staff /
      // personified-feature messages (systemSender != null) — those carry
      // structured payloads and opaque rewrites that a blind replace would corrupt.
      if (message.type !== 'message' || message.systemSender) continue;

      const res = rewriteField(message.content, matchers, 'chat.message', chatLocation, replacements);
      if (res.matches > 0) {
        messageUpdates.push({ messageId: message.id, content: res.value as string });
        summary.chatMessages += res.matches;
      }
    }

    if (titleUpdate || messageUpdates.length > 0) {
      chatUpdates.push({ chatId: chat.id, titleUpdate, messageUpdates });
    }
  }

  summary.total =
    summary.characterFields + summary.physicalDescriptions +
    summary.memories + summary.chatTitles + summary.chatMessages;

  // ── 8. Commit (execute mode only) ───────────────────────────────────────
  if (!dryRun && summary.total > 0) {
    logger.info('[CharacterRename] Executing', {
      characterId,
      characterName: character.name,
      totalChanges: summary.total,
      characterFieldsChanged: [
        ...Object.keys(characterPlan.update),
        ...(characterPlan.scenarios.length > 0 ? ['scenarios'] : []),
        ...(characterPlan.systemPrompts.length > 0 ? ['systemPrompts'] : []),
      ],
      memoriesChanged: memoryUpdates.length,
      chatsChanged: chatUpdates.length,
    });

    await applyCharacterRewrite(repos, characterId, characterPlan);

    for (const { id, updates } of memoryUpdates) {
      await repos.memories.update(id, updates);
    }

    for (const { chatId, titleUpdate, messageUpdates } of chatUpdates) {
      if (titleUpdate) {
        await repos.chats.update(chatId, { title: titleUpdate });
      }
      for (const { messageId, content } of messageUpdates) {
        await repos.chats.updateMessage(chatId, messageId, { content });
      }

      // Re-render + re-embed any chat whose message bodies changed so the
      // searchable conversation archive reflects the new text (best-effort;
      // a pending render job for the chat is reused rather than duplicated).
      if (messageUpdates.length > 0) {
        try {
          await enqueueConversationRender(userId, { chatId, fullReembed: true }, { lane: 'backfill' });
        } catch (err) {
          logger.warn('[CharacterRename] Failed to enqueue archive re-render', {
            characterId,
            chatId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    logger.info('[CharacterRename] Completed', {
      characterId,
      durationMs: Date.now() - startTime,
      summary,
    });
  }

  return {
    characterId,
    characterName: character.name,
    dryRun,
    replacements,
    summary,
  };
}
