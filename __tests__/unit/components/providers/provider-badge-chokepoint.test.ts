/**
 * One provider badge (refactor-4-17-profile-kernel.md §5.6, §7).
 *
 * A provider's mark and pill are drawn only by `components/providers/ProviderIcon.tsx`,
 * from the plugin catalogue. The host keeps no table of provider colours,
 * labels or abbreviations, has no per-provider badge class, and reads a
 * plugin's `colors` nowhere (the plugin-contract spec deletes the field). The
 * manifest schema still describes `colors` until that spec's contract lands,
 * and the search-provider interface still declares it; neither reads it.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const SCAN = {
  roots: ['lib', 'app', 'server', 'components', 'hooks'],
  extensions: ['.ts', '.tsx', '.css'],
}

/** Lines matching `pattern` outside `allowed`, as `file:line`. */
function offenders(pattern: RegExp, allowed: readonly string[] = []): string[] {
  const found: string[] = []
  for (const { rel, text } of readSourceFiles(SCAN)) {
    if (allowed.includes(rel)) continue
    stripComments(text).split('\n').forEach((line, i) => {
      if (pattern.test(line)) found.push(`${rel}:${i + 1}`)
    })
  }
  return found
}

describe('provider badge chokepoint', () => {
  it('no per-provider badge class remains', () => {
    expect(offenders(/qt-badge-provider-/)).toEqual([])
  })

  it('no host table of provider colours, labels or abbreviations remains', () => {
    expect(offenders(/\b(PROVIDER_DEFAULTS|PROVIDER_BADGES|PROVIDER_BADGE_CLASSES)\b/)).toEqual([])
  })

  it('the host reads a plugin\'s colors nowhere', () => {
    // `.colors` as a property read, not a `...colors` spread (the tag editor's own colours)
    expect(offenders(/(?<!\.\.)\.colors\b|\bcolors\.(bg|text|icon)\b/, ['lib/schemas/plugin-manifest.ts'])).toEqual([])
  })

  it('the one badge reads the plugin catalogue', () => {
    const [badge] = readSourceFiles({ roots: ['components/providers/ProviderIcon.tsx'] })
    expect(badge.text).toMatch(/useProviders\(\)/)
    expect(badge.text).toMatch(/export function ProviderIcon\b/)
    expect(badge.text).toMatch(/export function ProviderBadge\b/)
  })
})
