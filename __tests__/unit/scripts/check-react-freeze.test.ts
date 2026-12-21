/**
 * R0.2 (Quilltap 5.0 port, D16): scripts/check-react-freeze.mjs. A change to
 * the frozen React UI (`components/`, `hooks/`, `lib/hooks/`, non-API `app/`)
 * must add a row to the runbook's drift list (section 9); an edited row is not
 * a new one, and a runbook without section 9 fails whatever changed. The
 * repository itself passes.
 *
 * The script is an ES module that reads import.meta.url, so it is loaded in a
 * plain Node child, the way npm runs it, rather than through Jest's transform.
 */
import { spawnSync } from 'child_process'
import { readFileSync } from 'fs'
import { join, resolve } from 'path'
import { pathToFileURL } from 'url'

const REPO_ROOT = resolve(__dirname, '../../..')
const SCRIPT = join(REPO_ROOT, 'scripts/check-react-freeze.mjs')
const SCRIPT_URL = pathToFileURL(SCRIPT).href

/** Calls one of the script's pure exports in a Node child with JSON arguments. */
function call<T>(name: 'isFrozenPath' | 'driftRows' | 'judgeChange', ...args: unknown[]): T {
  const program = `
    import * as freeze from ${JSON.stringify(SCRIPT_URL)}
    let input = ''
    for await (const chunk of process.stdin) input += chunk
    const { name, args } = JSON.parse(input)
    process.stdout.write(JSON.stringify(freeze[name](...args) ?? null))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
    cwd: REPO_ROOT,
    input: JSON.stringify({ name, args }),
    encoding: 'utf8',
  })
  if (result.status !== 0) throw new Error(`child failed: ${result.stderr}`)
  return JSON.parse(result.stdout) as T
}

interface Verdict {
  status: 'no-section' | 'clean' | 'logged' | 'unlogged'
  frozen: string[]
  added: number
}

const HEADER = '| Date | Commit | Files | What | Lane | Carried |\n|---|---|---|---|---|---|'

/** A runbook with sections around section 9 and the given drift rows. */
function runbook(rows: string[]): string {
  return [
    '# Runbook',
    '',
    '## 8. Choices',
    '',
    '| Stage | Choice |',
    '|---|---|',
    '| 1 | something |',
    '',
    '## 9. The React drift list',
    '',
    'Opened by R0.2.',
    '',
    HEADER,
    ...rows,
    '',
    '## 10. Log',
    '',
    '| Not | A drift row |',
    '|---|---|',
    '| 2026-12-21 | x |',
    '',
  ].join('\n')
}

const ROW_A = '| 2026-12-22 | abc1234 | `components/a.tsx` | Fixed a focus slip | L3 | |'
const ROW_B = '| 2026-12-23 | def5678 | `hooks/b.ts` | Fixed a stale read | L21 | |'

describe('check-react-freeze (R0.2)', () => {
  describe('isFrozenPath', () => {
    it.each([
      ['app/workspace/page.tsx', true],
      ['app/layout.tsx', true],
      ['lib/hooks/use-x.ts', true],
      ['components/a.tsx', true],
      ['hooks/b.ts', true],
      ['./components/ui/BaseModal.tsx', true],
      ['app/api/v1/x/route.ts', true],
      ['lib/query/keys.ts', false],
      ['lib/hooksmith.ts', false],
      ['docs/developer/features/v5-0-runbook.md', false],
      ['scripts/check-react-freeze.mjs', false],
      ['packages/quilltap/components/x.ts', false],
    ])('%s -> %s', (file, frozen) => {
      expect(call<boolean>('isFrozenPath', file)).toBe(frozen)
    })
  })

  describe('driftRows', () => {
    it('reads only section 9, without the header and separator rows', () => {
      expect(call<string[]>('driftRows', runbook([ROW_A, ROW_B]))).toEqual([ROW_A, ROW_B])
    })

    it('is empty for the opened, empty table', () => {
      expect(call<string[]>('driftRows', runbook([]))).toEqual([])
    })

    it('is null without section 9 or without a runbook', () => {
      const without = runbook([ROW_A]).replace('## 9. The React drift list', '## Something else')
      expect(call<string[] | null>('driftRows', without)).toBeNull()
      expect(call<string[] | null>('driftRows', null)).toBeNull()
    })

    it('reads the real runbook', () => {
      const text = readFileSync(join(REPO_ROOT, 'docs/developer/features/v5-0-runbook.md'), 'utf8')
      expect(Array.isArray(call<string[] | null>('driftRows', text))).toBe(true)
    })
  })

  describe('judgeChange', () => {
    it('passes a change that touches no frozen path', () => {
      const verdict = call<Verdict>('judgeChange', {
        changedFiles: ['server/routes/v1/x/route.ts', 'lib/query/keys.ts'],
        oldRunbook: runbook([]),
        newRunbook: runbook([]),
      })
      expect(verdict).toEqual({ status: 'clean', frozen: [], added: 0 })
    })

    it('fails a frozen change with no new row, naming the files', () => {
      const verdict = call<Verdict>('judgeChange', {
        changedFiles: ['components/a.tsx', 'lib/query/keys.ts', 'app/workspace/page.tsx'],
        oldRunbook: runbook([ROW_A]),
        newRunbook: runbook([ROW_A]),
      })
      expect(verdict).toEqual({ status: 'unlogged', frozen: ['app/workspace/page.tsx', 'components/a.tsx'], added: 0 })
    })

    it('passes a frozen change that adds a row', () => {
      const verdict = call<Verdict>('judgeChange', {
        changedFiles: ['hooks/b.ts'],
        oldRunbook: runbook([ROW_A]),
        newRunbook: runbook([ROW_A, ROW_B]),
      })
      expect(verdict).toEqual({ status: 'logged', frozen: ['hooks/b.ts'], added: 1 })
    })

    it('does not count an edited row as a new one', () => {
      const carried = ROW_A.replace(/\| \|$/, '| carried, #900 |')
      const verdict = call<Verdict>('judgeChange', {
        changedFiles: ['components/a.tsx'],
        oldRunbook: runbook([ROW_A]),
        newRunbook: runbook([carried]),
      })
      expect(verdict.status).toBe('unlogged')
    })

    it('does not count a row added outside section 9', () => {
      const elsewhere = runbook([]).replace('| 2026-12-21 | x |', '| 2026-12-21 | x |\n| 2026-12-22 | y |')
      const verdict = call<Verdict>('judgeChange', {
        changedFiles: ['lib/hooks/use-x.ts'],
        oldRunbook: runbook([]),
        newRunbook: elsewhere,
      })
      expect(verdict.status).toBe('unlogged')
    })

    it('counts a deleted file as touching the React UI', () => {
      const verdict = call<Verdict>('judgeChange', {
        changedFiles: ['components/gone.tsx'],
        oldRunbook: runbook([]),
        newRunbook: runbook([]),
      })
      expect(verdict.status).toBe('unlogged')
    })

    it('fails loudly when section 9 is gone, whatever changed', () => {
      const gone = runbook([]).replace(/## 9\. The React drift list[\s\S]*?(?=## 10\.)/, '')
      expect(call<Verdict>('judgeChange', { changedFiles: [], oldRunbook: runbook([]), newRunbook: gone }).status).toBe(
        'no-section',
      )
      expect(call<Verdict>('judgeChange', { changedFiles: ['README.md'], oldRunbook: runbook([]), newRunbook: null }).status).toBe(
        'no-section',
      )
    })
  })

  it('passes on the repository as it stands', () => {
    const result = spawnSync(process.execPath, [SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toMatch(/^check-react-freeze: /)
  })
})
