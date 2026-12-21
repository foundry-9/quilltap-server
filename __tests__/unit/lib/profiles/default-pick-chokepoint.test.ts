/**
 * One default pick (refactor-4-17-profile-kernel.md §5.9, §7).
 *
 * "Which profile is the default, and what if there is none" is decided by
 * `pickProfileId` / `pickProfile` in `lib/profiles/pick.ts`. A `.find(...)`
 * whose test reads `.isDefault` in `components/` or `app/` is a second
 * spelling of it and fails here, unless it searches a list that is not
 * profiles. The allowlist names each such file, how many such calls it holds,
 * and why; a count that no longer matches fails too, so the list only
 * shrinks.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ALLOWED: Record<string, { count: number; reason: string }> = {
  'components/providers/theme/theme-utils.ts': { count: 1, reason: 'themes, not profiles' },
  'components/chat/LibraryFilePickerModal.tsx': { count: 1, reason: 'photo albums, not profiles' },
  'components/chat/SaveImageDialog.tsx': { count: 1, reason: 'photo albums, not profiles' },
  'app/aurora/[id]/CharacterPage.tsx': { count: 1, reason: "a character's system prompts, not profiles" },
  'app/aurora/[id]/components/ExternalPromptDialog.tsx': { count: 1, reason: "a character's system prompts, not profiles" },
  'server/routes/v1/characters/handlers/post.ts': { count: 1, reason: "a new character's system prompts, not profiles" },
  'components/setup-wizard/QuickSetup.tsx': {
    count: 1,
    reason: 'asks whether the built-in embedder is the default (a different question), not which profile to start on',
  },
}

/** The argument text of every `.find(` call, balanced on parentheses. */
function findArguments(source: string): string[] {
  const out: string[] = []
  const marker = /\.find\(/g
  let match: RegExpExecArray | null
  while ((match = marker.exec(source)) !== null) {
    let depth = 1
    let i = match.index + match[0].length
    const start = i
    while (i < source.length && depth > 0) {
      if (source[i] === '(') depth++
      else if (source[i] === ')') depth--
      i++
    }
    out.push(source.slice(start, i - 1))
  }
  return out
}

function defaultFinds(): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { rel, text } of readSourceFiles({ roots: ['components', 'app', 'server'] })) {
    const n = findArguments(stripComments(text)).filter((arg) => /\.isDefault\b/.test(arg)).length
    if (n > 0) counts.set(rel, n)
  }
  return counts
}

describe('default pick chokepoint', () => {
  it('finds no hand-spelled default pick outside the allowlist', () => {
    const offenders = [...defaultFinds().entries()]
      .filter(([rel]) => !(rel in ALLOWED))
      .map(([rel, n]) => `${rel} (${n}): use pickProfileId / pickProfile from lib/profiles/pick.ts`)
    expect(offenders).toEqual([])
  })

  it('holds each allowlisted file to its count, so the list only shrinks', () => {
    const counts = defaultFinds()
    const drift = Object.entries(ALLOWED)
      .filter(([rel, { count }]) => (counts.get(rel) ?? 0) !== count)
      .map(([rel, { count }]) => `${rel}: allowed ${count}, found ${counts.get(rel) ?? 0}`)
    expect(drift).toEqual([])
  })

  it('sees a multi-line find', () => {
    expect(findArguments('xs.find(\n  (p) =>\n    p.isDefault && ok(p),\n)').some((a) => /\.isDefault\b/.test(a))).toBe(true)
  })
})
