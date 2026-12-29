import { createServiceLogger } from '@/lib/logging/create-logger';
import { isDiagramFilePath } from '@/lib/markdown/diagrams';
import { parseHeadingTree } from '@/lib/doc-edit/markdown-parser';

const logger = createServiceLogger('MountIndex:Chunker');

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ChunkResult {
  /** The text content of this chunk (may include overlap from previous chunk). */
  content: string;
  /** Estimated token count for this chunk. */
  tokenCount: number;
  /** Zero-based index of this chunk within the document. */
  chunkIndex: number;
  /** The most recent markdown heading above this chunk, or null if none. */
  headingContext: string | null;
}

export interface ChunkOptions {
  /** Minimum target tokens per chunk (default 800). */
  targetMinTokens?: number;
  /** Maximum target tokens per chunk (default 1200). */
  targetMaxTokens?: number;
  /** Tokens of overlap carried from one chunk to the next (default 200). */
  overlapTokens?: number;
}

// ---------------------------------------------------------------------------
// Token estimation
// ---------------------------------------------------------------------------

const CHARS_PER_TOKEN = 4;

/** Rough token estimate: 1 token ~ 4 characters. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** A part of a text, and the character offsets in that text where it starts and ends. */
interface Piece {
  text: string;
  start: number;
  end: number;
}

/** What is between the matches of a separator (a global pattern), empty parts left out. */
function splitWithOffsets(text: string, separator: RegExp): Piece[] {
  const pieces: Piece[] = [];
  const add = (start: number, end: number) => {
    if (end > start) pieces.push({ text: text.slice(start, end), start, end });
  };
  let start = 0;
  for (const match of text.matchAll(separator)) {
    add(start, match.index);
    start = match.index + match[0].length;
  }
  add(start, text.length);
  return pieces;
}

/** Paragraphs: what blank lines separate. */
const PARAGRAPH_BREAK = /\n{2,}/g;
/** Sentence-ending punctuation (`.` `?` `!`) followed by whitespace. */
const SENTENCE_BREAK = /(?<=[.?!])\s+/g;
/** Word boundaries, when sentence splitting is still too coarse. */
const WORD_BREAK = /\s+/g;

/**
 * Break a single oversized paragraph into pieces that each fit within
 * `maxChars` characters.  Tries sentence boundaries first, then word
 * boundaries, and as a last resort hard-splits by character count.
 */
function breakOversizedBlock(text: string, maxChars: number): Piece[] {
  if (text.length <= maxChars) {
    return [{ text, start: 0, end: text.length }];
  }

  // Try sentence-level splitting first
  const sentences = splitWithOffsets(text, SENTENCE_BREAK);
  if (sentences.length > 1) {
    return assemblePieces(sentences, maxChars);
  }

  // Fall back to word-level splitting
  const words = splitWithOffsets(text, WORD_BREAK);
  if (words.length > 1) {
    return assemblePieces(words, maxChars);
  }

  // Absolute fallback: hard split by character count
  const pieces: Piece[] = [];
  for (let i = 0; i < text.length; i += maxChars) {
    pieces.push({ text: text.slice(i, i + maxChars), start: i, end: Math.min(i + maxChars, text.length) });
  }
  return pieces;
}

/**
 * Greedily assemble an array of small pieces into blocks that stay under
 * `maxChars`.  A block runs from the start of its first piece to the
 * end of its last.
 */
