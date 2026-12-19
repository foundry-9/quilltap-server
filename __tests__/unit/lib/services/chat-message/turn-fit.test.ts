/**
 * The pre-send fit (#770): a request past the hard limit is `over` and is
 * never sent; one between the safe limit and the hard limit is `tight`.
 */

import { ContextWindowExceededError, describeWindowOverflow, measureTurnFit } from '@/lib/services/chat-message/turn-fit'
import { computeHardInputLimit, computeSafeInputLimit } from '@/lib/llm/model-context-data'

const budget = { totalLimit: 8192, safeInputLimit: computeSafeInputLimit(8192, 2048) }
const text = (tokens: number) => 'word '.repeat(tokens)

function request(systemTokens: number, userTokens: number) {
  return [
    { role: 'system', content: text(systemTokens) },
    { role: 'user', content: text(userTokens) },
  ]
}

describe('measureTurnFit', () => {
  it('fits at or under the safe input limit', () => {
    const fit = measureTurnFit({ messages: request(500, 200), toolSchemaTokens: 300, budget })
    expect(fit.verdict).toBe('fits')
    expect(fit.estimatedInputTokens).toBe(fit.messageTokens + 300)
  })

  it('is tight between the safe limit and the hard limit', () => {
    const small = measureTurnFit({ messages: request(500, 200), toolSchemaTokens: 0, budget })
    const padding = budget.safeInputLimit - small.estimatedInputTokens + 100
    const fit = measureTurnFit({ messages: request(500, 200), toolSchemaTokens: padding, budget })
    expect(fit.estimatedInputTokens).toBeGreaterThan(budget.safeInputLimit)
    expect(fit.estimatedInputTokens).toBeLessThanOrEqual(computeHardInputLimit(8192))
    expect(fit.verdict).toBe('tight')
  })

  it('is over past the hard limit, counting the tool schemas (#770)', () => {
    // The issue's figures: 5,641 tokens of messages and 15,192 of tool schemas.
    const fit = measureTurnFit({ messages: request(500, 200), toolSchemaTokens: 15192, budget })
    expect(fit.verdict).toBe('over')
    expect(fit.hardInputLimit).toBe(computeHardInputLimit(8192))
  })

  it('never puts the hard limit under the safe limit', () => {
    const odd = { totalLimit: 1200, safeInputLimit: computeSafeInputLimit(1200, 100) }
    const fit = measureTurnFit({ messages: request(10, 10), toolSchemaTokens: 0, budget: odd })
    expect(fit.hardInputLimit).toBeGreaterThanOrEqual(fit.safeInputLimit)
  })

  it('measures the leading system messages and the closing message', () => {
    const fit = measureTurnFit({
      messages: [
        { role: 'system', content: text(400) },
        { role: 'system', content: text(100) },
        { role: 'assistant', content: text(50) },
        { role: 'user', content: text(900) },
      ],
      toolSchemaTokens: 0,
      budget,
    })
    expect(fit.systemTokens).toBeGreaterThan(fit.closingTokens / 2)
    expect(fit.closingTokens).toBeGreaterThan(fit.systemTokens)
  })
})

describe('describeWindowOverflow', () => {
  const context = { modelName: 'tiny-9b', profileName: 'Local Nine' }

  it('names the model, the profile, the sizes and the remedy', () => {
    const fit = measureTurnFit({ messages: request(9000, 200), toolSchemaTokens: 0, budget })
    const message = describeWindowOverflow(fit, context)
    expect(message).toContain('tiny-9b')
    expect(message).toContain('"Local Nine"')
    expect(message).toContain('8,192')
    expect(message).toContain('Max Context')
    expect(message).toContain('character and its standing instructions')
  })

  it('points at the message when that is the larger part', () => {
    const fit = measureTurnFit({ messages: request(200, 9000), toolSchemaTokens: 0, budget })
    expect(describeWindowOverflow(fit, context)).toContain('Your message')
  })

  it('rides on an error the stream reports by name', () => {
    const fit = measureTurnFit({ messages: request(9000, 200), toolSchemaTokens: 0, budget })
    const error = new ContextWindowExceededError('too big', fit)
    expect(error.name).toBe('ContextWindowExceededError')
    expect(error.fit).toBe(fit)
  })
})
