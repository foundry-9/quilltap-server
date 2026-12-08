/**
 * @jest-environment node
 */

/**
 * The run-time surface of each plugin SDK entry
 * (refactor-4-17-plugin-contract.md §5.1, §5.3, §7 Phase 5).
 *
 * A snapshot of every value each entry exports, so a change to what a plugin
 * can import is seen in review: removing or renaming one is a contract break
 * (a new major and a new `CONTRACT_VERSION`), adding one is a minor. Types
 * are erased at run time and are held by the type-check instead. The lent
 * copies in `plugins/dist/_sdk/` export the same values as their sources.
 */

import path from 'node:path'
import * as contract from '@quilltap/plugin-sdk'
import * as runtime from '@quilltap/plugin-sdk/runtime'
import * as openaiCompatible from '@quilltap/plugin-sdk/openai-compatible'
import * as testing from '@quilltap/plugin-sdk/testing'

const exported = (mod: object) => Object.keys(mod).filter((key) => key !== '__esModule').sort()

describe('the plugin SDK surface', () => {
  it('the contract (`.`)', () => {
    expect(exported(contract)).toMatchSnapshot()
  })

  it('`/runtime`', () => {
    expect(exported(runtime)).toMatchSnapshot()
  })

  it('`/openai-compatible`', () => {
    expect(exported(openaiCompatible)).toMatchSnapshot()
  })

  it('`/testing`', () => {
    expect(exported(testing)).toMatchSnapshot()
  })

  it('contract 1 dropped what the host never loaded', () => {
    const all = new Set([...exported(contract), ...exported(runtime)])
    for (const gone of [
      'PluginError',
      'ApiKeyError',
      'RateLimitError',
      'BUILTIN_TOOL_NAMES',
      'getBuiltinToolNames',
      '__injectCoreLoggerFactory',
      '__injectQuilltapVersion',
      'convertOpenAIToAnthropicFormat',
      'PLUGIN_TYPES_VERSION',
      'PLUGIN_UTILS_VERSION',
      'createRoleplayTemplatePlugin',
    ]) {
      expect({ gone, present: all.has(gone) }).toEqual({ gone, present: false })
    }
  })

  it('the lent copies export what their sources export', () => {
    const dist = path.resolve(__dirname, '../../../plugins/dist/_sdk')
    const lentIndex = jest.requireActual(path.join(dist, 'index.js')) as object
    expect(exported(lentIndex)).toEqual(exported(contract))
  })
})
