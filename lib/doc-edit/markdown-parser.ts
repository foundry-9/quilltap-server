/**
 * Lightweight Markdown Parser
 *
 * Purpose-built parser for heading trees and YAML frontmatter.
 * Provides the structural parsing needed by Tier 2 editing tools
 * (read_heading, update_heading, read_frontmatter, update_frontmatter).
 *
 * NOT a full AST parser — just heading + frontmatter extraction.
 *
 * @module doc-edit/markdown-parser
 */

import YAML from 'yaml';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { DomainError } from '@/lib/domain-error';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('DocEdit:MarkdownParser');

// --- Frontmatter ---

export interface ParsedFrontmatter {
  /** Parsed YAML data, or null if no frontmatter block */
  data: Record<string, unknown> | null;
  /** Line index where the body content starts (after closing ---) */
  bodyStartLine: number;
  /** Character offset where the body content starts */
  bodyStartOffset: number;
}

/** What a file saved on Windows may start with; no part of its text. */
const BYTE_ORDER_MARK = '\uFEFF';

/** A frontmatter block's opening line, after any byte order mark, with either kind of line end. */
const FRONTMATTER_OPENING = /^\uFEFF?---(\r?\n)/;

/** Whether a text may have a frontmatter block, from its first line alone. */
export const opensWithFrontmatter = (content: string): boolean => FRONTMATTER_OPENING.test(content);

/** A line without the `\r` that a Windows line end leaves on it. */
export const withoutCarriageReturn = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line);

/** The byte order mark a file starts with, or `''`. */
export const byteOrderMarkOf = (content: string): string => (content.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK : '');

/** A text as part of a file: with Windows line ends when the file's first line has one, else as given. */
const withLineEndsOf = (content: string, text: string): string =>
  (/^[^\n]*\r\n/.test(content) ? text.replace(/\r?\n/g, '\r\n') : text);

/**
 * A frontmatter block written with `\n`, as the start of the file it is for: after
 * the file's byte order mark, and with the line ends of the file's first line.
 */
export function frontmatterAsIn(content: string, block: string): string {
  return byteOrderMarkOf(content) + withLineEndsOf(content, block);
}

/** What is at the start of a text: no block, one that can be read, or one that is there and cannot be. */
export type FrontmatterRead =
  | { kind: 'none' }
  /** An opening line and no closing one, so nothing says where the body starts. */
  | { kind: 'unclosed' }
  /** A block that is no set of properties. `line` is the line of the file, counted from 1, when it is known. */
  | { kind: 'unreadable'; problem: string; line: number | null; bodyStartLine: number; bodyStartOffset: number }
  | { kind: 'block'; data: Record<string, unknown>; bodyStartLine: number; bodyStartOffset: number };

/** What a YAML error says, without the place in the block and the excerpt it adds, and the line of the file it is on. */
function yamlProblem(error: unknown): { problem: string; line: number | null } {
  const problem = getErrorMessage(error).split('\n')[0].replace(/ at line \d+, column \d+:?\s*$/, '');
  const at = error instanceof YAML.YAMLParseError ? error.linePos?.[0]?.line : undefined;
  // The block's first line is the file's second.
  return { problem, line: at === undefined ? null : at + 1 };
}

/**
 * Read the YAML frontmatter of file content. It must start at the very beginning
 * of the file with `---`. A byte order mark before it and Windows line ends are
 * read as any text editor reads them; the offsets answered are those of the
 * content as given.
 *
 * A block that cannot be read is never "no properties": whoever writes, deletes
 * or decides by the answer stops at `unreadable` and `unclosed`.
 */
