/**
 * Carina (inline LLM queries) — guards on the answerer's call and its reply.
 *
 * A Carina answer is a short reference reply, but the call runs on the
 * answerer's own connection profile, whose sampling knobs were tuned for long
 * roleplay turns. A hot profile (a high temperature, a six-figure Max Tokens)
 * can let a model slide into word salad and keep going for minutes, holding up
 * the Salon turn behind it and leaving tens of kilobytes of noise in the
 * transcript and in the answerer's memories. Two guards:
 *
 *   - `capCarinaModelParams` caps the generation length for the Carina call
 *     only. The profile itself is untouched, and its other knobs pass through.
 *   - `assessAnswerCoherence` looks at the finished reply for the two common
 *     shapes of a model that has come apart: script salad (words that change
 *     writing system mid-word) and a loop (the same run of words over and
 *     over). A reply that fails is not posted; the caller reports it through
 *     Prospero instead.
 *
 * Both are pure, so they are tested without a model.
 */

import { resolveSamplingParams } from '@/lib/llm/sampling-params';

/**
 * The most tokens a Carina answer may generate. A reference reply needs a few
 * hundred; this leaves room for a long one and for reasoning on models that
 * count it against the same budget, while stopping a runaway well short of the
 * hundreds of thousands a roleplay profile may allow.
 */
export const CARINA_MAX_ANSWER_TOKENS = 8192;

/**
 * The answerer profile's parameters with its Max Tokens capped at
 * `CARINA_MAX_ANSWER_TOKENS`. A lower value of the profile's own is kept; an
 * absent one becomes the cap. The cap is written under `max_tokens`, the key
 * the profile editor uses, and a camelCase `maxTokens` is removed so the two
 * spellings cannot disagree.
 *
 * @param params - The answerer connection profile's `parameters` blob
 * @returns A new blob; `capped` is true when the profile's value was lowered
 *   or absent
 */
export function capCarinaModelParams(params: Record<string, unknown> | null | undefined): {
  params: Record<string, unknown>;
  capped: boolean;
  profileMaxTokens: number | undefined;
} {
  const source = params ?? {};
  const profileMaxTokens = resolveSamplingParams(source).maxTokens;
  const maxTokens =
    profileMaxTokens !== undefined && profileMaxTokens > 0
      ? Math.min(profileMaxTokens, CARINA_MAX_ANSWER_TOKENS)
      : CARINA_MAX_ANSWER_TOKENS;
  const next: Record<string, unknown> = { ...source, max_tokens: maxTokens };
  delete next.maxTokens;
  return { params: next, capped: maxTokens !== profileMaxTokens, profileMaxTokens };
}

// ---------------------------------------------------------------------------
// Coherence

/** Why a reply was judged to have come apart. */
export type IncoherenceReason = 'script-salad' | 'repetition-loop';

export type CoherenceVerdict =
  | { ok: true }
  | {
      ok: false;
      reason: IncoherenceReason;
      /** Character offset (in the reply as given) of the window that failed. */
      at: number;
      /** The figure that tripped the check, for the log. */
      measure: number;
    };

/**
 * Writing-system groups. Han, kana and Hangul share a group because Japanese
 * and Korean text mix them inside a single run with no spaces. Anything not
 * listed is `other`, which still counts as its own group.
 */
const SCRIPT_GROUPS: Array<[string, RegExp]> = [
  ['latin', /\p{Script=Latin}/u],
  ['cjk', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u],
  ['cyrillic', /\p{Script=Cyrillic}/u],
  ['greek', /\p{Script=Greek}/u],
  ['arabic', /\p{Script=Arabic}/u],
  ['hebrew', /\p{Script=Hebrew}/u],
  ['devanagari', /\p{Script=Devanagari}/u],
  ['bengali', /\p{Script=Bengali}/u],
  ['gujarati', /\p{Script=Gujarati}/u],
  ['gurmukhi', /\p{Script=Gurmukhi}/u],
  ['tamil', /\p{Script=Tamil}/u],
  ['telugu', /\p{Script=Telugu}/u],
  ['kannada', /\p{Script=Kannada}/u],
  ['malayalam', /\p{Script=Malayalam}/u],
  ['thai', /\p{Script=Thai}/u],
  ['armenian', /\p{Script=Armenian}/u],
  ['georgian', /\p{Script=Georgian}/u],
  ['ethiopic', /\p{Script=Ethiopic}/u],
];

/**
 * Pairs that legitimately meet inside one space-free run: Latin with CJK
 * (「iPhoneを買った」, 用Python写) and Latin with Greek (β-blocker, αHelix).
 */
