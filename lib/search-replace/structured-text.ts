/**
 * Rewriting the text of a document without breaking what it is.
 *
 * A blind replace over a file's bytes is safe for prose and unsafe for
 * structure: `name: Bob` becomes invalid YAML when "Bob" turns into
 * "Bob: the Builder", a JSON key called `title` is renamed along with every
 * mention of a book title, and a word that happens to be four hexadecimal
 * letters rewrites the middle of somebody's id. So a document is rewritten by
 * kind:
 *
 *  - **Markdown**: the body is replaced as plain text; YAML front matter is
 *    parsed and only its string *values* are replaced, never a key, and never
 *    the value of a key the code reads as structure rather than prose
 *    ({@link STRUCTURAL_FRONT_MATTER_KEYS}). Comments and layout in the block
 *    are kept.
 *  - **JSON** and **JSON lines**: parsed, string values replaced, written back
 *    with the file's own indentation.
 *  - **Anything else**: plain text.
 *
 * In every kind a value that is a UUID is left alone: it names a record.
 *
 * Pure apart from the front-matter parser's logger; no I/O.
 *
 * @module search-replace/structured-text
 */

import YAML, { isScalar, visit } from 'yaml';
import { byteOrderMarkOf, frontmatterAsIn, parseFrontmatter, withoutCarriageReturn } from '@/lib/doc-edit/markdown-parser';
import type { MatchExcerpt, TextMatcher } from './text-matcher';

export type DocumentTextKind = 'markdown' | 'json' | 'json-lines' | 'text';

/** How a document's text is rewritten, by its file name. */
export function documentTextKind(relativePath: string): DocumentTextKind {
  const lower = relativePath.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) return 'json-lines';
  return 'text';
}

export type DocumentRewrite =
  | {
      ok: true;
      /** The rewritten text; the input itself when `count` is 0. */
      text: string;
      /** Occurrences replaced. */
      count: number;
      excerpts: MatchExcerpt[];
      /**
       * The document's front matter holds the term but could not be read as
       * YAML, so it was left as it was. The body was still rewritten.
       */
      frontMatterSkipped: boolean;
    }
  /** The term is in the file, but the file does not parse as what its name says it is. */
  | { ok: false; reason: 'unparseable' };

const UUID_VALUE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Front-matter keys whose values the code matches against a fixed vocabulary
 * or another file's name, so a replace would break the record instead of
 * rewording it: a wardrobe item's `types` (`top`, `bottom`, …) and
 * `componentItems` (slugs of other items), an inventory item's `kind`, any
 * `id`. Whatever sits under one of these is left alone, at any depth.
 */
export const STRUCTURAL_FRONT_MATTER_KEYS: ReadonlySet<string> = new Set(['id', 'types', 'kind', 'componentItems']);

/** Running totals for one document. */
interface Tally {
  count: number;
  excerpts: MatchExcerpt[];
  excerptLimit: number;
}

/** Replace inside one string value, unless the value is an identifier. */
function rewriteValue(value: string, matcher: TextMatcher, tally: Tally): string {
  if (UUID_VALUE.test(value)) return value;
  const { text, count } = matcher.replace(value);
  if (count === 0) return value;
  if (tally.excerpts.length < tally.excerptLimit) {
    tally.excerpts.push(...matcher.excerpts(value, tally.excerptLimit - tally.excerpts.length));
  }
  tally.count += count;
  return text;
}

/** Map every string value in a parsed JSON tree; keys are never touched. */
function mapJsonStrings(node: unknown, map: (value: string) => string): unknown {
  if (typeof node === 'string') return map(node);
  if (Array.isArray(node)) return node.map((item) => mapJsonStrings(item, map));
  if (node !== null && typeof node === 'object') {
    // No prototype: on a plain `{}` a `__proto__` key would set the prototype
    // and vanish from the written file.
    const out: Record<string, unknown> = Object.create(null);
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      out[key] = mapJsonStrings(value, map);
    }
    return out;
  }
  return node;
}

/** The indentation a JSON file was written with (default two spaces; none for a one-line file). */
function jsonIndentOf(text: string): string | number | undefined {
  // A newline that only ends the file does not make it a pretty-printed one.
  if (!text.trimEnd().includes('\n')) return undefined;
  const indented = /^[ \t]+(?=\S)/m.exec(text);
  return indented ? indented[0] : 2;
}

/** Null when the text is not valid JSON. */
function rewriteJson(text: string, matcher: TextMatcher, tally: Tally): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const before = tally.count;
  const mapped = mapJsonStrings(parsed, (value) => rewriteValue(value, matcher, tally));
  if (tally.count === before) return text;
  const trailingNewline = /\r?\n$/.exec(text)?.[0] ?? '';
  return JSON.stringify(mapped, null, jsonIndentOf(text)) + trailingNewline;
}

