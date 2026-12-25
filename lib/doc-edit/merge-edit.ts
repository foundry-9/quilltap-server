/**
 * Putting an edit onto a document that changed after the edit was made.
 *
 * A line-level three-way merge over the shared `diffLines`: `base` is the text
 * the edit was made from, `edited` what the edit made of it, `current` what
 * the document holds now. Changes to different lines are both kept. Changes
 * that touch the same lines are never guessed at: the answer is `ok: false`,
 * and the caller keeps `current` and says so (#869).
 *
 * Lines are split on `\n` alone, so CRLF endings and a missing last newline
 * come through as they were.
 *
 * @module lib/doc-edit/merge-edit
 */

import { diffLines } from './line-diff'

export type MergeResult = { ok: true; content: string } | { ok: false; reason: 'overlap' | 'too-large' }

/** Combined lines of two texts past which they are not compared (as in `unified-diff.ts`). */
const MAX_MERGE_LINES = 10000

/**
 * Lines two texts may differ by. The diff's memory grows with the number of
 * differences times the length, and a merge runs while a job's writes are
 * being applied, so a document rewritten end to end is refused, not compared.
 */
const MAX_CHANGED_LINES = 1000

/** Base lines `[start, end)` replaced by `lines`; an insertion when `start === end`. */
interface Change {
  start: number
  end: number
  lines: string[]
}

/** How many lines of either text have no partner in the other, wherever they stand. */
function unmatchedLines(a: string[], b: string[]): number {
  const counts = new Map<string, number>()
  for (const line of a) counts.set(line, (counts.get(line) ?? 0) + 1)
  for (const line of b) counts.set(line, (counts.get(line) ?? 0) - 1)
  let unmatched = 0
  for (const count of counts.values()) unmatched += Math.abs(count)
  return unmatched
}

/** What turns `base` into `next`, in order, or null when the two are too much to compare. */
function changesBetween(base: string[], next: string[]): Change[] | null {
  if (base.length + next.length > MAX_MERGE_LINES || unmatchedLines(base, next) > MAX_CHANGED_LINES) return null
  const changes: Change[] = []
  let at = 0
  let open: Change | null = null
  for (const op of diffLines(base, next)) {
    if (op.type === 'equal') {
      at++
      open = null
      continue
    }
    if (!open) {
      open = { start: at, end: at, lines: [] }
      changes.push(open)
    }
    if (op.type === 'del') {
      at++
      open.end = at
    } else {
      open.lines.push(op.line)
    }
  }
  return changes
}

/**
 * Whether two changes cannot both be made: they replace a line in common, or
 * one inserts at or beside lines the other replaces or inserts, where neither
 * order is known to be right.
 */
function collide(a: Change, b: Change): boolean {
  if (a.start === a.end || b.start === b.end) return a.start <= b.end && b.start <= a.end
  return a.start < b.end && b.start < a.end
}

function sameChange(a: Change, b: Change): boolean {
  return a.start === b.start && a.end === b.end
    && a.lines.length === b.lines.length && a.lines.every((line, i) => line === b.lines[i])
}

/**
 * Both texts only added to the end of `base`: the current text, then the
 * edit's addition, on a line of its own. Null when that is not what happened,
 * or when the edit went on with the last line instead of starting a new one.
 */
function mergeAppends(base: string, edited: string, current: string): string | null {
  if (!edited.startsWith(base) || !current.startsWith(base)) return null
  // Front matter written into an empty document belongs at its top, not after what is there now.
  if (base === '' && edited.startsWith('---')) return null
  const added = edited.slice(base.length)
  const startsLine = /^\r?\n/.test(added)
  if (base !== '' && !base.endsWith('\n') && !startsLine) return null
  const eol = current.includes('\r\n') ? '\r\n' : '\n'
  return current + (startsLine || current.endsWith('\n') ? '' : eol) + added
}

export function mergeDocumentEdit(base: string, edited: string, current: string): MergeResult {
  if (current === base || current === edited) return { ok: true, content: edited }
  if (edited === base) return { ok: true, content: current }

  const appended = mergeAppends(base, edited, current)
  if (appended !== null) return { ok: true, content: appended }

  const baseLines = base.split('\n')
  const theirs = changesBetween(baseLines, current.split('\n'))
  const ours = theirs && changesBetween(baseLines, edited.split('\n'))
  if (!theirs || !ours) return { ok: false, reason: 'too-large' }

  const fresh = ours.filter((change) => !theirs.some((other) => sameChange(change, other)))
  if (fresh.some((change) => theirs.some((other) => collide(change, other)))) return { ok: false, reason: 'overlap' }

  const merged: string[] = []
  let at = 0
  for (const change of [...theirs, ...fresh].sort((a, b) => a.start - b.start || a.end - b.end)) {
    for (; at < change.start; at++) merged.push(baseLines[at])
    for (const line of change.lines) merged.push(line)
    at = change.end
  }
  for (; at < baseLines.length; at++) merged.push(baseLines[at])
  return { ok: true, content: merged.join('\n') }
}