export function readFrontmatter(content: string): FrontmatterRead {
  if (!opensWithFrontmatter(content)) return { kind: 'none' };

  // The closing --- is on its own line.
  const lines = content.split('\n');
  const closingIndex = lines.findIndex((line, index) => index > 0 && withoutCarriageReturn(line) === '---');
  if (closingIndex === -1) return { kind: 'unclosed' };

  const bodyStartLine = closingIndex + 1;
  const bodyStartOffset = lines.slice(0, closingIndex + 1).join('\n').length + 1; // +1 for the final newline
  const unreadable = (problem: string, line: number | null): FrontmatterRead =>
    ({ kind: 'unreadable', problem, line, bodyStartLine, bodyStartOffset });

  let data: unknown;
  try {
    data = YAML.parse(lines.slice(1, closingIndex).map(withoutCarriageReturn).join('\n'));
  } catch (error) {
    const { problem, line } = yamlProblem(error);
    return unreadable(problem, line);
  }
  // An empty block is valid; a list, or a line of prose, is not a set of properties.
  if (data === null) return { kind: 'block', data: {}, bodyStartLine, bodyStartOffset };
  if (typeof data !== 'object' || Array.isArray(data)) {
    return unreadable('It holds text or a list where `name: value` lines belong', 2);
  }
  return { kind: 'block', data: data as Record<string, unknown>, bodyStartLine, bodyStartOffset };
}

/** A block that {@link readFrontmatter} found and could not read. */
export type BrokenFrontmatter = Extract<FrontmatterRead, { kind: 'unclosed' | 'unreadable' }>;

/** Whether a block is there and cannot be read. */
export const isBrokenFrontmatter = (read: FrontmatterRead): read is BrokenFrontmatter =>
  read.kind === 'unclosed' || read.kind === 'unreadable';

const problemOf = (read: BrokenFrontmatter): { problem: string; line: number | null } =>
  (read.kind === 'unreadable'
    ? { problem: read.problem, line: read.line }
    : { problem: 'It has an opening `---` line and no closing one', line: null });

/** What is wrong with a block that cannot be read, and on which line of the file. */
export function describeBrokenFrontmatter(read: BrokenFrontmatter): string {
  const { problem, line } = problemOf(read);
  return line === null ? problem : `${problem} (line ${line})`;
}

/** A write was refused because the file's frontmatter is there and cannot be read. Nothing was changed. A 409. */
export class FrontmatterUnreadableError extends DomainError {
  readonly problem: string;
  /** The line of the file, counted from 1, when it is known. */
  readonly line: number | null;

  constructor(read: BrokenFrontmatter) {
    super(
      'The front matter (the block that a `---` line opens at the top of the file) cannot be read. '
      + `${describeBrokenFrontmatter(read)}. Nothing was changed. Correct the block in the text of the file and try again. `
      + 'If it is not meant to hold properties, start the file with another line.',
      { status: 409, code: null },
    );
    this.name = 'FrontmatterUnreadableError';
    ({ problem: this.problem, line: this.line } = problemOf(read));
  }
}

/**
 * The frontmatter of a file that is about to be written over.
 *
 * @throws FrontmatterUnreadableError when a block is there and cannot be read, or never ends.
 */
export function readFrontmatterForWrite(content: string): Exclude<FrontmatterRead, BrokenFrontmatter> {
  const read = readFrontmatter(content);
  if (isBrokenFrontmatter(read)) {
    logger.debug('Refused to write over frontmatter that cannot be read', { kind: read.kind, problem: describeBrokenFrontmatter(read) });
    throw new FrontmatterUnreadableError(read);
  }
  return read;
}

/**
 * {@link readFrontmatter} with one answer, `data: null`, for no block and for one
 * that cannot be read. For readers that only show text; new code asks
 * `readFrontmatter`.
 */
export function parseFrontmatter(content: string): ParsedFrontmatter {
  const read = readFrontmatter(content);
  if (isBrokenFrontmatter(read)) logger.warn('Frontmatter cannot be read', { problem: describeBrokenFrontmatter(read) });
  if (read.kind === 'none' || read.kind === 'unclosed') return { data: null, bodyStartLine: 0, bodyStartOffset: 0 };
  return {
    data: read.kind === 'block' ? read.data : null,
    bodyStartLine: read.bodyStartLine,
    bodyStartOffset: read.bodyStartOffset,
  };
}

/**
 * Serialize a data object to YAML frontmatter string (with --- delimiters).
 */
export function serializeFrontmatter(data: Record<string, unknown>): string {
  const yamlContent = YAML.stringify(data);
  return `---\n${yamlContent}---\n`;
}

