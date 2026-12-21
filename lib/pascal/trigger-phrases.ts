/**
 * Trigger phrases — the scanner.
 *
 * A custom tool may declare `triggers`: phrases that, said by anyone in the
 * chat, run the tool with every parameter at its default (see
 * `lib/pascal/trigger-runner.ts`, and the design of record in
 * docs/developer/features/complete/pascal-trigger-phrases.md).
 *
 * The semantics are deliberately the plainest available: a case-insensitive
 * substring test, no word boundaries, no regex, no stemming. `"fire"` matches
 * `"fireplace"`; an author who wants precision writes a longer phrase. There is
 * nothing to parse and nothing to get wrong.
 *
 * Only spoken words count. A model's reasoning is filed apart from its reply
 * (`reasoningContent`) and never reaches the scanner, but some models leak it
 * inline as `<think>…</think>` (or `<thinking>`, `<reasoning>`); those blocks
 * are cut before matching, so a character who merely *thinks* a phrase does not
 * fire the tool.
 *
 * Pure and client-safe — the Workbench reuses the folding for its self-echo
 * warning.
 */

import type { QtapCustomTool } from './custom-tool.types';
import { stripCarinaQueryLines } from '@/lib/chat/carina-parser';

/**
 * Most tools one message may fire. Each run may consult a model and posts a
 * message; an author who lists common words in eight tools should not spend
 * eight LLM calls per sentence. Over the cap, the rest are returned as
 * `dropped` for the caller to log — never silently truncated.
 */
export const MAX_TRIGGER_RUNS_PER_MESSAGE = 4;

export interface TriggerHit {
  /** The tool's `name`. */
  tool: string;
  /** The phrase as written in the definition. */
  phrase: string;
  /** Offset of the match in the scanned text — for ordering only. */
  index: number;
}

/** Tag names a model may wrap inline reasoning in. */
const THINKING_TAG = /<(\/?)(think|thinking|reasoning)\b[^>]*>/gi;

/**
 * The text with inline reasoning blocks cut out, so only spoken words remain.
 *
 * - A closed block (`<think>…</think>`, any of the three tag names, any case)
 *   is removed with its tags.
 * - An opening tag that never closes (a reply cut off mid-thought) hides the
 *   rest of the text.
 * - A closing tag that comes before any opening tag (a template that swallowed
 *   the opener) hides everything before it.
 *
 * Text with no such tags passes through unchanged.
 */
export function stripInlineThinking(text: string): string {
  if (!text || !/<\/?(?:think|thinking|reasoning)\b/i.test(text)) return text;

  let out = '';
  let cursor = 0;
  let depth = 0;
  let sawOpen = false;
  for (const match of text.matchAll(THINKING_TAG)) {
    const at = match.index ?? 0;
    const closing = match[1] === '/';
    if (closing) {
      if (depth > 0) {
        depth -= 1;
      } else if (!sawOpen) {
        // Orphan closer: everything said so far was reasoning.
        out = '';
      } else {
        // A stray closer after real speech: keep it as text.
        continue;
      }
      cursor = at + match[0].length;
    } else {
      if (depth === 0) out += text.slice(cursor, at);
      depth += 1;
      sawOpen = true;
      cursor = at + match[0].length;
    }
  }
  // An unclosed block swallows the rest.
  if (depth === 0) out += text.slice(cursor);
  return out;
}

/** The one case fold every trigger comparison uses (the mention ranker's precedent). */
export function foldTriggerText(text: string): string {
  return text.toLocaleLowerCase();
}

/**
 * The tool's own phrases that `text` contains, as written — used by the
 * Workbench to warn when an outcome message would echo its own trigger.
 */
export function triggersContainedIn(text: string, triggers: readonly string[] | undefined): string[] {
  if (!text || !triggers?.length) return [];
  const haystack = foldTriggerText(text);
  return triggers.filter((phrase) => phrase.length > 0 && haystack.includes(foldTriggerText(phrase)));
}

/**
 * Strip inline reasoning blocks and Carina query lines, fold case, and find every tool whose phrases the text
 * contains. ONE hit per tool — the earliest occurrence of any of its phrases — in
 * order of appearance, capped at MAX_TRIGGER_RUNS_PER_MESSAGE (the rest are
 * returned separately so the caller can log them).
 */
export function scanTriggerPhrases(
  content: string,
  tools: Iterable<Pick<QtapCustomTool, 'name' | 'triggers'>>,
): { hits: TriggerHit[]; dropped: TriggerHit[] } {
  if (!content) return { hits: [], dropped: [] };

  const haystack = foldTriggerText(stripCarinaQueryLines(stripInlineThinking(content)));
  if (!haystack.trim()) return { hits: [], dropped: [] };

  const all: TriggerHit[] = [];
  for (const tool of tools) {
    if (!tool.triggers?.length) continue;

    let best: TriggerHit | null = null;
    for (const phrase of tool.triggers) {
      const needle = foldTriggerText(phrase);
      if (!needle) continue;
      const index = haystack.indexOf(needle);
      if (index >= 0 && (best === null || index < best.index)) {
        best = { tool: tool.name, phrase, index };
      }
    }
    if (best) all.push(best);
  }

  // Order of appearance; ties (two tools whose phrases start at the same
  // offset) keep roster order, which `sort` preserves.
  all.sort((a, b) => a.index - b.index);

  return {
    hits: all.slice(0, MAX_TRIGGER_RUNS_PER_MESSAGE),
    dropped: all.slice(MAX_TRIGGER_RUNS_PER_MESSAGE),
  };
}
