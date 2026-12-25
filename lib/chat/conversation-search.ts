/**
 * In-conversation search ("find in this chat").
 *
 * The header search bar first looks inside the Salon conversation the operator
 * is looking at, then runs the ordinary global search beneath it. The open
 * Salon publishes a {@link ConversationSearchSource} through the page toolbar
 * context (per tab in the workspace, so it is always the *focused* chat's); the
 * search bar asks it for matches, reveals the one picked, and has it paint the
 * query on screen.
 *
 * The matcher here is pure and client-safe. It reads the messages the Salon
 * already holds — exactly the rows it shows (whisper filtering, the current
 * swipe variant) — so it needs no request and can never find a line the
 * operator could not have scrolled to.
 *
 * @module lib/chat/conversation-search
 */

/** The shortest query either half of the search bar acts on. */
export const CONVERSATION_SEARCH_MIN_QUERY = 2

/** One message of the open conversation that contains the query. */
export interface ConversationMatch {
  messageId: string
  /** Who said it, as the Salon names them; null when unknown. */
  speaker: string | null
  /** True for a Staff announcement (it may be collapsed to a chip on screen). */
  isAnnouncement: boolean
  /** Plain-text excerpt around the first occurrence. */
  snippet: string
  /** Occurrences of the query in this message. */
  occurrences: number
  createdAt: string
}

/**
 * What an open conversation offers the search bar. The object is stable for the
 * life of the chat view; it reads the current transcript each time it is asked.
 */
export interface ConversationSearchSource {
  chatId: string
  /** Matches, newest first, at most `limit` of them; `total` counts them all. */
  search(query: string, limit: number): { matches: ConversationMatch[]; total: number }
  /** Scroll the message into view (top of it), expanding a collapsed announcement. */
  reveal(messageId: string): void
  /** Paint every visible occurrence of `query` in the transcript; null clears. */
  setHighlight(query: string | null): void
}

/** The fields of a Salon message the matcher reads. */
export interface SearchableMessage {
  id: string
  role: string
  content: string
  createdAt: string
  systemSender?: string | null
}

/**
 * Pieces of a text set aside while the marks around them are read: code, escaped
 * characters, HTML tags. Each leaves a numbered token between two Unicode
 * noncharacters, which no message can rightly hold, so nothing done to the rest
 * of the text can touch it.
 */
class SetAside {
  private readonly pieces: string[] = []

  keep(piece: string): string {
    return `\uFDD0${this.pieces.push(piece) - 1}\uFDD1`
  }

  restore(text: string): string {
    return text.replace(/\uFDD0(\d+)\uFDD1/g, (_token, at: string) => this.pieces[Number(at)] ?? '')
  }
}

/** A line that opens a code fence: quote and list marks, the fence, its language. */
const FENCE_OPENING = /^([ \t>]*(?:(?:[-+*]|\d+[.)])[ \t]+)*)(`{3,}(?!.*`)|~{3,})/

/** Set the body of each code fence aside as written; an unclosed one runs to the end. */
function setFencesAside(markdown: string, aside: SetAside): string {
  const out: string[] = []
  let open: { fence: string; quoted: boolean; body: string[] } | null = null
  const close = () => {
    if (open) out.push('', aside.keep(open.body.join('\n')), '')
    open = null
  }
  for (const line of markdown.split('\n')) {
    // A quoted fence ends with its quotation.
    if (open?.quoted && !/^[ \t]*>/.test(line)) close()
    if (open) {
      const bare = line.replace(open.quoted ? /^(?:[ \t]*>)+/ : /^/, '').trim()
      const closes = bare.length >= open.fence.length && bare === open.fence[0].repeat(bare.length)
      if (closes) close()
      else open.body.push(open.quoted ? line.replace(/^(?:[ \t]{0,3}>)+[ \t]?/, '') : line)
      continue
    }
    const opening = FENCE_OPENING.exec(line)
    if (opening) open = { fence: opening[2], quoted: opening[1].includes('>'), body: [] }
    else out.push(line)
  }
  close()
  return out.join('\n')
}

/**
 * Set code spans aside as written (without their backticks), and the punctuation
 * escaped with a backslash. A run of backticks closed by no run of the same
 * length is text and stays.
 */
