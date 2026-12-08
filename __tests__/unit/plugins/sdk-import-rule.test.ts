/**
 * @jest-environment node
 */

/**
 * The host imports the plugin contract and nothing else of the SDK
 * (refactor-4-17-plugin-contract.md §5.1, §7 Phase 5).
 *
 * ESLint's `no-restricted-imports` forbids `@quilltap/plugin-sdk/*` (any
 * subpath) and the two packages the SDK replaces in `lib/`, `app/`,
 * `components/`, `proxy.ts` and `instrumentation.ts`, and lets the contract
 * itself through. One file gets one setting for the rule, so the patterns
 * ride in every block of `eslint.config.mjs` that sets it; this lints the
 * same snippet as a file in each kind of place.
 *
 * ESLint's flat config is an ES module, so it runs in a plain Node child.
 */

import { spawnSync } from 'node:child_process'
import path from 'node:path'

const REPO_ROOT = path.resolve(__dirname, '../../..')

const SNIPPET = [
  "import { a } from '@quilltap/plugin-sdk'",
  "import { b } from '@quilltap/plugin-sdk/runtime'",
  "import { c } from '@quilltap/plugin-sdk/testing'",
  "import { d } from '@quilltap/plugin-types'",
  "import { e } from '@quilltap/plugin-utils/openai-compatible'",
  'export const all = [a, b, c, d, e]',
  '',
].join('\n')

/** Where the snippet is pretended to live: each layer, an app route, a client component, the loose files. */
const FILES = [
  'lib/utils/sdk-door-probe.ts',
  'lib/plugins/sdk-door-probe.ts',
  'lib/services/sdk-door-probe.ts',
  'app/api/v1/sdk-door-probe/route.ts',
  'app/sdk-door-probe/page.tsx',
  'components/sdk-door-probe.tsx',
  'proxy.ts',
  'instrumentation.ts',
]

/** Lines of the snippet `no-restricted-imports` reports, per file. */
function restrictedLines(): Record<string, number[]> {
  const script = `
import { ESLint } from 'eslint';
const eslint = new ESLint({ cwd: process.cwd() });
const files = ${JSON.stringify(FILES)};
const out = {};
for (const filePath of files) {
  const [result] = await eslint.lintText(${JSON.stringify(SNIPPET)}, { filePath });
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

describe('the plugin SDK import rule', () => {
  it('allows the contract and forbids every other SDK entry and both old packages, in every host place', () => {
    const lines = restrictedLines()
    for (const file of FILES) {
      expect({ file, lines: lines[file] }).toEqual({ file, lines: [2, 3, 4, 5] })
    }
  }, 120_000)
})
