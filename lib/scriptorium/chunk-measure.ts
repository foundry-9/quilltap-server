/**
 * How big a conversation chunk may be, and how its size is measured.
 *
 * The renderer (`markdown-renderer.ts`) cuts chunks by this rule; the
 * render/embed reconcile asks it whether a re-render would split a chunk that
 * failed on a token limit; the CLI's `maintenance status` counts oversize
 * chunks by it, through the core bundle. Pure: no imports, so the CLI bundle
 * can carry it.
 *
 * @module scriptorium/chunk-measure
 */

/**
 * Per-chunk character budget for conversation interchanges (Bug 17).
 *
 * The embedding models we target (`text-embedding-3-large` and comparable)
 * accept ~8,192 tokens of context. At the ~4 chars/token typical of rendered
 * chat prose that is ~32k chars, and an interchange over it fails to embed
 * *deterministically* — the render never sub-chunked, so a single long
 * interchange (34k–117k chars observed in the wild) produced one chunk the
 * embedder could never accept, and it stayed unsearchable forever.
 *
 * We hold each emitted chunk to this many characters — a deliberately
 * conservative proxy for ~6k tokens, leaving headroom for denser text so the
 * embed never trips the model's context limit. This is NOT a token count; we
 * do not tokenise per model. An interchange whose rendered text exceeds the
 * budget is split into several sequential chunks (see {@link enforceChunkBudget}).
 */
export const CHUNK_CHAR_BUDGET = 24_000

/**
 * Measure units per estimated token. The budget's 24,000 units are then about
 * 6,900 estimated tokens, and since {@link approximateTokenCount} reads
 * ordinary prose at about 3.8 characters a token (a real vocabulary reads it
 * nearer 4.3), prose always measures under its own length.
 */
const UNITS_PER_TOKEN = 3.5

/**
 * A rough token count for text the character budget misjudges (#699).
 *
 * Not a tokenizer, and not the context-window estimate (`lib/tokens/`): a
 * deliberately simple, provider-neutral approximation of a BPE vocabulary,
 * used only so {@link chunkMeasure} can tell dense text from prose. A run of
 * ASCII letters costs about one token per six letters (at least one), a run
 * of digits one per three, a run of ASCII punctuation and symbols one per two,
 * whitespace nothing, each non-ASCII character one (two outside the Basic
 * Multilingual Plane, where emoji live, and a little more for CJK and the
 * other wide scripts, which most vocabularies split near a token a character).
 */
export function approximateTokenCount(text: string): number {
  let tokens = 0
  let letters = 0
  let digits = 0
  let marks = 0
  const flushRuns = () => {
    if (letters > 0) tokens += Math.ceil(letters / 6)
    if (digits > 0) tokens += Math.ceil(digits / 3)
    if (marks > 0) tokens += Math.ceil(marks / 2)
    letters = 0
    digits = 0
    marks = 0
  }
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      if (digits > 0 || marks > 0) flushRuns()
      letters++
    } else if (code >= 48 && code <= 57) {
      if (letters > 0 || marks > 0) flushRuns()
      digits++
    } else if (code === 32 || code === 9 || code === 10 || code === 13) {
      flushRuns()
    } else if (code < 128) {
      if (letters > 0 || digits > 0) flushRuns()
      marks++
    } else {
      flushRuns()
      // Astral (emoji) · CJK, kana, hangul and other wide scripts · the rest.
      tokens += code > 0xffff ? 2 : code >= 0x2e80 ? 1.25 : 1
    }
  }
  flushRuns()
  return Math.ceil(tokens)
}

/**
 * How much of {@link CHUNK_CHAR_BUDGET} a piece of text uses: its length, or
 * {@link UNITS_PER_TOKEN} times its {@link approximateTokenCount} when that is
 * larger. For ordinary prose (curly quotes and dashes included) the length is
 * the larger, so a chunk is cut exactly where the character rule alone cut it;
 * text that tokenizes densely (non-Latin scripts, figures and tables, code,
 * symbols, emoji) measures more
 * than its length and is split sooner, so it stays inside the embedding
 * model's token window (#699: a 23,427-character chunk inside the character
 * budget failed with "maximum context length is 8192 tokens").
 */
export function chunkMeasure(text: string): number {
  return Math.max(text.length, approximateTokenCount(text) * UNITS_PER_TOKEN)
}

/**
 * Whether the renderer would split this stored chunk's text today. The
 * render/embed reconcile asks this of a chunk that failed on a provider's
 * token limit, and re-renders its chat only when the answer is yes, so a chunk
 * the renderer cannot improve on is not re-rendered on every start.
 */
export function exceedsChunkBudget(content: string): boolean {
  return chunkMeasure(content) > CHUNK_CHAR_BUDGET
}
