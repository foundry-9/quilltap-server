/**
 * One door for model lists and probes (refactor-4-17-profile-kernel.md §5.7, §7).
 *
 * A provider is asked for its models or probed through the provider door,
 * `lib/plugins/provider-door.ts`, which resolves the provider, key and address
 * through `resolveProviderTarget`. So `getAvailableModels(`, `validateApiKey(`
 * and `testProviderConnection(` are called only under `lib/plugins/` (the
 * door, the provider and search-provider registries and the validation
 * helpers the door uses). A call anywhere else in the host's source fails
 * here, unless its file is on the allowlist below, which names each file, how
 * many such calls it holds and why; a count that no longer matches fails too,
 * so a second call added to an allowlisted file is caught and the list only
 * shrinks.
 *
 * A call is told from a declaration by what surrounds the name: a declaration
 * is preceded by `function`, `async`, `abstract`, `override`, `static`,
 * `public`, `private` or `protected`, or its parameter list is followed by
 * `:` (a return type) or `{` (a method body) — the abstract methods in
 * `lib/llm/base.ts`, the plugin template bodies in
 * `lib/cli-core/plugins/templates/sources.ts` and the registries' own method
 * definitions. Comments are stripped first. Plugin sources (`plugins/`) and
 * the packages (`packages/`) are the plugins' own code and are not scanned.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOTS = ['app', 'server', 'components', 'hooks', 'lib']
const DOOR_FOLDER = 'lib/plugins/'

const ALLOWED: Record<string, { count: number; reason: string }> = {
  'server/routes/v1/api-keys/[id]/route.ts': {
    count: 2,
    reason:
      'tests one stored key against the provider that key row itself names, search providers included, which the door\'s three capabilities do not cover',
  },
  'lib/tools/almanack/phase2-machinery.ts': {
    count: 1,
    reason:
      'the system report\'s read-only model listing when the provider_models cache is cold; the door\'s list writes that cache, and a report must not',
  },
  'lib/llm/local-reachability.ts': {
    count: 1,
    reason:
      'the reachability check for local providers, on a saved profile\'s own key and address; a liveness check, not a model list or a user-run probe',
  },
}

const NAME = /\b(getAvailableModels|validateApiKey|testProviderConnection)\(/g
const DECLARATION_KEYWORD = /(?:^|[^\w$])(?:function|async|abstract|override|static|public|private|protected)\s+$/

/** The index just past the parenthesis that closes the one opened at `open`. */
function closeOf(source: string, open: number): number {
  let depth = 1
  let i = open + 1
  while (i < source.length && depth > 0) {
    if (source[i] === '(') depth++
    else if (source[i] === ')') depth--
    i++
  }
  return i
}

/** How many calls (not declarations) of the three names the source holds. */
function countCalls(source: string): number {
  let calls = 0
  let match: RegExpExecArray | null
  NAME.lastIndex = 0
  while ((match = NAME.exec(source)) !== null) {
    const before = source.slice(Math.max(0, match.index - 40), match.index)
    if (DECLARATION_KEYWORD.test(before)) continue
    const after = source.slice(closeOf(source, match.index + match[0].length - 1))
    if (/^\s*[:{]/.test(after)) continue
    calls++
  }
  return calls
}

function callsOutsideTheDoor(): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { rel, text } of readSourceFiles({ roots: ROOTS })) {
    if (rel.startsWith(DOOR_FOLDER)) continue
    const n = countCalls(stripComments(text))
    if (n > 0) counts.set(rel, n)
  }
  return counts
}

describe('provider door chokepoint', () => {
  it('finds no model list or probe outside the door and the allowlist', () => {
    const offenders = [...callsOutsideTheDoor().entries()]
      .filter(([rel]) => !(rel in ALLOWED))
      .map(([rel, n]) => `${rel} (${n}): list or probe through listProviderModels / probeProvider (lib/plugins/provider-door.ts)`)
    expect(offenders).toEqual([])
  })

  it('holds each allowlisted file to its count, so the list only shrinks', () => {
    const counts = callsOutsideTheDoor()
    const drift = Object.entries(ALLOWED)
      .filter(([rel, { count }]) => (counts.get(rel) ?? 0) !== count)
      .map(([rel, { count }]) => `${rel}: allowed ${count}, found ${counts.get(rel) ?? 0}`)
    expect(drift).toEqual([])
  })

  it('counts calls and skips declarations', () => {
    expect(countCalls('await providerRegistry.validateApiKey(name, key, url)')).toBe(1)
    expect(countCalls('const models = await imageProvider.getAvailableModels(apiKey);')).toBe(1)
    expect(countCalls('const r = await testProviderConnection(p, k, u)')).toBe(1)
    expect(countCalls('  abstract validateApiKey(apiKey: string): Promise<boolean>')).toBe(0)
    expect(countCalls('  async getAvailableModels(apiKey: string): Promise<string[]> {')).toBe(0)
    expect(countCalls('export async function testProviderConnection(\n  provider: string,\n): Promise<X> {')).toBe(0)
    expect(countCalls('  validateApiKey(apiKey) {\n    return true\n  }')).toBe(0)
  })
})
