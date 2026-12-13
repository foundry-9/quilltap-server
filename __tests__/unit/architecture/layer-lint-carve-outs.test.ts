/**
 * @jest-environment node
 */

/**
 * The ESLint layer rule honours path rules that sit inside a higher layer's
 * directory (#554).
 *
 * `architecture/layers.json` puts `lib/api/contract/**` in the data layer and
 * `lib/api/contract/errors.ts` in core, inside `lib/api` (api layer); it puts
 * `lib/profiles/names.ts` in core, inside `lib/profiles` (domain); and an
 * `app/api/` route may import other `app/api/` modules though `app/**` is ui.
 * `no-restricted-imports`' `group` patterns could not re-include a path whose
 * parent directory was forbidden, so these carve-outs were reported as layer
 * violations. This lints a snippet as a file in each place and checks that the
 * carve-out passes while its forbidden neighbour still fails.
 *
 * ESLint's flat config is an ES module, so it runs in a plain Node child.
 */

import { spawnSync } from 'node:child_process'
import path from 'node:path'

const REPO_ROOT = path.resolve(__dirname, '../../..')

interface Probe {
  filePath: string
  allowed: string[]
  forbidden: string[]
}

const PROBES: Probe[] = [
  {
    filePath: 'lib/database/layer-carve-out-probe.ts',
    allowed: ['@/lib/api/contract/schemas', '@/lib/api/contract/errors', '@/lib/api/contract', '@/lib/utils/x'],
    forbidden: ['@/lib/api/responses', '@/lib/api', '@/lib/profiles', '@/lib/api/contract-ish'],
  },
  {
    filePath: 'lib/utils/layer-carve-out-probe.ts',
    allowed: ['@/lib/api/contract/errors', '@/lib/profiles/names', '@/lib/profiles/kinds'],
    forbidden: ['@/lib/api/contract/schemas', '@/lib/profiles', '@/lib/profiles/other', '@/lib/database/x'],
  },
  {
    filePath: 'app/api/v1/layer-carve-out-probe/route.ts',
    allowed: ['@/app/api/v1/other/route', '@/lib/api/responses'],
    forbidden: ['@/app/salon/page', '@/components/x'],
  },
  {
    filePath: 'lib/services/layer-carve-out-probe.ts',
    allowed: ['@/lib/profiles/x'],
    forbidden: ['@/lib/api/x', '@/lib/foo/routes/bar', '@/lib/foo/bar-route', '@/app/x'],
  },
]

function snippet(p: Probe): string {
  return [...p.allowed, ...p.forbidden].map((s, i) => `import x${i} from '${s}'`).join('\n') + '\n'
}

/** Line numbers `no-restricted-imports` reports, per probe file. */
function restrictedLines(): Record<string, number[]> {
  const inputs = PROBES.map((p) => ({ filePath: p.filePath, text: snippet(p) }))
  const script = `
import { ESLint } from 'eslint';
const eslint = new ESLint({ cwd: process.cwd() });
const inputs = ${JSON.stringify(inputs)};
const out = {};
for (const { filePath, text } of inputs) {
  const [result] = await eslint.lintText(text, { filePath });
  out[filePath] = result.messages.filter((m) => m.ruleId === 'no-restricted-imports').map((m) => m.line);
}
process.stdout.write(JSON.stringify(out));
`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120_000,
  })
  try {
    return JSON.parse(child.stdout) as Record<string, number[]>
  } catch {
    throw new Error(`eslint child failed (status ${child.status}): ${child.stdout}\n${child.stderr}`)
  }
}

describe('the ESLint layer rule and carve-outs inside a higher directory', () => {
  it('lets a lower-layer path rule through and still forbids its neighbours', () => {
    const lines = restrictedLines()
    for (const p of PROBES) {
      const expected = p.forbidden.map((_, i) => p.allowed.length + i + 1)
      expect({ file: p.filePath, lines: lines[p.filePath] }).toEqual({ file: p.filePath, lines: expected })
    }
  }, 120_000)
})
