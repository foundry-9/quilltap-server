/**
 * The Commonplace vault files — paths, rendering, and reading back.
 *
 * After a consolidation run, each subject bucket's hot digests are mirrored
 * into the holder's vault (memory-consolidation-and-tiers.md §C6):
 *
 *   - `Commonplace/<Subject Name>.md` — what the holder knows about another
 *     character, digested. When that file is another subject's (two characters
 *     of one name, or names a file name writes alike), `<Subject Name> (<id>).md`.
 *   - `Commonplace/Self.md` — what the holder knows about themselves.
 *
 * The folder is deliberately separate from the hand-written `Others/` folder
 * so no user prose is ever overwritten; the files are rewritten whole on every
 * run. The extractor's canon loaders (`cheap-llm-tasks/canon.ts`) read them
 * back as ALREADY ESTABLISHED, which is the loop that stops a digested fact
 * from being re-mined turn after turn.
 *
 * Whose file one is, its `subjectCharacterId` says and never its name. The
 * writer, the remover and the reader all ask {@link locateCommonplaceFile}.
 *
 * No I/O of its own. The writer is `lib/file-storage/commonplace-digest-vault-bridge.ts`.
 *
 * @module memory/commonplace-file
 */

import { truncateText } from '@/lib/utils/truncate-text'
import { estimateTokens } from '@/lib/tokens/token-counter'
import { sanitizeFileName } from '@/lib/mount-index/character-vault'
import { memoryDateStamp, type MemoryClock } from './time/clock'

/** Vault folder holding the digest mirrors. */
export const COMMONPLACE_FOLDER = 'Commonplace'

/** Frontmatter `type` stamped on every digest mirror. */
export const COMMONPLACE_FRONTMATTER_TYPE = 'commonplace-digest'

/** Basename of the self-bucket mirror. */
export const COMMONPLACE_SELF_STEM = 'Self'

/** Token ceiling on a mirror file's body (spec: "≤ ~1,500 tokens"). */
export const COMMONPLACE_FILE_TOKEN_BUDGET = 1500

/** Whom a mirror is about: the holder itself, or another character. */
export type CommonplaceSubject = 'self' | { id: string; name: string }

/**
 * The vault-relative paths a subject's mirror may have, the preferred one
 * first. `'self'` has one, `Commonplace/Self.md`. A character actually named
 * "Self" starts at the name with its id, so it can never take the self file.
 */
export function commonplacePathsFor(subject: CommonplaceSubject): string[] {
  const at = (stem: string): string => `${COMMONPLACE_FOLDER}/${stem}.md`
  if (subject === 'self') return [at(COMMONPLACE_SELF_STEM)]
  // Same sanitizer the `Others/<name>.md` canon lookup uses.
  const stem = sanitizeFileName(subject.name)
  const withId = [at(`${stem} (${subject.id.slice(0, 8)})`), at(`${stem} (${subject.id})`)]
  return stem.toLowerCase() === COMMONPLACE_SELF_STEM.toLowerCase() ? withId : [at(stem), ...withId]
}

/** The frontmatter block of a mirror file, or null when it has none. */
function frontmatterOf(raw: string): string | null {
  return /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1] ?? null
}

const SUBJECT_LINE = /^(subjectCharacterId:\s*)["']?([^"'\s]+)["']?[ \t]*$/m

/** The id of the character a mirror file is about, or null when it does not say. */
export function commonplaceSubjectIdOf(raw: string): string | null {
  return SUBJECT_LINE.exec(frontmatterOf(raw) ?? '')?.[2] ?? null
}

/**
 * A mirror file that arrives where its characters have other ids (a restore as
 * new data, a `.qtap` import), with its subject's new id in it. Anything else,
 * and a file whose subject has no new id, is returned as it is.
 */
export function readdressCommonplaceFile(
  relativePath: string,
  content: string,
  newIdOf: (characterId: string) => string | undefined,
): string {
  if (!relativePath.toLowerCase().startsWith(`${COMMONPLACE_FOLDER.toLowerCase()}/`)) return content
  const block = frontmatterOf(content)
  if (!block || !new RegExp(`^type:\\s*${COMMONPLACE_FRONTMATTER_TYPE}\\s*$`, 'm').test(block)) return content
  const was = commonplaceSubjectIdOf(content)
  const now = was ? newIdOf(was) : undefined
  if (!now || now === was) return content
  // The first such line of the file is the one in its frontmatter.
  return content.replace(SUBJECT_LINE, (_line, key: string) => `${key}${JSON.stringify(now)}`)
}

/** Where a subject's mirror is, and where a new one would go. */
export interface CommonplaceLocation {
  /** The file that says it is this subject's. */
  own: { path: string; content: string } | null
  /** The path to write: the subject's own file, or the first that is nobody else's. Null when every path is taken. */
  writeTo: string | null
}

/**
 * Find a subject's mirror by what the files say, through `read` (null: nothing
 * there). A file that names no subject belongs to nobody: it is not read as
 * this subject's, and it may be written over. So may one whose subject is no
 * character here, which `isGone` answers: a character that was deleted, or whose
 * id was changed by an import before 5.1. A caller that will not write leaves
 * `isGone` out, and every named subject then counts as somebody. The self file is
 * the holder's whatever it says, since no other subject can have its name.
 *
 * @throws what `read` and `isGone` throw. `isGone` must throw when it cannot tell.
 */
