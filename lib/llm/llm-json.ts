/**
 * Model JSON: the one door for parsing JSON a model wrote.
 *
 * Shared plumbing for every path that asks an LLM for structured JSON and has
 * to survive what actually comes back: markdown code fences, raw control
 * characters inside string literals, output truncated at the maxTokens
 * boundary, and the looser slips `jsonrepair` mends (unquoted keys, single
 * quotes, trailing commas). `parseLLMJson` is the front door,
 * `parseLLMJsonDetailed` also says which stage read the text and whether the
 * text was cut off (`truncated`), and
 * `parseLLMJsonObject` digs an object out of prose first. The other exports
 * are the stages, individually testable.
 *
 * Stages, in order (refactor 4.17 spec §5.6); each runs only when every
 * earlier one threw:
 *
 *   1. `strict`   — fences stripped (case-insensitive), then `JSON.parse`.
 *   2. `escaped`  — raw control characters inside strings escaped.
 *   3. `closed`   — the truncation closer (`repairTruncatedJson`).
 *   4. `repaired` — `jsonrepair`, only on text that starts with `{` or `[` and
 *                   has nothing after its outermost value closes, and kept only
 *                   when it gives an object (text starting `{`) or an array
 *                   (text starting `[`). `jsonrepair` reads plain prose as a
 *                   string and line-separated text as a list, so without the
 *                   gate a refusal would come back as data.
 *
 * When nothing reads the text, the error of the `closed` stage is thrown, as
 * before the `repaired` stage existed.
 *
 * Both late stages close the brackets a cut-off text left open, so a value that
 * was read is not yet a whole answer: `truncated` says so, and
 * `finishedItemsOf` gives a cut-off list without the item it broke off in.
 *
 * Client-safe: no logger here (the AI wizard imports it). A server caller that
 * wants a debug line when a stage past `strict` was needed passes
 * `llmJsonDebug(context)` from `./llm-json-log`.
 */

import { jsonrepair } from 'jsonrepair';

/** Which stage of {@link parseLLMJsonDetailed} read the text. */
export type LLMJsonStage = 'strict' | 'escaped' | 'closed' | 'repaired';

/** Called once when a stage past `strict` read the text. */
export type LLMJsonRescueHook = (
  message: string,
  detail: { stage: LLMJsonStage; context?: string },
) => void;

export interface ParseLLMJsonOptions {
  /** The caller, named in the rescue hook's detail. */
  context?: string;
  /** Called when a stage past `strict` read the text (a server caller logs it). */
  onRescue?: LLMJsonRescueHook;
  /**
   * The tool-call parser's mode (`lib/tools/simple-json-parser.ts`): the text
   * as given to `JSON.parse`, then straight to `jsonrepair` with no gate, as
   * its tiers have always read a `<tool_call>` body. No fence strip, and no
   * `escaped` or `closed` stage. The parser checks the shape itself.
   */
  toolCallPayload?: boolean;
}

/**
 * Strip markdown code fences from LLM output before JSON parsing
 */