function assemblePieces(pieces: Piece[], maxChars: number): Piece[] {
  const blocks: Piece[] = [];
  let current: Piece | null = null;

  for (const piece of pieces) {
    if (current === null) {
      current = piece;
      continue;
    }
    const candidate: string = current.text + ' ' + piece.text;
    if (candidate.length > maxChars) {
      blocks.push(current);
      current = piece;
    } else {
      current = { text: candidate, start: current.start, end: piece.end };
    }
  }
  if (current !== null) {
    blocks.push(current);
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// Main chunking function
// ---------------------------------------------------------------------------

/**
 * Split a plain-text document into overlapping chunks suitable for embedding.
 *
 * The algorithm:
 * 1. Split input into paragraphs (double-newline boundaries).
 * 2. Track the most recent Markdown heading.  What is a heading is the answer
 *    of the one parser, `parseHeadingTree`: a `#` line in a code block or in
 *    front matter is a comment.
 * 3. Greedily accumulate paragraphs until `targetMaxTokens` is approached.
 * 4. Oversized single paragraphs are broken at sentence then word boundaries.
 *    Each part keeps the heading above it: a text with Windows line ends has no
 *    `\n\n`, so all of it is one such paragraph.
 * 5. Each successive chunk is prefixed with the last `overlapTokens` worth of
 *    text from the previous chunk for context continuity.
 */
export function chunkDocument(text: string, options?: ChunkOptions): ChunkResult[] {
  const targetMinTokens = options?.targetMinTokens ?? 800;
  const targetMaxTokens = options?.targetMaxTokens ?? 1200;
  const overlapTokens = options?.overlapTokens ?? 200;

  const maxChars = targetMaxTokens * CHARS_PER_TOKEN;
  const overlapChars = overlapTokens * CHARS_PER_TOKEN;

  // Handle empty / whitespace-only input
  if (!text || text.trim().length === 0) {
    return [];
  }

  const headings = parseHeadingTree(text);

  // Small document that fits in a single chunk
  if (estimateTokens(text) <= targetMaxTokens) {
    const trimmed = text.trim();
    return [
      {
        content: trimmed,
        tokenCount: estimateTokens(trimmed),
        chunkIndex: 0,
        headingContext: headings.at(-1)?.text ?? null,
      },
    ];
  }

  // Greedy accumulation
  const chunks: ChunkResult[] = [];
  let currentContent = '';
  let chunkHeading: string | null = null; // heading assigned to the chunk being built

  // The last heading that starts at or before an offset, which never goes back
  let passedHeadings = 0;
  const headingAt = (offset: number): string | null => {
    while (passedHeadings < headings.length && headings[passedHeadings].offset <= offset) passedHeadings++;
    return passedHeadings === 0 ? null : headings[passedHeadings - 1].text;
  };

  for (const para of splitWithOffsets(text, PARAGRAPH_BREAK)) {
    const trimmedPara = para.text.trim();
    if (trimmedPara.length === 0) {
      continue;
    }
    const paraStart = para.start + para.text.indexOf(trimmedPara);

    // If this single paragraph is oversized, break it up
    const oversized = trimmedPara.length > maxChars;
    const blocks = oversized
      ? breakOversizedBlock(trimmedPara, maxChars)
      : [{ text: trimmedPara, start: 0, end: trimmedPara.length }];

    for (const { text: block, start, end } of blocks) {
      // A whole paragraph may hold its own heading, on a line above its text.
      // A part of one is under the heading it starts with or comes after; with
      // none above it, the first heading it holds.
      const currentHeading = oversized
        ? headingAt(paraStart + start) ?? (headings.length > 0 && headings[0].offset < paraStart + end ? headings[0].text : null)
        : headingAt(paraStart + end);

      const candidate =
        currentContent.length === 0 ? block : currentContent + '\n\n' + block;

      if (candidate.length > maxChars && currentContent.length > 0) {
        // Flush current chunk
        flushChunk(currentContent, chunkHeading);
        // Start new chunk with overlap prefix
        const overlap = extractOverlap(currentContent, overlapChars);
        currentContent = overlap.length > 0 ? overlap + '\n\n' + block : block;
        chunkHeading = currentHeading;
      } else {
        currentContent = candidate;
        if (chunkHeading === null) {
          chunkHeading = currentHeading;
        }
      }
    }
  }

  // Flush remaining content
  if (currentContent.trim().length > 0) {
    flushChunk(currentContent, chunkHeading);
  }

  logger.debug('Chunked a text', { length: text.length, chunks: chunks.length, headings: headings.length });
  return chunks;

  // -----------------------------------------------------------------------
  // Inner helpers that close over `chunks`
  // -----------------------------------------------------------------------

  function flushChunk(content: string, heading: string | null) {
    const trimmed = content.trim();
    if (trimmed.length === 0) return;
    chunks.push({
      content: trimmed,
      tokenCount: estimateTokens(trimmed),
      chunkIndex: chunks.length,
      headingContext: heading,
    });
  }

  function extractOverlap(content: string, chars: number): string {
    if (chars <= 0 || content.length === 0) return '';
    if (content.length <= chars) return content;
    // Take the last `chars` characters, then trim to a word boundary
    const tail = content.slice(-chars);
    const firstSpace = tail.indexOf(' ');
    if (firstSpace > 0 && firstSpace < tail.length - 1) {
      return tail.slice(firstSpace + 1);
    }
    return tail;
  }
}

/**
 * The chunks a store file is indexed with: its text chunked, except a diagram
 * file (`.svg`, `.mmd`, `.dot`, …; `isDiagramFilePath`), which keeps none. A
 * diagram's source is markup, not knowledge: it is never embedded, and search
 * and a character's context would only be handed tags and coordinates. It is
 * still a document — `doc_grep` reads its text, and the doc tools edit it
 * (#768). Both indexers (the scanner and the database-store re-chunk) ask
 * here, so a diagram keeps no chunks in either kind of store.
 */
export function chunkStoreFile(relativePath: string, text: string): ChunkResult[] {
  if (isDiagramFilePath(relativePath)) {
    logger.debug('Not chunking a diagram file', { relativePath, length: text.length });
    return [];
  }
  return chunkDocument(text);
}
