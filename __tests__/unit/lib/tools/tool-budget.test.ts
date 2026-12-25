/**
 * The tool budget (#770): a slate that costs more than the model's share for
 * tool schemas is cut in order of importance, and a slate that fits is left
 * alone.
 */

import { fitToolsToBudget, TOOL_BUDGET_ORDER, TOOL_BUDGET_RANK, UNLISTED_TOOL_BUDGET_RANK } from '@/lib/tools/tool-budget'
import { RESERVED_TOOL_NAMES } from '@/lib/constants/reserved-tool-names'
import { FORMER_TOOL_NAMES } from '@/lib/tools/former-names'
import { countToolSchemaTokens } from '@/lib/tokens/token-counter'
import { getRecommendedContextAllocation } from '@/lib/llm/model-context-data'

/** An OpenAI-shaped tool whose schema is roughly `size` characters. */
function tool(name: string, size = 1400) {
  return {
    type: 'function',
    function: { name, description: 'x'.repeat(size), parameters: { type: 'object', properties: {} } },
  }
}

const names = (tools: unknown[]) => tools.map(t => (t as { function: { name: string } }).function.name)

describe('TOOL_BUDGET_RANK', () => {
  it('names only built-in tools, by their current names', () => {
    const builtIn = new Set<string>(RESERVED_TOOL_NAMES)
    const former = new Set(Object.keys(FORMER_TOOL_NAMES))
    for (const name of Object.keys(TOOL_BUDGET_RANK)) {
      expect(builtIn.has(name)).toBe(true)
      expect(former.has(name)).toBe(false)
    }
  })

  it('lists no tool twice', () => {
    const all = TOOL_BUDGET_ORDER.flat()
    expect(new Set(all).size).toBe(all.length)
    expect(Object.keys(TOOL_BUDGET_RANK)).toHaveLength(all.length)
  })

  it('keeps the final answer, then search, then whisper, ahead of everything else', () => {
    expect(TOOL_BUDGET_ORDER[0]).toEqual(['submit_final_response', 'search', 'whisper'])
    expect(TOOL_BUDGET_ORDER[1][0]).toBe('rng')
  })

  it('ranks an unlisted tool with the reading tools', () => {
    expect(TOOL_BUDGET_RANK.doc_read_file).toBe(UNLISTED_TOOL_BUDGET_RANK)
  })
})

describe('fitToolsToBudget', () => {
  it('returns a slate that fits untouched', () => {
    const slate = [tool('doc_write_file'), tool('rng'), tool('plugin_thing')]
    const fitted = fitToolsToBudget(slate, 100_000)
    expect(fitted.kept).toEqual(slate)
    expect(fitted.withheld).toEqual([])
    expect(fitted.keptTokens).toBe(fitted.requestedTokens)
  })

  it('keeps the most important tools and stays within the budget', () => {
    const slate = [tool('doc_write_file'), tool('generate_image'), tool('rng'), tool('whisper'), tool('plugin_thing')]
    const one = countToolSchemaTokens([slate[0]])
    const fitted = fitToolsToBudget(slate, one * 2 + 20)
    // Kept in the order given, not in rank order.
    expect(names(fitted.kept)).toEqual(['rng', 'whisper'])
    expect(fitted.withheld).toEqual(['doc_write_file', 'generate_image', 'plugin_thing'])
    expect(fitted.keptTokens).toBeLessThanOrEqual(one * 2 + 20)
  })

  it('keeps search over whisper and dice when only one of them fits', () => {
    const slate = [tool('rng'), tool('search'), tool('whisper')]
    const fitted = fitToolsToBudget(slate, countToolSchemaTokens([slate[1]]) + 20)
    expect(names(fitted.kept)).toEqual(['search'])
    expect(fitted.withheld).toEqual(['rng', 'whisper'])
  })

  it('draws nothing from a lower group once a group does not fit whole', () => {
    const slate = [tool('rng', 400), tool('state', 6000), tool('list_mail', 100)]
    const fitted = fitToolsToBudget(slate, countToolSchemaTokens([slate[0]]) + countToolSchemaTokens([slate[2]]) + 20)
    expect(names(fitted.kept)).toEqual(['rng'])
    expect(fitted.withheld).toEqual(['state', 'list_mail'])
  })

  it('passes over a tool too large for what is left and keeps a smaller one of its group', () => {
    const slate = [tool('rng', 400), tool('wardrobe_wear', 6000), tool('state', 400)]
    const budget = countToolSchemaTokens([slate[0]]) + countToolSchemaTokens([slate[2]]) + 20
    const fitted = fitToolsToBudget(slate, budget)
    expect(names(fitted.kept)).toEqual(['rng', 'state'])
    expect(fitted.withheld).toEqual(['wardrobe_wear'])
  })

  it('keeps listed tools of one group in the table\'s order, not the slate\'s (alphabetical) order', () => {
    // As a slate arrives: inventory before rng. Dice still win the room.
    const slate = [tool('inventory_equip'), tool('inventory_give'), tool('inventory_list'), tool('rng'), tool('state')]
    const fitted = fitToolsToBudget(slate, countToolSchemaTokens([slate[0]]) * 2 + 20)
    expect(names(fitted.kept)).toEqual(['rng', 'state'])
  })

  it('keeps a listed reading tool ahead of an unlisted one', () => {
    const slate = [tool('plugin_a'), tool('read_conversation')]
    const fitted = fitToolsToBudget(slate, countToolSchemaTokens([slate[0]]) + 20)
    expect(names(fitted.kept)).toEqual(['read_conversation'])
  })

  it('keeps unlisted tools in the order they were built', () => {
    const slate = [tool('plugin_b'), tool('plugin_a'), tool('plugin_c')]
    const fitted = fitToolsToBudget(slate, countToolSchemaTokens([slate[0]]) * 2 + 20)
    expect(names(fitted.kept)).toEqual(['plugin_b', 'plugin_a'])
  })

  it('keeps nothing on a budget of nothing', () => {
    const fitted = fitToolsToBudget([tool('rng'), tool('whisper')], 0)
    expect(fitted.kept).toEqual([])
    expect(fitted.withheld).toEqual(['rng', 'whisper'])
  })

  it('reads the Anthropic tool shape too', () => {
    const slate = [
      { name: 'doc_write_file', description: 'x'.repeat(1400), input_schema: {} },
      { name: 'rng', description: 'x'.repeat(1400), input_schema: {} },
    ]
    const fitted = fitToolsToBudget(slate, countToolSchemaTokens([slate[0]]) + 20)
    expect(fitted.kept).toEqual([slate[1]])
    expect(fitted.withheld).toEqual(['doc_write_file'])
  })

  it('cuts a full slate to an 8,192-token model\'s tool budget (#770)', () => {
    // 36 tools of about 420 tokens each: the slate the issue measured at 15,192.
    const slate = Array.from({ length: 36 }, (_, i) => tool(`plugin_${i}`))
    const allocation = getRecommendedContextAllocation('OLLAMA', 'some-unknown-9b', { maxContext: 8192 })
    const fitted = fitToolsToBudget(slate, allocation.toolSchemas, 'OLLAMA')
    expect(fitted.requestedTokens).toBeGreaterThan(allocation.safeInputLimit)
    expect(fitted.keptTokens).toBeLessThanOrEqual(allocation.toolSchemas)
    expect(fitted.kept.length).toBeGreaterThan(0)
    expect(fitted.kept.length + fitted.withheld.length).toBe(36)
  })
})
