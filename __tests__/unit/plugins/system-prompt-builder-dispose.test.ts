/**
 * @jest-environment node
 *
 * `createSystemPromptPlugin` (`@quilltap/plugin-sdk/runtime`) keeps the
 * `dispose` it is given (#580): contract 1 calls a capability export's
 * `dispose()` when the plugin leaves the registry, and a plugin built on the
 * builder had no way to reach it.
 */

import { describe, expect, it, jest } from '@jest/globals'
import type { SystemPromptData } from '@quilltap/plugin-sdk'
import { createSystemPromptPlugin } from '@quilltap/plugin-sdk/runtime'

const metadata = { pluginId: 'brass-prompts', displayName: 'Brass Prompts', description: 'Prompts for testing' }
const prompts: SystemPromptData[] = [
  { name: 'ENGINEER', content: 'You are {{char}}, a ship’s engineer.', modelHint: 'ANY', category: 'CREATIVE' },
]

describe('createSystemPromptPlugin', () => {
  it('keeps a dispose passed to it, and calls it when the plugin is disposed', async () => {
    const dispose = jest.fn(async () => undefined)
    const plugin = createSystemPromptPlugin({ metadata, prompts, dispose })
    expect(typeof plugin.dispose).toBe('function')
    await plugin.dispose!()
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('gives no dispose when none is passed', () => {
    const plugin = createSystemPromptPlugin({ metadata, prompts })
    expect('dispose' in plugin).toBe(false)
  })

  it('still keeps initialize', async () => {
    const initialize = jest.fn(() => undefined)
    const plugin = createSystemPromptPlugin({ metadata, prompts, initialize })
    await plugin.initialize!()
    expect(initialize).toHaveBeenCalledTimes(1)
  })
})