const ALLOWED_PAIRS = new Set(['latin+cjk', 'cjk+latin', 'latin+greek', 'greek+latin']);

const LETTER = /\p{L}/u;

function scriptOf(ch: string): string {
  for (const [name, re] of SCRIPT_GROUPS) {
    if (re.test(ch)) return name;
  }
  return 'other';
}

/**
 * True when a whitespace-delimited token carries letters from two writing
 * systems that do not belong together — the mark of a model emitting tokens
 * from unrelated vocabularies back to back.
 */
function isMixedScriptToken(token: string): boolean {
  const groups = new Set<string>();
  for (const ch of token) {
    if (LETTER.test(ch)) groups.add(scriptOf(ch));
    if (groups.size > 2) return true;
  }
  if (groups.size < 2) return false;
  const [a, b] = [...groups];
  return !ALLOWED_PAIRS.has(`${a}+${b}`);
}

/**
 * Remove what is not prose: fenced and inline code, and URLs. Each is replaced
 * by a space of the same length so offsets still point into the reply.
 */
function maskNonProse(text: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, ' ');
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, blank)
    .replace(/`[^`\n]*`/g, blank)
    .replace(/\b(?:https?|qtap):\/\/\S+/g, blank);
}

/** Window size for the script check, in characters. Salad often starts partway. */
const SCRIPT_WINDOW = 600;
/** Mixed-script tokens a window must hold before it can fail. */
const SCRIPT_MIN_MIXED = 3;
/** Share of a window's lettered tokens that may be mixed-script. */
const SCRIPT_MAX_RATE = 0.03;

/** Words per shingle for the loop check. */
const SHINGLE = 6;
/** Words a reply must reach before the loop check runs. */
const LOOP_MIN_WORDS = 150;
/** Words in the trailing span the loop check measures. */
const LOOP_TAIL_WORDS = 300;
/** A tail whose distinct shingles fall below this share is a loop. */
const LOOP_MIN_DISTINCT = 0.35;

function checkScriptSalad(masked: string): CoherenceVerdict {
  const tokens: Array<{ at: number; mixed: boolean }> = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    if (!LETTER.test(m[0])) continue;
    tokens.push({ at: m.index, mixed: isMixedScriptToken(m[0]) });
  }
  if (tokens.length === 0) return { ok: true };

  // Slide a character window over the tokens, half a window at a time.
  for (let start = 0; start < masked.length; start += SCRIPT_WINDOW / 2) {
    const end = start + SCRIPT_WINDOW;
    let lettered = 0;
    let mixed = 0;
    for (const t of tokens) {
      if (t.at < start) continue;
      if (t.at >= end) break;
      lettered++;
      if (t.mixed) mixed++;
    }
    if (mixed >= SCRIPT_MIN_MIXED && mixed / lettered > SCRIPT_MAX_RATE) {
      return { ok: false, reason: 'script-salad', at: start, measure: mixed / lettered };
    }
    if (end >= masked.length) break;
  }
  return { ok: true };
}

function checkRepetitionLoop(masked: string): CoherenceVerdict {
  const words: Array<{ at: number; w: string }> = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    words.push({ at: m.index, w: m[0].toLowerCase() });
  }
  if (words.length < LOOP_MIN_WORDS) return { ok: true };

  const tail = words.slice(-LOOP_TAIL_WORDS);
  const total = tail.length - SHINGLE + 1;
  const seen = new Set<string>();
  for (let i = 0; i < total; i++) {
    seen.add(
      tail
        .slice(i, i + SHINGLE)
        .map((x) => x.w)
        .join(' '),
    );
  }
  const distinct = seen.size / total;
  if (distinct < LOOP_MIN_DISTINCT) {
    return { ok: false, reason: 'repetition-loop', at: tail[0].at, measure: distinct };
  }
  return { ok: true };
}

/**
 * Judge whether a finished Carina reply is coherent enough to post.
 *
 * Deliberately narrow: it catches script salad and loops, the two failures a
 * hot sampler produces that can be told from honest text without a language
 * model. Salad that stays in one writing system is not caught here; the length
 * cap bounds how much of it can arrive.
 *
 * @param text - The reply, as it would be posted
 */
export function assessAnswerCoherence(text: string): CoherenceVerdict {
  const masked = maskNonProse(text);
  const salad = checkScriptSalad(masked);
  if (!salad.ok) return salad;
  return checkRepetitionLoop(masked);
}
