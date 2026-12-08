/**
 * Z.AI thinking turns (#483) — the plugin declares the rule and model facts
 * the host's `evaluateThinkingTurn` needs, so the profile editor's
 * reasoning-model warning under the `[Name]` prefill box appears for a Z.AI
 * profile that will think.
 */

import { evaluateThinkingTurn } from '@/lib/llm/thinking-turn'
import { plugin } from '@/plugins/dist/qtap-plugin-z-ai/index'

const HYBRID_REASONING_MODELS = [
  'glm-4.6',
  'glm-4.5',
  'glm-4.5-x',
  'glm-4.5-air',
  'glm-4.5-airx',
  'glm-4.5-flash',
]

function modelFacts(id: string) {
  const model = plugin.text?.getModelInfo?.().find((m) => m.id === id)
  if (!model) throw new Error(`Z.AI static model ${id} not found`)
  return model
}

function runsThinkingTurn(modelId: string, parameters: Record<string, unknown>): boolean {
  return evaluateThinkingTurn({
    rule: plugin.text?.thinkingTurnRule ?? null,
    parameters,
    model: modelFacts(modelId),
  })
}

describe('Z.AI thinking-turn facts', () => {
  it('declares the thinking option as its thinking-turn rule', () => {
    expect(plugin.text?.thinkingTurnRule).toEqual({
      optionKey: 'thinking',
      enabledValues: ['enabled'],
      disabledValues: ['disabled'],
    })
  })

  it('marks exactly the hybrid-reasoning text models as thinking by default', () => {
    const thinkers = (plugin.text?.getModelInfo?.() ?? [])
      .filter((m) => m.thinksByDefault === true)
      .map((m) => m.id)
    expect(thinkers.sort()).toEqual([...HYBRID_REASONING_MODELS].sort())
  })

  it.each(HYBRID_REASONING_MODELS)('%s thinks at the model default and when enabled, not when disabled', (id) => {
    expect(runsThinkingTurn(id, {})).toBe(true)
    expect(runsThinkingTurn(id, { thinking: '' })).toBe(true)
    expect(runsThinkingTurn(id, { thinking: 'enabled' })).toBe(true)
    expect(runsThinkingTurn(id, { thinking: 'disabled' })).toBe(false)
  })

  it('a model that does not think by default thinks only when enabled', () => {
    expect(runsThinkingTurn('glm-4-32b-0414-128k', {})).toBe(false)
    expect(runsThinkingTurn('glm-4-32b-0414-128k', { thinking: 'enabled' })).toBe(true)
  })
})
