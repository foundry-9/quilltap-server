/**
 * @jest-environment node
 *
 * Refactor 4.17, spec 2 Phase 4: OpenRouter's SDK is gone from the tree. The
 * plugin and the host's pricing fetch speak to OpenRouter over bounded `fetch`
 * calls (#484), and the package is no root dependency, Jest mapping, Next.js
 * external or traced file. This fails when the name comes back in a
 * `package.json`, a Jest or Next.js config, a source file, a test or a
 * committed plugin bundle.
 */
import { readSourceFiles } from '../../helpers/source-tree'

const SELF = '__tests__/unit/plugins/openrouter-sdk-removed-guard.test.ts'
const PACKAGE_NAME = ['@openrouter', 'sdk'].join('/')

describe('the OpenRouter SDK is not in the tree', () => {
  const files = readSourceFiles({
    roots: [
      'app',
      'components',
      'hooks',
      'lib',
      'migrations',
      'packages',
      'plugins',
      'scripts',
      'types',
      '__mocks__',
      '__tests__',
      'instrumentation.ts',
      'jest.config.ts',
      'jest.integration.config.ts',
      'jest.setup.ts',
      'next.config.js',
      'package.json',
      'proxy.ts',
      'server.ts',
    ],
    extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json'],
    includeTests: true,
    exclude: [SELF, /(^|\/)package-lock\.json$/],
  })

  it('scans the configs, the sources and the bundles', () => {
    const rels = files.map((f) => f.rel)
    for (const must of [
      'package.json',
      'jest.config.ts',
      'jest.integration.config.ts',
      'next.config.js',
      'lib/llm/pricing-fetcher.ts',
      'plugins/dist/qtap-plugin-openrouter/openrouter-api.ts',
      'plugins/dist/qtap-plugin-openrouter/index.js',
      'scripts/lib/plugin-build.ts',
    ]) {
      expect(rels).toContain(must)
    }
  })

  it('names the package nowhere', () => {
    const offending = files
      .filter((f) => f.text.includes(PACKAGE_NAME))
      .map((f) => f.rel)
    expect(offending).toEqual([])
  })
})