export function stripCodeFences(text: string): string {
  let cleaned = text.trim();
  // Remove ```json ... ``` or ``` ... ``` (single source for every cheap-LLM JSON
  // parser; the regex form tolerates both newline- and inline-delimited fences).
  // The language tag is case-insensitive: ```JSON is a fence too.
  if (/^```json/i.test(cleaned)) {
    cleaned = cleaned.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
  } else if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```\s*/, '').replace(/\s*```$/, '');
  }
  return cleaned.trim();
}

/**
 * Attempt to repair truncated JSON from LLM output that was cut off
 * by maxTokens limits. Closes unclosed strings, arrays, and objects.
 */
export function repairTruncatedJson(text: string): string {
  let repaired = text.trim();

  // If it already parses, return as-is
  try {
    JSON.parse(repaired);
    return repaired;
  } catch {
    // Continue with repair
  }

  // Remove trailing comma (common at truncation point)
  repaired = repaired.replace(/,\s*$/, '');

  // Track bracket/brace depth to close unclosed structures
  let inString = false;
  let escaped = false;
  const stack: string[] = [];

  for (const ch of repaired) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') stack.pop();
  }

  // If we're mid-string, close it
  if (inString) {
    repaired += '"';
  }

  // Remove any trailing key without a value (e.g. `"field":` or `"field": `)
  repaired = repaired.replace(/,?\s*"[^"]*"\s*:\s*$/, '');

  // Remove trailing comma again after cleanup
  repaired = repaired.replace(/,\s*$/, '');

  // Close all unclosed brackets/braces
  while (stack.length > 0) {
    repaired += stack.pop();
  }

  return repaired;
}

/**
 * Escape raw control characters (newlines, tabs, etc.) that appear *inside* a
 * JSON string literal. LLMs routinely emit a literal newline within a string
 * value instead of the `\n` escape sequence, which makes JSON.parse throw
 * "Bad control character in string literal". This walks the text with a small
 * string-aware state machine and escapes only the control characters that fall
 * inside a string, leaving structural whitespace between tokens untouched.
 */
export function escapeControlCharsInStrings(text: string): string {
  let result = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (escaped) {
      result += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      result += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      result += ch;
      continue;
    }

    const code = text.charCodeAt(i);
    if (inString && code <= 0x1f) {
      switch (ch) {
        case '\n': result += '\\n'; break;
        case '\r': result += '\\r'; break;
        case '\t': result += '\\t'; break;
        case '\b': result += '\\b'; break;
        case '\f': result += '\\f'; break;
        default: result += '\\u' + code.toString(16).padStart(4, '0'); break;
      }
      continue;
    }

    result += ch;
  }

  return result;
}

/**
 * Pull the JSON *object* out of a response that may wrap it in prose and/or a
 * code fence anywhere in the text (a verdict such as "Here you go: ```json
 * {...}``` hope that helps"). `stripCodeFences` only recognises a fence at the
 * very start; this matches one anywhere, then slices from the first `{` to the
 * last `}` before handing off to {@link parseLLMJson} for the usual stages.
 * Throws when nothing parses.
 */
export function parseLLMJsonObject<T>(text: string, options?: ParseLLMJsonOptions): T {
  return parseLLMJsonObjectDetailed<T>(text, options).value;
}

/** {@link parseLLMJsonObject}, which also says how the text was read and whether it was cut off. */
export function parseLLMJsonObjectDetailed<T>(text: string, options?: ParseLLMJsonOptions): ParsedLLMJson<T> {
  const trimmed = text.trim();
  // A whole object is itself, whatever its strings hold: a code fence quoted in
  // one is not the answer.
  if (trimmed.startsWith('{')) {
    try {
      return { value: JSON.parse(trimmed) as T, stage: 'strict', truncated: false };
    } catch {
      // Dug out below.
    }
  }
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenceMatch ? fenceMatch[1].trim() : trimmed;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  const jsonText = start >= 0 && end > start ? body.slice(start, end + 1) : body;
  return parseLLMJsonDetailed<T>(jsonText, options);
}

/**
 * True when `text` is shaped like one JSON value that `jsonrepair` may mend:
 * it starts with `{` or `[`, and nothing but whitespace follows the point where
 * its outermost bracket closes (a value that never closes is truncated, which
 * is fine). JSON followed by a line of prose is refused: `jsonrepair` would
 * read it as a list of the value and the prose.
 */
function isRepairable(text: string): boolean {
  const first = text[0];
  if (first !== '{' && first !== '[') return false;

  let inString = false;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return text.slice(i + 1).trim() === '';
    }
  }
  return true;
}

/**
 * Walk a JSON text to where its outermost value closes. `closed` is false when
 * it never does. `lastItemEnd` is the position just past the last object or
 * array that was finished directly inside that value, or -1.
 *
 * It reads single-quoted strings too, since `jsonrepair` does. A quote opens a
 * string only where a key or value may begin (or right after another string,
 * when the comma is missing), and closes one only where a key or value may end.
 * So an apostrophe or an inch mark that nobody escaped is neither, as
 * `jsonrepair` reads it. In valid JSON every quote passes both tests.
 */
function scanOutermostValue(text: string): { closed: boolean; lastItemEnd: number } {
  let quote: string | null = null;
  let escaped = false;
  let depth = 0;
  let lastItemEnd = -1;
  let previous = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote !== null) {
      if (ch === '\\') escaped = true;
      else if (ch === quote && /^\s*(?:[,:\]}]|$)/.test(text.slice(i + 1, i + 40))) {
        quote = null;
        previous = ch;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && (previous === '' || `[{,:"'`.includes(previous))) quote = ch;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 1) lastItemEnd = i + 1;
      if (depth === 0) return { closed: true, lastItemEnd };
    }
    if (ch.trim() !== '') previous = ch;
  }
  return { closed: depth === 0 && quote === null, lastItemEnd };
}

/**
 * The text of a list that was cut off, ended after the last object or array it
 * finished: what was being written when the answer broke off is left out. `[]`
 * when it finished none, or when the text is not a list.
 */
export function finishedItemsOf(text: string): string {
  const cleaned = stripCodeFences(text);
  if (!cleaned.startsWith('[')) return '[]';
  const { lastItemEnd } = scanOutermostValue(cleaned);
  return lastItemEnd === -1 ? '[]' : `${cleaned.slice(0, lastItemEnd)}]`;
}

/**
 * The `repaired` stage: `jsonrepair`, gated as the module doc says. Returns
 * `undefined` when the gate refuses the text or the result, or `jsonrepair`
 * throws.
 */
function tryRepaired(text: string, gated: boolean): { value: unknown } | undefined {
  if (gated && !isRepairable(text)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(jsonrepair(text));
  } catch {
    return undefined;
  }
  if (gated) {
    if (value === null || typeof value !== 'object') return undefined;
    if (Array.isArray(value) !== (text[0] === '[')) return undefined;
  }
  return { value };
}

function rescued<T>(
  value: unknown,
  stage: LLMJsonStage,
  truncated: boolean,
  options: ParseLLMJsonOptions | undefined,
): ParsedLLMJson<T> {
  options?.onRescue?.('[LLMJson] Model JSON read past the strict stage', {
    stage,
    context: options?.context,
  });
  return { value: value as T, stage, truncated };
}

/** What {@link parseLLMJsonDetailed} read, and how. */
export interface ParsedLLMJson<T> {
  value: T;
  stage: LLMJsonStage;
  /**
   * The outermost value never closed: the answer was cut off, and `value` holds
   * what there was of it, the last part perhaps half-written. True whichever
   * stage read it, since `jsonrepair` closes brackets too.
   */
  truncated: boolean;
}

/**
 * Parse JSON from LLM output through the stages in order, and say which one
 * read it and whether the text was cut off. Throws when none does.
 */
export function parseLLMJsonDetailed<T>(
  text: string,
  options?: ParseLLMJsonOptions,
): ParsedLLMJson<T> {
  if (options?.toolCallPayload) {
    let strictValue: unknown;
    try {
      strictValue = JSON.parse(text);
    } catch (strictError) {
      const repaired = tryRepaired(text, false);
      if (repaired) return rescued<T>(repaired.value, 'repaired', !scanOutermostValue(text).closed, options);
      throw strictError;
    }
    return { value: strictValue as T, stage: 'strict', truncated: false };
  }

  const cleaned = stripCodeFences(text);
  try {
    return { value: JSON.parse(cleaned) as T, stage: 'strict', truncated: false };
  } catch {
    // LLMs commonly emit raw control characters inside string literals and/or
    // truncate output at the maxTokens boundary. Escape control chars first,
    // then repair any truncation, then let jsonrepair try what is left.
  }
  const escaped = escapeControlCharsInStrings(cleaned);
  let escapedValue: unknown;
  try {
    escapedValue = JSON.parse(escaped);
  } catch {
    let closedValue: unknown;
    try {
      closedValue = JSON.parse(repairTruncatedJson(escaped));
    } catch (closedError) {
      const repaired = tryRepaired(cleaned, true);
      if (repaired) return rescued<T>(repaired.value, 'repaired', !scanOutermostValue(cleaned).closed, options);
      throw closedError;
    }
    return rescued<T>(closedValue, 'closed', !scanOutermostValue(cleaned).closed, options);
  }
  return rescued<T>(escapedValue, 'escaped', false, options);
}

/**
 * Parse JSON from LLM output, handling code fences, truncated output,
 * and common formatting issues from LLM responses. Throws when nothing parses.
 */
export function parseLLMJson<T>(text: string, options?: ParseLLMJsonOptions): T {
  return parseLLMJsonDetailed<T>(text, options).value;
}
