/**
 * The port census (spec 2 §5.9): its five extractors, each against a small
 * React fixture and a small Angular fixture, then the comparison, the
 * `divergences.md` check and the command itself.
 *
 * The fixtures are invented for this file; the names in them are nobody's.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'

import {
  allStringLiterals,
  CENSUS_LISTS,
  checkCensus,
  checkPasses,
  compareCensus,
  extractApi,
  extractHooks,
  extractQueryKeys,
  extractShortcuts,
  extractStrings,
  lineKey,
  normaliseApiPath,
  normaliseString,
  parseDivergences,
  takeCensus,
  type SourceText,
} from '@/scripts/lib/port-census'
import { readLanes } from '@/scripts/lib/port-lanes'

const REPO_ROOT = path.resolve(__dirname, '../../..')

const REACT: SourceText = {
  path: 'components/ledger/LedgerCard.tsx',
  text: `
'use client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/query-keys'
import { fetchJson } from '@/lib/fetch-helpers'
import { apiErrorMessage } from '@/lib/api/errors'
import { showConfirmation } from '@/lib/alert'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { useShortcut } from '@/lib/keyboard/useShortcut'

export function LedgerCard({ id, name, busy }: { id: string; name: string; busy: boolean }) {
  const queryClient = useQueryClient()
  const { data } = useQuery({
    queryKey: queryKeys.chats.detail(id),
    queryFn: () => fetchJson(\`/api/v1/chats/\${id}\`),
  })
  useShortcut('salon.toggle-focus', () => {})

  async function rename() {
    if (!(await showConfirmation(\`Rename \${name} for good?\`))) return
    try {
      await fetchJson(\`/api/v1/chats/\${id}?action=rename\`, { method: 'POST' })
      await fetchJson('/api/v1/chats/' + id + '/messages')
      await fetchJson(\`/api/v1/chats/\${id}?action=\${busy ? 'stop-turn' : 'visit'}\`)
      queryClient.invalidateQueries({ queryKey: queryKeys.chats.all })
      queryClient.setQueryData(queryKeys.chats.detail(id), data)
      showSuccessToast('Ledger renamed')
    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'Could not rename the ledger'))
    }
  }

  return (
    <div className="qt-card" data-qt-tone="plain">
      <h2 className={busy ? 'qt-card-title qt-not-a-hook' : 'qt-card-title'}>
        Ledger   of
        accounts
      </h2>
      <input className="qt-input" placeholder="Search the ledger" aria-label={busy ? 'Busy ledger' : 'Idle ledger'} />
      <img src="/x.png" alt="A brass till" title="Till" />
      <button className="qt-button" onClick={rename}>{busy ? 'Renaming…' : 'Rename'}</button>
      <p>{name} owes {data?.count ?? 0} shillings</p>
      <span>—</span>
      <Field label="Not read here" />
    </div>
  )
}
`,
}

const ANGULAR: SourceText = {
  path: 'web/src/app/surfaces/ledger/ledger-card.ts',
  text: `
import { Component, inject, input } from '@angular/core'
import { queryKeys } from '@/lib/query/query-keys'
import { apiErrorMessage } from '@/lib/api/errors'

@Component({
  selector: 'qt-ledger-card',
  host: { class: 'qt-card', '[attr.data-qt-tone]': '"plain"' },
  template: \`
    <h2 class="qt-card-title">Ledger of accounts</h2>
    <input class="qt-input" placeholder="Search the ledger" [attr.aria-label]="busy() ? 'Busy ledger' : 'Idle ledger'" />
    <img src="/x.png" alt="A brass till" />
    @if (busy()) {
      <button class="qt-button" qtShortcut="salon.toggle-focus" (click)="rename()">Renaming…</button>
    } @else {
      <button [class.qt-button]="true" (click)="rename()">Rename</button>
    }
    <p>{{ name() }} owes {{ count() }} shillings</p>
  \`,
})
export class LedgerCard {
  readonly id = input.required<string>()
  readonly name = input.required<string>()
  readonly busy = input(false)
  private readonly api = inject(ApiService)
  private readonly toast = inject(ToastService)
  private readonly dialogs = inject(DialogService)
  readonly detail = this.api.query(queryKeys.chats.detail(this.id()), \`/api/v1/chats/\${this.id()}\`)

  async rename() {
    if (!(await this.dialogs.confirm(\`Rename \${this.name()} for good?\`))) return
    try {
      await this.api.post(\`/api/v1/chats/\${this.id()}?action=rename\`)
      this.api.invalidateQueries(queryKeys.chats.all)
      this.toast.showSuccessToast('Ledger renamed')
    } catch (err) {
      this.toast.showErrorToast(apiErrorMessage(err, 'Could not rename the ledger'))
    }
  }
}
`,
}

const items = (found: Map<string, Set<string>>) => [...found.keys()].sort()

describe('extractor 1: API paths and ?action= literals', () => {
  it('reads a React file: the registry route, the action, a concatenated path and a computed action', () => {
    expect(items(extractApi(REACT))).toEqual([
      '/api/v1/chats/[id]',
      '/api/v1/chats/[id]/messages',
      '/api/v1/chats/[id]?action=*',
      '/api/v1/chats/[id]?action=rename',
    ])
  })

  it('reads an Angular file into the same form', () => {
    expect(items(extractApi(ANGULAR))).toEqual(['/api/v1/chats/[id]', '/api/v1/chats/[id]?action=rename'])
  })

  it('records the file each path was found in', () => {
    expect([...(extractApi(REACT).get('/api/v1/chats/[id]') ?? [])]).toEqual([REACT.path])
  })

  it('normalises a path the same way however it was written', () => {
    expect(normaliseApiPath('/api/v1/chats/{}')).toBe('/api/v1/chats/[id]')
    expect(normaliseApiPath('/api/v1/chats/')).toBe('/api/v1/chats/[id]')
    expect(normaliseApiPath('/api/v1/chats?limit=5&action=search')).toBe('/api/v1/chats?action=search')
    expect(normaliseApiPath('/api/v1/chats/{}?action={}')).toBe('/api/v1/chats/[id]?action=*')
    expect(normaliseApiPath('/api/v1/no-such-thing/{}')).toBe('/api/v1/no-such-thing/{}')
    expect(normaliseApiPath('/salon/abc')).toBeNull()
    expect(normaliseApiPath('see /api/v1/chats')).toBeNull()
  })
})

describe('extractor 2: query keys', () => {
  it('reads a React file: read, invalidate and write', () => {
    expect(items(extractQueryKeys(REACT))).toEqual(['invalidate chats.all', 'read chats.detail', 'write chats.detail'])
  })

  it('reads an Angular file: a key inside an invalidating call is an invalidation', () => {
    expect(items(extractQueryKeys(ANGULAR))).toEqual(['invalidate chats.all', 'read chats.detail'])
  })

  it('ignores a file that names no key', () => {
    expect(extractQueryKeys({ path: 'a.ts', text: 'export const a = other.chats.all' }).size).toBe(0)
  })
})

describe('extractor 3: theme hooks', () => {
  it('reads a React file: catalogued classes and variant attributes, and nothing else that starts qt-', () => {
    expect(items(extractHooks(REACT)).filter((name) => name.startsWith('qt-'))).toEqual(['qt-button', 'qt-card', 'qt-card-title', 'qt-input'])
    expect(extractHooks(REACT).has('qt-not-a-hook')).toBe(false)
  })

  it('reads an Angular file: static class, host class and [class.x]', () => {
    const found = extractHooks(ANGULAR)
    for (const name of ['qt-button', 'qt-card', 'qt-card-title', 'qt-input']) expect(found.has(name)).toBe(true)
    // The component's own selector is not a hook.
    expect(found.has('qt-ledger-card')).toBe(false)
  })

  it('reads a variant attribute the catalogue lists', () => {
    const catalogue = {
      version: 1,
      hooks: [{ name: 'card', class: 'qt-card', variants: [{ attribute: 'data-qt-tone', values: ['plain'] }] }],
    } as never
    const react = extractHooks(REACT, new Map(), catalogue)
    const angular = extractHooks(ANGULAR, new Map(), catalogue)
    expect(react.has('data-qt-tone')).toBe(true)
    expect(angular.has('data-qt-tone')).toBe(true)
  })
})

describe('extractor 4: visible strings', () => {
  it('reads a React file: text, both arms of a ternary, the four attributes, toasts, the confirmation and the fallback', () => {
    expect(items(extractStrings(REACT))).toEqual(
      [
        'A brass till',
        'Busy ledger',
        'Could not rename the ledger',
        'Idle ledger',
        'Ledger of accounts',
        'Ledger renamed',
        'Rename',
        'Renaming…',
        'Search the ledger',
        'Till',
        'for good?',
        'owes',
        'shillings',
      ].sort(),
    )
  })

  it('does not read a prop that is not one of the four attributes, or a string with no letter', () => {
    const found = extractStrings(REACT)
    expect(found.has('Not read here')).toBe(false)
    expect(found.has('—')).toBe(false)
  })

  it('reads an Angular file: template text through @if, static and bound attributes, and the same calls', () => {
    expect(items(extractStrings(ANGULAR))).toEqual(
      [
        'A brass till',
        'Busy ledger',
        'Could not rename the ledger',
        'Idle ledger',
        'Ledger of accounts',
        'Ledger renamed',
        'Rename',
        'Renaming…',
        'Search the ledger',
        'for good?',
        'owes',
        'shillings',
      ].sort(),
    )
  })

  it('does not read the operand of a comparison, or the condition of an &&', () => {
    const file: SourceText = {
      path: 'components/ledger/Mode.tsx',
      text: "export const Mode = ({ mode, note }: { mode: string; note?: string }) => <p>{mode === 'draft' && 'Unsaved draft'}{note || 'No note yet'}</p>",
    }
    expect(items(extractStrings(file))).toEqual(['No note yet', 'Unsaved draft'])
  })

  it('collapses white space and drops what has no letter', () => {
    expect(normaliseString('  Ledger \n   of accounts ')).toBe('Ledger of accounts')
    expect(normaliseString(' : ')).toBeNull()
    expect(normaliseString('3 / 4')).toBeNull()
  })

  it('finds a label kept in the class instead of the template', () => {
    const file: SourceText = {
      path: 'web/src/app/x.ts',
      text: "@Component({ selector: 'qt-x', template: `<p>{{ heading }}</p>` })\nexport class X { heading = 'Kept in the class' }",
    }
    expect(extractStrings(file).has('Kept in the class')).toBe(false)
    expect(allStringLiterals(file).has('Kept in the class')).toBe(true)
  })
})

describe('extractor 5: shortcut ids', () => {
  it('reads a React file: the id handed to useShortcut', () => {
    expect(items(extractShortcuts(REACT))).toEqual(['salon.toggle-focus'])
  })

  it('reads an Angular file: the id in a template attribute', () => {
    expect(items(extractShortcuts(ANGULAR))).toEqual(['salon.toggle-focus'])
  })

  it('reads an Angular file: the id in the class', () => {
    const file: SourceText = {
      path: 'web/src/app/y.ts',
      text: "@Component({ selector: 'qt-y', template: `<p>Y</p>` })\nexport class Y { constructor() { inject(Shortcuts).register('composer.send', () => {}) } }",
    }
    expect(items(extractShortcuts(file))).toEqual(['composer.send'])
  })

  it('ignores a string that is not a registered id', () => {
    expect(extractShortcuts({ path: 'a.ts', text: "useShortcut('salon.not-a-shortcut', f)" }).size).toBe(0)
  })
})

describe('the comparison', () => {
  const react = takeCensus([REACT])
  const angular = takeCensus([ANGULAR])
  const lines = compareCensus(react, angular, allStringLiterals(ANGULAR))

  it('reports exactly what the Angular fixture lacks', () => {
    expect(lines.map(lineKey)).toEqual([
      'api: /api/v1/chats/[id]/messages',
      'api: /api/v1/chats/[id]?action=*',
      'key: write chats.detail',
      'string: Till',
    ])
  })

  it('names the React file of each line', () => {
    for (const line of lines) expect(line.files).toEqual([REACT.path])
  })

  it('is empty when the two sides match, and everything when the Angular side is empty', () => {
    expect(compareCensus(react, react)).toEqual([])
    const all = compareCensus(react, takeCensus([]))
    expect(all.length).toBe(CENSUS_LISTS.reduce((n, list) => n + react[list].size, 0))
  })

  it('counts a string kept in the Angular class as present', () => {
    const withLabel = new Set([...allStringLiterals(ANGULAR), 'Till'])
    expect(compareCensus(react, angular, withLabel).map(lineKey)).not.toContain('string: Till')
  })

  it('reads nothing from a file that is not code', () => {
    const census = takeCensus([{ path: 'web/src/styles/qt-components/button.css', text: '.qt-button { color: red }' }])
    for (const list of CENSUS_LISTS) expect(census[list].size).toBe(0)
  })
})

describe('divergences.md', () => {
  const lines = compareCensus(takeCensus([REACT]), takeCensus([ANGULAR]), allStringLiterals(ANGULAR))
  const full = [
    '# Ledger: recorded differences',
    '',
    'Prose is ignored, and so is `a code span` in it.',
    '',
    '- `api: /api/v1/chats/[id]/messages` — the React call is dead code: nothing reads its result',
    '- `api: /api/v1/chats/[id]?action=*` — assembled differently; ledger-card.spec.ts proves both actions',
    '- `key: write chats.detail` - the owner approved dropping the optimistic write',
    '- `string: Till` — the tooltip repeats the alt text; owner approved',
  ].join('\n')

  it('parses each recorded line with its reason', () => {
    const parsed = parseDivergences(full)
    expect(parsed.map((entry) => entry.key)).toEqual(lines.map(lineKey))
    expect(parsed[2].reason).toBe('the owner approved dropping the optimistic write')
    expect(parsed[0].line).toBe(5)
  })

  it('passes when every line is recorded with a reason', () => {
    expect(checkPasses(checkCensus(lines, parseDivergences(full)))).toBe(true)
  })

  it('fails on a planted line the file does not record', () => {
    const result = checkCensus(lines, parseDivergences(full.replace(/^- `string: Till`.*$/m, '')))
    expect(checkPasses(result)).toBe(false)
    expect(result.unrecorded.map(lineKey)).toEqual(['string: Till'])
  })

  it('fails on a recorded line with no reason', () => {
    const result = checkCensus(lines, parseDivergences(full.replace(/(`string: Till`).*$/m, '$1')))
    expect(checkPasses(result)).toBe(false)
    expect(result.unreasoned.map((entry) => entry.key)).toEqual(['string: Till'])
  })

  it('fails on a recorded line the census no longer reports', () => {
    const result = checkCensus(lines, parseDivergences(`${full}\n- \`string: Gone since\` — was dead code`))
    expect(checkPasses(result)).toBe(false)
    expect(result.stale.map((entry) => entry.key)).toEqual(['string: Gone since'])
  })
})

describe('the command', () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'scripts/port-census.ts', ...args], { cwd: REPO_ROOT, encoding: 'utf8' })

  // The owner with the fewest React files that still has something to report.
  const owner = 'L9'

  it('lists what an owner lacks, in five lists', () => {
    const result = run(owner)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(`${owner} — ${readLanes(REPO_ROOT).owners[owner].title}`)
    for (const title of ['API paths requested', 'Query keys', 'Theme hooks emitted', 'Visible strings', 'Shortcut ids registered']) {
      expect(result.stdout).toContain(title)
    }
  })

  it('--check fails on an owner whose Angular side lacks lines nothing records', () => {
    const tracked = execFileSync('git', ['ls-files', `web/port/${owner}`], { cwd: REPO_ROOT, encoding: 'utf8' })
    // Holds until the lane is built; then its own census run is the proof and this case goes with it.
    if (tracked.trim() !== '') return
    const result = run(owner, '--check')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`web/port/${owner}/divergences.md does not record`)
  })

  it('--inventory names the React files', () => {
    const result = run(owner, '--inventory')
    expect(result.status).toBe(0)
    expect(result.stdout).toMatch(/React files \(\d+\)/)
  })

  it('refuses an owner that is not in lanes.json', () => {
    const result = run('L99')
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('is not an owner')
  })
})