/**
 * Update frontmatter in file content. Merges updates with existing frontmatter,
 * or creates a frontmatter block if none exists. The block written has the line
 * ends of the one it replaces (or of the file's first line), and a byte order mark
 * stays at the start of the file.
 *
 * A block that is there and cannot be read is refused, with `replaceAll` too:
 * what looks like a block may be prose between two rules, and nobody who asked to
 * change the properties asked to delete it.
 *
 * @param content - Full file content
 * @param updates - Key-value pairs to set (null value deletes a key)
 * @param replaceAll - If true, replace entire frontmatter instead of merging
 * @returns Updated file content
 * @throws FrontmatterUnreadableError when a block is there and cannot be read, or never ends. Nothing is changed.
 */
export function updateFrontmatterInContent(
  content: string,
  updates: Record<string, unknown>,
  replaceAll: boolean = false
): string {
  const current = readFrontmatterForWrite(content);

  // Determine new frontmatter data
  let newData: Record<string, unknown>;
  if (replaceAll) {
    newData = updates;
  } else {
    // Merge with existing data
    newData = current.kind === 'block' ? { ...current.data } : {};
    for (const [key, value] of Object.entries(updates)) {
      if (value === null) {
        delete newData[key];
      } else {
        newData[key] = value;
      }
    }
  }

  // Serialize new frontmatter
  const newFrontmatter = frontmatterAsIn(content, serializeFrontmatter(newData));

  // Extract body content
  const bodyContent = content.substring(current.kind === 'block' ? current.bodyStartOffset : byteOrderMarkOf(content).length);

  return newFrontmatter + bodyContent;
}

// --- Headings ---

export interface HeadingInfo {
  /** Heading text without # markers */
  text: string;
  /** Heading level (1-6) */
  level: number;
  /** Line number where heading appears (0-based) */
  line: number;
  /** Character offset in full content where heading line starts */
  offset: number;
  /** Character offset where heading content starts (after the heading line itself) */
  contentStart: number;
  /** Character offset where heading section ends (start of next same/higher-level heading, or EOF) */
  contentEnd: number;
}

/** A line that opens a code fence. What follows backticks holds no backtick, or the line is a code span. */
const OPENING_FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})/;

/** Whether a line ends a code fence: the same character, at least as many of them, and nothing after. */
const closesFence = (line: string, fence: string): boolean => {
  const text = line.trim();
  return text.length >= fence.length && text === fence[0].repeat(text.length);
};

/**
 * Parse all headings from markdown content into a tree with section ranges.
 * Each heading's content range extends to the next heading of same or higher level.
 *
 * A frontmatter block has no headings, whether it can be read or not: a `#` line
 * in it is a comment. Headings inside fenced code blocks (``` or ~~~) are ignored.
 * Windows line ends are read as any other, and a byte order mark is no part of the
 * first line; the offsets are those of the content as given, and none is past its end.
 *
 * The one answer to "is this line a heading": the heading tools and the chunker
 * (`lib/mount-index/chunker.ts`), which names the section of a search result, both ask it.
 */
export function parseHeadingTree(content: string): HeadingInfo[] {
  const lines = content.split('\n');
  const headings: HeadingInfo[] = [];

  const frontmatter = readFrontmatter(content);
  const { bodyStartLine, bodyStartOffset } = 'bodyStartLine' in frontmatter
    ? frontmatter
    : { bodyStartLine: 0, bodyStartOffset: 0 };

  // The characters that opened the code fence a line is in, or null outside one
  let openFence: string | null = null;

  // Character offset of the line being read
  let currentOffset = bodyStartOffset;

  for (let i = bodyStartLine; i < lines.length; i++) {
    const line = lines[i];
    // What is read of the line. The offsets count `line`, which is as given.
    const text = withoutCarriageReturn(i === 0 ? line.slice(byteOrderMarkOf(line).length) : line);

    if (openFence !== null) {
      if (closesFence(text, openFence)) openFence = null;
    } else {
      openFence = OPENING_FENCE.exec(text)?.[1] ?? null;
    }

    // Only parse headings outside code blocks
    if (openFence === null) {
      const match = text.match(/^(#{1,6})\s+(.+)$/);
      if (match) {
        headings.push({
          text: match[2].trim(),
          level: match[1].length,
          line: i,
          offset: currentOffset,
          contentStart: Math.min(currentOffset + line.length + 1, content.length), // +1 for newline, if there is one
          contentEnd: -1, // Will be computed next
        });
      }
    }

    // Update offset for next line
    currentOffset += line.length + 1; // +1 for newline character
  }

  // Compute contentEnd for each heading
  for (let i = 0; i < headings.length; i++) {
    const heading = headings[i];

    // Find next heading with same or higher level (lower level number)
    let nextHeadingOffset = content.length; // Default to EOF
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j].level <= heading.level) {
        nextHeadingOffset = headings[j].offset;
        break;
      }
    }

    heading.contentEnd = nextHeadingOffset;
  }

  return headings;
}