/** Null when a line that holds the term is not valid JSON. */
function rewriteJsonLines(text: string, matcher: TextMatcher, tally: Tally): string | null {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const carriageReturn = line.endsWith('\r') ? '\r' : '';
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      if (matcher.count(line) > 0) return null;
      continue;
    }
    const before = tally.count;
    const mapped = mapJsonStrings(parsed, (value) => rewriteValue(value, matcher, tally));
    if (tally.count !== before) lines[i] = JSON.stringify(mapped) + carriageReturn;
  }
  return lines.join('\n');
}

/**
 * Rewrite the string values of a front-matter block (`---` … `---`, with
 * whatever follows the closing line's newline excluded). Null when the YAML
 * between the delimiters cannot be read. A byte order mark and Windows line ends
 * are read as `parseFrontmatter` reads them, and kept.
 */
function rewriteFrontMatterBlock(block: string, matcher: TextMatcher, tally: Tally): string | null {
  const lines = block.slice(byteOrderMarkOf(block).length).split('\n').map(withoutCarriageReturn);
  const closing = lines.lastIndexOf('---');
  if (closing <= 0) return null;
  const source = lines.slice(1, closing).join('\n');
  const tail = lines.slice(closing + 1).join('\n');

  const doc = YAML.parseDocument(source);
  if (doc.errors.length > 0) return null;

  const before = tally.count;
  visit(doc, {
    Pair(_key, pair) {
      if (isScalar(pair.key) && STRUCTURAL_FRONT_MATTER_KEYS.has(String(pair.key.value))) return visit.SKIP;
      return undefined;
    },
    Scalar(key, node) {
      if (key === 'key' || typeof node.value !== 'string') return;
      const next = rewriteValue(node.value, matcher, tally);
      if (next !== node.value) node.value = next;
    },
  });
  if (tally.count === before) return block;

  // Write the block back as it was laid out: no folding of a long line the
  // author kept whole, and `[a, b]` kept as `[a, b]` unless they padded it.
  const yaml = doc.toString({
    lineWidth: 0,
    flowCollectionPadding: /[[{] \S/.test(source),
  });
  return frontmatterAsIn(block, `---\n${yaml}${yaml.endsWith('\n') ? '' : '\n'}---${closing + 1 < lines.length ? '\n' : ''}${tail}`);
}

function rewritePlain(text: string, matcher: TextMatcher, tally: Tally): string {
  const { text: replaced, count } = matcher.replace(text);
  if (count === 0) return text;
  if (tally.excerpts.length < tally.excerptLimit) {
    tally.excerpts.push(...matcher.excerpts(text, tally.excerptLimit - tally.excerpts.length));
  }
  tally.count += count;
  return replaced;
}

/**
 * Rewrite one document's text by its kind. `excerptLimit` caps the excerpts
 * gathered for a preview (0 gathers none).
 */
export function rewriteDocumentText(
  relativePath: string,
  text: string,
  matcher: TextMatcher,
  excerptLimit = 0,
): DocumentRewrite {
  const tally: Tally = { count: 0, excerpts: [], excerptLimit };
  const kind = documentTextKind(relativePath);

  if (kind === 'json' || kind === 'json-lines') {
    const rewritten = kind === 'json' ? rewriteJson(text, matcher, tally) : rewriteJsonLines(text, matcher, tally);
    if (rewritten === null) {
      // A file that is not what its name says holds nothing we can place
      // safely. It is only worth reporting when the term is in it.
      return matcher.count(text) > 0
        ? { ok: false, reason: 'unparseable' }
        : { ok: true, text, count: 0, excerpts: [], frontMatterSkipped: false };
    }
    return { ok: true, text: rewritten, count: tally.count, excerpts: tally.excerpts, frontMatterSkipped: false };
  }

  if (kind === 'markdown') {
    const frontMatter = parseFrontmatter(text);
    if (frontMatter.bodyStartOffset > 0) {
      const block = text.slice(0, frontMatter.bodyStartOffset);
      const body = text.slice(frontMatter.bodyStartOffset);
      const rewrittenBlock = rewriteFrontMatterBlock(block, matcher, tally);
      const frontMatterSkipped = rewrittenBlock === null && matcher.count(block) > 0;
      const rewrittenBody = rewritePlain(body, matcher, tally);
      return {
        ok: true,
        text: tally.count === 0 ? text : (rewrittenBlock ?? block) + rewrittenBody,
        count: tally.count,
        excerpts: tally.excerpts,
        frontMatterSkipped,
      };
    }
  }

  const rewritten = rewritePlain(text, matcher, tally);
  return { ok: true, text: rewritten, count: tally.count, excerpts: tally.excerpts, frontMatterSkipped: false };
}