export async function locateCommonplaceFile(
  subject: CommonplaceSubject,
  read: (path: string) => Promise<string | null>,
  isGone: (subjectId: string) => Promise<boolean> = async () => false,
): Promise<CommonplaceLocation> {
  const others: Array<{ path: string; owner: string | null }> = []
  for (const path of commonplacePathsFor(subject)) {
    const content = await read(path)
    const owner = content === null ? null : commonplaceSubjectIdOf(content)
    if (content !== null && (subject === 'self' || owner === subject.id)) return { own: { path, content }, writeTo: path }
    others.push({ path, owner })
  }
  for (const { path, owner } of others) {
    if (owner === null || (await isGone(owner))) return { own: null, writeTo: path }
  }
  return { own: null, writeTo: null }
}

/** One digest as the mirror renders it. */
export interface CommonplaceDigestEntry {
  content: string
  kind: 'semantic' | 'episodic'
  occurredAt: string | null
  /** Ranking key — highest first. */
  reinforcedImportance: number
}

export interface CommonplaceFileInput {
  /** The subject's character id (the holder's own id for the self file). */
  subjectCharacterId: string
  /** Display name for the heading; ignored for the self file. */
  subjectName: string
  isSelf: boolean
  digests: CommonplaceDigestEntry[]
  /** ISO timestamp stamped as frontmatter `updatedAt`. */
  updatedAt: string
  /** The memory calendar episode dates print on (#187); the cached instance zone when absent. */
  timeZone?: string
}

function renderEntry(d: CommonplaceDigestEntry, clock?: Pick<MemoryClock, 'timeZone'>): string {
  const text = d.content.replace(/\s*\n\s*/g, ' ').trim()
  // The episode's day on the memory calendar, not UTC's (#187).
  const stamp = d.kind === 'episodic' ? memoryDateStamp(d.occurredAt, clock) : null
  return stamp ? `- [${stamp}] ${text}` : `- ${text}`
}

/**
 * Render a mirror file: frontmatter, a heading, then one bullet per digest,
 * highest `reinforcedImportance` first, stopping before the body would pass
 * {@link COMMONPLACE_FILE_TOKEN_BUDGET}. Frontmatter values are plain scalars
 * (ids and an ISO stamp), so they are written without a YAML library.
 */
export function renderCommonplaceFile(input: CommonplaceFileInput): {
  content: string
  entriesWritten: number
  entriesDropped: number
} {
  const heading = input.isSelf ? `# ${COMMONPLACE_SELF_STEM}` : `# ${input.subjectName.trim() || 'Unnamed'}`
  const ordered = [...input.digests].sort((a, b) => b.reinforcedImportance - a.reinforcedImportance)

  const lines: string[] = [heading, '']
  let tokens = estimateTokens(heading)
  let written = 0
  for (const digest of ordered) {
    const line = renderEntry(digest, input.timeZone ? { timeZone: input.timeZone } : undefined)
    const cost = estimateTokens(line)
    if (written > 0 && tokens + cost > COMMONPLACE_FILE_TOKEN_BUDGET) break
    lines.push(line)
    tokens += cost
    written++
  }

  const frontmatter = [
    '---',
    `type: ${COMMONPLACE_FRONTMATTER_TYPE}`,
    `subjectCharacterId: ${JSON.stringify(input.subjectCharacterId)}`,
    `updatedAt: ${JSON.stringify(input.updatedAt)}`,
    '---',
  ].join('\n')

  return {
    content: `${frontmatter}\n${lines.join('\n')}\n`,
    entriesWritten: written,
    entriesDropped: ordered.length - written,
  }
}

/**
 * Turn a mirror file back into canon text: drop the frontmatter block and the
 * `#` heading, keep the digest lines. Returns null when nothing is left.
 */
export function commonplaceFileToCanonText(raw: string | null | undefined): string | null {
  if (!raw) return null
  let body = raw
  if (body.startsWith('---\n')) {
    const close = body.indexOf('\n---', 4)
    if (close >= 0) {
      const after = body.indexOf('\n', close + 4)
      body = after >= 0 ? body.slice(after + 1) : ''
    }
  }
  const kept = body
    .split('\n')
    .filter((line) => !/^#\s/.test(line))
    .join('\n')
    .trim()
  return kept.length > 0 ? kept : null
}

/**
 * Trim `text` so it fits in `budgetTokens`, cutting at a line boundary where
 * possible. Returns null when the budget leaves no room at all.
 */
export function truncateToTokenBudget(text: string, budgetTokens: number): string | null {
  if (budgetTokens <= 0) return null
  if (estimateTokens(text) <= budgetTokens) return text
  const lines = text.split('\n')
  const kept: string[] = []
  let used = 0
  for (const line of lines) {
    const cost = estimateTokens(`${line}\n`)
    if (used + cost > budgetTokens) break
    kept.push(line)
    used += cost
  }
  if (kept.length > 0) return kept.join('\n')
  // A single over-long first line: cut it by proportion.
  const ratio = budgetTokens / Math.max(1, estimateTokens(text))
  const cut = truncateText(text, Math.floor(text.length * ratio) - 1, { ellipsis: '', trimEnd: true })
  return cut.length > 0 ? `${cut}…` : null
}