/**
 * What to say when a line of the file's first block reads as the heading that was
 * asked for, or null when none does. {@link parseHeadingTree} gives such a block no
 * headings, so without this the heading is "not found" in a page where it can be seen.
 */
function headingInsideFirstBlock(content: string, read: FrontmatterRead, normalizedSearch: string, level?: number): string | null {
  if (read.kind !== 'block' && read.kind !== 'unreadable') return null;
  // The block without its opening line, read as a text of its own.
  const inside = parseHeadingTree(content.slice(content.indexOf('\n') + 1, read.bodyStartOffset));
  const found = inside.some((h) => h.text.toLowerCase().trim() === normalizedSearch && (level === undefined || h.level === level));
  if (!found) return null;
  const why = read.kind === 'unreadable' ? ` It cannot be read as properties: ${describeBrokenFrontmatter(read)}.` : '';
  return 'A line with this text is inside the block that is read as front matter: everything between the `---` line at the top '
    + `of the file and the next \`---\` line.${why} If it is meant to be a heading, put another line above the first \`---\` line.`;
}

/**
 * Find a specific heading section by text and optional level.
 * Returns the heading info if found, or throws with available headings for error messages.
 *
 * Matching is case-insensitive and ignores leading/trailing whitespace.
 * If multiple headings match the text, the level parameter disambiguates.
 *
 * A match inside a first block that cannot be read is refused even when a later
 * section has the name: such a block may be prose between two rules, and nobody can
 * tell which of the two was meant. In front matter that can be read the line may be
 * a comment, so a later section is answered, and the line is only spoken of when
 * there is none.
 */
export function findHeadingSection(
  content: string,
  headingText: string,
  level?: number
): HeadingInfo {
  const headings = parseHeadingTree(content);
  const normalizedSearch = headingText.toLowerCase().trim();

  // Filter by text match
  const textMatches = headings.filter((h) => h.text.toLowerCase().trim() === normalizedSearch);

  const frontmatter = readFrontmatter(content);
  const insideFirstBlock = headingInsideFirstBlock(content, frontmatter, normalizedSearch, level);
  if (insideFirstBlock) {
    logger.debug('The heading asked for is also a line of the first block', {
      block: frontmatter.kind, level, laterMatches: textMatches.length,
    });
    if (frontmatter.kind === 'unreadable') throw new Error(`Heading "${headingText}" cannot be used. ${insideFirstBlock}`);
  }
  const besides = insideFirstBlock ? `\n${insideFirstBlock}` : '';

  if (textMatches.length === 0) {
    const availableHeadings = headings.map((h) => `- Level ${h.level}: "${h.text}"`).join('\n');
    const message = `Heading "${headingText}" not found. Available headings:\n${availableHeadings}${besides}`;
    logger.error(message);
    throw new Error(message);
  }

  // If level is specified, filter further
  if (level !== undefined) {
    const levelMatches = textMatches.filter((h) => h.level === level);
    if (levelMatches.length === 0) {
      const availableForText = textMatches.map((h) => `- Level ${h.level}`).join('\n');
      const message = `Heading "${headingText}" found, but not at level ${level}. Found at:\n${availableForText}${besides}`;
      logger.error(message);
      throw new Error(message);
    }
    if (levelMatches.length === 1) {
      return levelMatches[0];
    }
    // Multiple matches at same level - ambiguous
    const message = `Multiple headings "${headingText}" at level ${level} found. Please specify level more precisely.`;
    logger.error(message);
    throw new Error(message);
  }

  // No level specified
  if (textMatches.length === 1) {
    return textMatches[0];
  }

  // Multiple matches without level specified
  const levels = textMatches.map((h) => h.level).join(', ');
  const message = `Multiple headings "${headingText}" found at levels: ${levels}. Please specify level to disambiguate.`;
  logger.error(message);
  throw new Error(message);
}