function setCodeAside(text: string, aside: SetAside): string {
  return text.replace(
    /\\([!-/:-@[-`{-~])|(`+)(?!`)([\s\S]*?[^`])\2(?!`)|`+/g,
    (whole: string, escaped?: string, _ticks?: string, code?: string) => {
      if (escaped !== undefined) return aside.keep(escaped)
      if (code === undefined) return whole
      // One space inside each end is padding, as in `` `x` ``.
      return aside.keep(code.replace(/^\s([\s\S]*\S[\s\S]*)\s$/, '$1'))
    },
  )
}

/** A run of one emphasis mark, and how many of its characters are still unpaired. */
interface MarkRun {
  char: string
  at: number
  length: number
  left: number
  opens: boolean
  closes: boolean
}

function readMarkRuns(text: string): MarkRun[] {
  const isSpace = (char: string) => char === '' || /\s/.test(char)
  const isPunctuation = (char: string) => /[\p{P}\p{S}\uFDD0\uFDD1]/u.test(char)
  return [...text.matchAll(/\*+|_+|~+/g)].map((found) => {
    const [run] = found
    const before = text.charAt(found.index - 1)
    const after = text.charAt(found.index + run.length)
    const leftFlanking = !isSpace(after) && (!isPunctuation(after) || isSpace(before) || isPunctuation(before))
    const rightFlanking = !isSpace(before) && (!isPunctuation(before) || isSpace(after) || isPunctuation(after))
    // An underscore inside a word is part of the word; three tildes strike nothing.
    const inWord = run[0] === '_' && leftFlanking && rightFlanking
    const marks = run[0] !== '~' || run.length <= 2
    return {
      char: run[0],
      at: found.index,
      length: run.length,
      left: run.length,
      opens: marks && leftFlanking && (!inWord || isPunctuation(before)),
      closes: marks && rightFlanking && (!inWord || isPunctuation(after)),
    }
  })
}

/** Whether Markdown pairs these two runs of the same mark. */
function pairs(opener: MarkRun, closer: MarkRun): boolean {
  if (opener.char !== closer.char) return false
  if (opener.char === '~') return opener.length === closer.length
  // CommonMark's "multiple of three" rule, which settles runs that could go either way.
  const eitherWay = opener.closes || closer.opens
  return !eitherWay || closer.length % 3 === 0 || (opener.length + closer.length) % 3 !== 0
}

/**
 * One run of inline text without its emphasis marks, as Markdown reads them: a
 * mark goes only when it has a partner, so `*fine*` is `fine` while `_id`,
 * `5*3` and `config_path` stay as they are.
 */
function dropPairedMarks(text: string): string {
  const runs = readMarkRuns(text)
  const openers: MarkRun[] = []
  for (const run of runs) {
    while (run.closes && run.left > 0) {
      let at = openers.length - 1
      while (at >= 0 && !pairs(openers[at], run)) at--
      if (at < 0) break
      const opener = openers[at]
      const used = run.char === '~' ? run.length : Math.min(opener.left, run.left, 2)
      opener.left -= used
      run.left -= used
      // Whatever opened between the two can no longer be closed.
      openers.length = opener.left > 0 ? at + 1 : at
    }
    if (run.opens && run.left > 0) openers.push(run)
  }

  let out = ''
  let from = 0
  for (const run of runs) {
    out += text.slice(from, run.at) + run.char.repeat(run.left)
    from = run.at + run.length
  }
  return out + text.slice(from)
}

/** Where one block ends and the next begins; a mark never pairs across it. */
const BLOCK_BREAK = /\n(?:[ \t>]*\n)+|\n(?=[ \t>]*(?:[-+*]|\d+[.)]|#{1,6})[ \t])/
/** The line of dashes under a table's headings. */
const TABLE_RULE = /^[ \t>]*(?=[^\n]*\|)\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/m

function reduceBlock(block: string, aside: SetAside): string {
  const text = setCodeAside(block, aside)
    .replace(/^[ \t>]*(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, () => aside.keep(' '))
    .replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d+\.)\s+/gm, '')
  // Each cell of a table is read by itself.
  if (TABLE_RULE.test(text)) return text.split(/(\||\n)/).map(dropPairedMarks).join('')
  return dropPairedMarks(text)
}

/**
 * Markdown, reduced to roughly what the reader sees: emphasis, code marks and
 * scene breaks gone, links and images down to their text, whitespace collapsed.
 * Code keeps every character written in it, and a mark with no partner is text.
 * Matching on this rather than the source is what lets "a fine morning" find
 * `a *fine* morning`.
 */
export function toSearchableText(markdown: string): string {
  const aside = new SetAside()
  const reduced = setFencesAside(markdown.replace(/\r\n?/g, '\n').replace(/[\uFDD0\uFDD1]/g, ''), aside)
    // A heading is a block of its own, whatever follows it.
    .replace(/^[ \t>]*#{1,6}[ \t].*$/gm, '$&\n')
    .split(BLOCK_BREAK)
    .map((block) => reduceBlock(block, aside))
    .join('\n')
  return aside.restore(reduced).replace(/\s+/g, ' ').trim()
}

/** Escape a string for use as a literal inside a RegExp. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The query without its formatting, as {@link toSearchableText} would leave it:
 * `*fine*` is `fine`, and `_id` is itself. The trimmed query when too little
 * would remain to search for.
 */
export function searchableQuery(query: string): string {
  const trimmed = query.trim()
  const aside = new SetAside()
  const reduced = aside
    .restore(dropPairedMarks(setCodeAside(trimmed.replace(/[\uFDD0\uFDD1]/g, ''), aside)))
    .replace(/\s+/g, ' ')
    .trim()
  return reduced.length < CONVERSATION_SEARCH_MIN_QUERY ? trimmed : reduced
}

/**
 * A case-insensitive, global matcher for exactly this text (trimmed), or null
 * when it is too short. Which form of a query to look for is settled first, by
 * {@link conversationQueryInForce}.
 */
export function conversationQueryPattern(query: string): RegExp | null {
  const trimmed = query.trim()
  if (trimmed.length < CONVERSATION_SEARCH_MIN_QUERY) return null
  return new RegExp(escapeRegExp(trimmed), 'giu')
}

/** What a message offers the search, or null: TOOL bodies are payloads, not things anyone said. */
function searchableTextOf(message: Pick<SearchableMessage, 'role' | 'content'>): string | null {
  return message.role === 'TOOL' || !message.content ? null : toSearchableText(message.content)
}

/** `isWritten` says whether a pattern is found anywhere in the conversation. */
function queryInForce(query: string, isWritten: (pattern: RegExp) => boolean): string | null {
  const typed = conversationQueryPattern(query)
  if (!typed) return null
  const trimmed = query.trim()
  const reduced = searchableQuery(trimmed)
  return reduced === trimmed || isWritten(typed) ? trimmed : reduced
}

/**
 * The one form of the query a conversation is searched for: as typed when any
 * message shows it so (`__init__` in code), else without its formatting (`*fine*`
 * is `fine`). Null when the query is too short.
 *
 * One form for the whole conversation, so that a search for `__init__` does not
 * list, or paint, every "initial" beside the message that holds it.
 */
export function conversationQueryInForce(
  messages: readonly Pick<SearchableMessage, 'role' | 'content'>[],
  query: string,
): string | null {
  return queryInForce(query, (pattern) =>
    messages.some((message) => (searchableTextOf(message)?.search(pattern) ?? -1) >= 0),
  )
}

const SNIPPET_LEAD = 40
const SNIPPET_LENGTH = 140

function snippetAround(text: string, index: number, matchLength: number): string {
  const start = Math.max(0, index - SNIPPET_LEAD)
  const end = Math.min(text.length, Math.max(start + SNIPPET_LENGTH, index + matchLength))
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

/**
 * Find the query in a conversation. Messages come in transcript order; matches
 * go out newest first, since the newest line is the one nearest the reader.
 * TOOL rows are skipped — their bodies are payloads, not things anyone said.
 */
export function findConversationMatches<M extends SearchableMessage>(
  messages: readonly M[],
  query: string,
  options: { limit: number; speakerOf?: (message: M) => string | null },
): { matches: ConversationMatch[]; total: number } {
  const texts = new Map<M, string>()
  const textOf = (message: M) => {
    const text = texts.get(message) ?? searchableTextOf(message) ?? ''
    texts.set(message, text)
    return text
  }
  const form = queryInForce(query, (typed) => messages.some((message) => textOf(message).search(typed) >= 0))
  const pattern = form && conversationQueryPattern(form)
  if (!pattern) return { matches: [], total: 0 }

  const matches: ConversationMatch[] = []
  let total = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    const text = textOf(message)
    pattern.lastIndex = 0
    const first = pattern.exec(text)
    if (!first) continue
    total++
    if (matches.length >= options.limit) continue
    let occurrences = 1
    while (pattern.exec(text)) occurrences++
    matches.push({
      messageId: message.id,
      speaker: options.speakerOf?.(message) ?? null,
      isAnnouncement: !!message.systemSender,
      snippet: snippetAround(text, first.index, first[0].length),
      occurrences,
      createdAt: message.createdAt,
    })
  }
  return { matches, total }
}
