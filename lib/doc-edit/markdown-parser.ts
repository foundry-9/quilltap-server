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

/** A write was refused because the file's frontmatter is there and cannot be read. Nothing was changed. */
export class FrontmatterUnreadableError extends Error {
  readonly problem: string;
  /** The line of the file, counted from 1, when it is known. */
  readonly line: number | null;

  constructor(read: BrokenFrontmatter) {
    super(
      'The front matter (the block that a `---` line opens at the top of the file) cannot be read. '
      + `${describeBrokenFrontmatter(read)}. Nothing was changed. Correct the block in the text of the file and try again. `
      + 'If it is not meant to hold properties, start the file with another line.',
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

/**
 * Parse all headings from markdown content into a tree with section ranges.
 * Each heading's content range extends to the next heading of same or higher level.
 *
 * Headings inside fenced code blocks (``` or ~~~) are ignored. Windows line ends
 * are read as any other; the offsets are those of the content as given.
 */
export function parseHeadingTree(content: string): HeadingInfo[] {
  const lines = content.split('\n');
  const headings: HeadingInfo[] = [];

  // Track fenced code block state
  let inCodeBlock = false;
  let codeBlockDelimiter = '';

  // Character offset tracking
  let currentOffset = 0;
  const lineOffsets: number[] = [0]; // Start of each line

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Check for code block delimiters (``` or ~~~)
    const tripleBacktick = line.trimStart().startsWith('```');
    const tildeFence = line.trimStart().startsWith('~~~');

    if (tripleBacktick && (!inCodeBlock || codeBlockDelimiter === '```')) {
      inCodeBlock = !inCodeBlock;
      codeBlockDelimiter = inCodeBlock ? '```' : '';
    } else if (tildeFence && (!inCodeBlock || codeBlockDelimiter === '~~~')) {
      inCodeBlock = !inCodeBlock;
      codeBlockDelimiter = inCodeBlock ? '~~~' : '';
    }

    // Only parse headings outside code blocks
    if (!inCodeBlock) {
      const match = withoutCarriageReturn(line).match(/^(#{1,6})\s+(.+)$/);
      if (match) {
        const level = match[1].length;
        const text = match[2].trim();

        headings.push({
          text,
          level,
          line: i,
          offset: currentOffset,
          contentStart: currentOffset + line.length + 1, // +1 for newline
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
    let nextHeadingOffset = currentOffset; // Default to EOF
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
 * Find a specific heading section by text and optional level.
 * Returns the heading info if found, or throws with available headings for error messages.
 *
 * Matching is case-insensitive and ignores leading/trailing whitespace.
 * If multiple headings match the text, the level parameter disambiguates.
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

  if (textMatches.length === 0) {
    const availableHeadings = headings.map((h) => `- Level ${h.level}: "${h.text}"`).join('\n');
    const message = `Heading "${headingText}" not found. Available headings:\n${availableHeadings}`;
    logger.error(message);
    throw new Error(message);
  }

  // If level is specified, filter further
  if (level !== undefined) {
    const levelMatches = textMatches.filter((h) => h.level === level);
    if (levelMatches.length === 0) {
      const availableForText = textMatches.map((h) => `- Level ${h.level}`).join('\n');
      const message = `Heading "${headingText}" found, but not at level ${level}. Found at:\n${availableForText}`;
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
 * Replace all content under a heading.
 * If preserveSubheadings is true, only replaces content before the first subheading.
 * The new content takes the file's line ends.
 */
export function replaceHeadingContent(
  content: string,
  heading: HeadingInfo,
  newContent: string,
  preserveSubheadings: boolean = true
): string {
  const replacement = withLineEndsOf(content, newContent);
  if (!preserveSubheadings) {
    // Simple case: replace everything from contentStart to contentEnd
    return content.substring(0, heading.contentStart) + replacement + content.substring(heading.contentEnd);
  }

  // Find first subheading (higher level number = deeper nesting) within this heading's section
  const headings = parseHeadingTree(content);
  let firstSubheadingOffset = heading.contentEnd; // Default to section end

  for (const other of headings) {
    if (
      other.level > heading.level &&
      other.offset >= heading.contentStart &&
      other.offset < heading.contentEnd
    ) {
      firstSubheadingOffset = other.offset;
      break; // Take the first one found
    }
  }

  // Replace only content before the first subheading
  return (
    content.substring(0, heading.contentStart) +
    replacement +
    content.substring(firstSubheadingOffset)
  );
}