/**
 * Read all content under a heading (from after the heading line to contentEnd).
 */
export function readHeadingContent(content: string, heading: HeadingInfo): string {
  return content.substring(heading.contentStart, heading.contentEnd);
}

/**
 * The text of a file with `text` put between two parts of it, on lines of its own.
 * The text takes the file's line ends. One is added before it when the part before
 * does not end its last line, and one after it when something follows and the text
 * does not end its own. Empty text adds nothing.
 *
 * `offset` is where the text starts in the answer, after a line end added before it.
 */
export function withTextOnLinesOfItsOwn(
  content: string,
  before: string,
  text: string,
  after: string,
): { content: string; offset: number } {
  if (text === '') return { content: before + after, offset: before.length };
  const lineEnd = withLineEndsOf(content, '\n');
  const startsLine = before.length === byteOrderMarkOf(before).length || before.endsWith('\n');
  const lineEndBefore = startsLine ? '' : lineEnd;
  const lineEndAfter = after === '' || text.endsWith('\n') ? '' : lineEnd;
  if (lineEndBefore || lineEndAfter) {
    logger.debug('Added a line end to keep new text on lines of its own', {
      offset: before.length, before: lineEndBefore !== '', after: lineEndAfter !== '',
    });
  }
  return {
    content: before + lineEndBefore + withLineEndsOf(content, text) + lineEndAfter + after,
    offset: before.length + lineEndBefore.length,
  };
}

/**
 * The text of a file with `text` added at its start or its end, on lines of its own
 * ({@link withTextOnLinesOfItsOwn}); text for the end that begins with a line end has
 * already brought the one it needs.
 *
 * The start is after a byte order mark. With `hasFrontmatter` (a Markdown file) it is
 * also below a front matter block that holds properties: a line above the block would
 * make ordinary text of them. A block with none, or one that cannot be read, may be
 * prose between two rules, and the text goes above it.
 */
export function insertAtEdge(
  content: string,
  text: string,
  edge: 'start' | 'end',
  options: { hasFrontmatter: boolean },
): { content: string; offset: number; belowFrontmatter: boolean } {
  if (edge === 'end') {
    const added = /^\r?\n/.test(text)
      ? { content: content + withLineEndsOf(content, text), offset: content.length }
      : withTextOnLinesOfItsOwn(content, content, text, '');
    return { ...added, belowFrontmatter: false };
  }
  const read: FrontmatterRead = options.hasFrontmatter ? readFrontmatter(content) : { kind: 'none' };
  const belowFrontmatter = read.kind === 'block' && Object.keys(read.data).length > 0;
  const at = belowFrontmatter ? Math.min(read.bodyStartOffset, content.length) : byteOrderMarkOf(content).length;
  return { ...withTextOnLinesOfItsOwn(content, content.slice(0, at), text, content.slice(at)), belowFrontmatter };
}

/**
 * Replace all content under a heading.
 * If preserveSubheadings is true, only replaces content before the first subheading.
 * The new content takes the file's line ends, and is put on lines of its own: a
 * line end is added after a heading that ends the file without one, and after new
 * content that would otherwise run into the heading that follows. Empty content
 * clears the section and adds nothing.
 */
export function replaceHeadingContent(
  content: string,
  heading: HeadingInfo,
  newContent: string,
  preserveSubheadings: boolean = true
): string {
  // Everything under the heading is replaced, or what is before its first subheading (deeper level).
  const firstSubheading = preserveSubheadings
    ? parseHeadingTree(content).find((other) =>
      other.level > heading.level && other.offset >= heading.contentStart && other.offset < heading.contentEnd)
    : undefined;

  const before = content.substring(0, heading.contentStart);
  const after = content.substring(firstSubheading?.offset ?? heading.contentEnd);
  return withTextOnLinesOfItsOwn(content, before, newContent, after).content;
}
