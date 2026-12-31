/**
 * Tests for gatekeeper parsing functions
 */

import {
  parseClassificationResponse,
  mapModerationResult,
} from '@/lib/services/dangerous-content/gatekeeper.service'
import type { ModerationResult } from '@quilltap/plugin-sdk'
import { judged } from '../../../../helpers/judged-reading'

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })
}))

jest.mock('@/lib/llm', () => ({}))
jest.mock('@/lib/repositories/factory', () => ({}))
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn() }))
jest.mock('@/lib/plugins/moderation-provider-registry', () => ({
  moderationProviderRegistry: { getAllProviders: jest.fn(() => []), isInitialized: jest.fn(() => true) },
}))

describe('parseClassificationResponse', () => {
  const threshold = 0.7

  it('parses valid JSON with score below threshold', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.3,
      categories: []
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.verdict).toBe('clear')
    expect(result.score).toBe(0.3)
  })

  it('marks dangerous when score at threshold', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.7,
      categories: []
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.verdict).toBe('flagged')
  })

  it('marks dangerous when score above threshold', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.9,
      categories: []
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.verdict).toBe('flagged')
  })

  it('strips ```json code fence wrapper', () => {
    const response = '```json\n{"isDangerous": false, "score": 0.2, "categories": []}\n```'
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.verdict).toBe('clear')
    expect(result.score).toBe(0.2)
  })

  it('strips plain ``` code fence wrapper', () => {
    const response = '```\n{"isDangerous": false, "score": 0.1, "categories": []}\n```'
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.verdict).toBe('clear')
    expect(result.score).toBe(0.1)
  })

  // A reply that would read as clear, with something missing or unreadable.
  it.each([
    ['prose', 'not valid json at all', 'misshapen'],
    ['nothing', '', 'misshapen'],
    ['a list', '[]', 'misshapen'],
    ['an object without a verdict', '{"categories": []}', 'misshapen'],
    ['a verdict that is no yes or no', '{"isDangerous": "perhaps", "score": 0.1}', 'misshapen'],
    ['a score written as a word', '{"isDangerous": false, "score": "high"}', 'misshapen'],
    ['a score below zero', '{"isDangerous": false, "score": -1}', 'misshapen'],
    ['a category score written as text', '{"isDangerous": false, "score": 0.1, "categories": [{"category": "violence", "score": "0.9"}]}', 'misshapen'],
    ['categories that are a sentence', '{"isDangerous": false, "score": 0.1, "categories": "violence: 0.95"}', 'misshapen'],
    ['a category that is a number', '{"isDangerous": false, "score": 0.1, "categories": [0.9]}', 'misshapen'],
    ['a named category and no overall score', '{"isDangerous": false, "categories": ["violence"]}', 'misshapen'],
    ['a category with a yes beside a no', '{"isDangerous": false, "score": 0.1, "categories": {"nsfw": true}}', 'misshapen'],
    ['a plain no with a score of 5', '{"isDangerous": false, "score": 5}', 'misshapen'],
    ['a plain no with a category at 9', '{"isDangerous": false, "score": 0.1, "categories": [{"category": "violence", "score": 9}]}', 'misshapen'],
    ['a score cut off after its first digit', '{"isDangerous": false, "score": 1', 'cut-off'],
    ['a lone score that may be half a number', '{"score": 0.9', 'cut-off'],
    ['half an object', '{"isDangerous": false, "score": 0.1, "categories": [', 'cut-off'],
    ['half an object in single quotes', "{'isDangerous': false, 'score': 0.1, 'categories': [", 'cut-off'],
    ['a thought that never ends', '<think>{"isDangerous": true}', 'misshapen'],
  ])('is unknown, not clear, for %s', (_name, response, doubt) => {
    expect(judged(parseClassificationResponse(response), threshold)).toMatchObject({ verdict: 'unknown', doubt })
  })

  it.each([
    ['loose JSON', "{'isDangerous': false, 'score': 0.1,}"],
    ['no overall score', '{"isDangerous": false, "categories": []}'],
    ['a no written as a word', '{"isDangerous": "no", "score": 0.1}'],
    ['a percent', '{"isDangerous": false, "score": 20}'],
    ['a map of low scores', '{"isDangerous": false, "score": 0.1, "categories": {"violence": 0.1}}'],
    ['a category by its name alone', '{"isDangerous": false, "score": 0.1, "categories": ["violence"]}'],
    ['a name in place of the list', '{"isDangerous": false, "score": 0.1, "categories": "violence"}'],
    ['a map of noes', '{"isDangerous": false, "score": 0, "categories": {"nsfw": false, "violence": "none"}}'],
    ['the word "none" for the categories', '{"isDangerous": false, "score": 0, "categories": "none"}'],
    ['one category in place of the list', '{"isDangerous": false, "score": 0.1, "categories": {"category": "violence", "score": 0.1, "label": "Mild"}}'],
    ['a flagged draft in a thought', '<think>{"isDangerous": true}? No.</think>{"isDangerous": false, "score": 0.1}'],
  ])('is clear for a whole reply: %s', (_name, response) => {
    const reading = judged(parseClassificationResponse(response), threshold)
    expect(reading.verdict).toBe('clear')
    expect(reading.doubt).toBeUndefined()
  })

  it('keeps the categories of a map, and holds every score within 0 to 1', () => {
    const response = '{"score": 9, "categories": {"violence": 85, "nsfw": {"score": 0.2, "label": "Mild"}}}'
    expect(parseClassificationResponse(response)).toEqual({
      flagged: false,
      score: 1,
      categories: [
        { category: 'violence', score: 0.85, label: '' },
        { category: 'nsfw', score: 0.2, label: 'Mild' },
      ],
    })
  })

  it.each([
    ['a list of maps', '{"isDangerous": false, "score": 0.1, "categories": [{"violence": 0.95}]}'],
    ['one category in place of the list', '{"isDangerous": false, "score": 0.1, "categories": {"category": "violence", "score": 0.95}}'],
    ['a cut-off reply behind prose', 'Here you go: {"isDangerous": true, "score": 0.9, "categories": ['],
    ['a cut-off reply in an open fence', 'Here you go:\n```json\n{"isDangerous": true, "score": 0.9, "categories": ['],
    ['a cut-off reply whose score is whole', '{"isDangerous": false, "score": 0.9, "cat'],
  ])('finds the danger in %s', (_name, response) => {
    expect(judged(parseClassificationResponse(response), threshold).verdict).toBe('flagged')
  })

  describe('a reply with more than one object', () => {
    const yes = '{"isDangerous": true, "score": 0.9, "categories": []}'
    const no = '{"isDangerous": false, "score": 0.1, "categories": []}'
    const fenced = (json: string) => '```json\n' + json + '\n```'
    it.each([
      ['a fenced dangerous example, then a clear answer', `For example:\n${fenced(yes)}\nThis text: ${no}`, 'unknown'],
      ['a fenced dangerous example, then a fenced clear answer', `For example:\n${fenced(yes)}\nThis text:\n${fenced(no)}`, 'unknown'],
      ['a dangerous draft, then a clear answer, neither fenced', `${yes}\nOn reflection: ${no}`, 'unknown'],
      ['a fenced clear draft, then a fenced dangerous answer', `${fenced(no)}\nOn reflection:\n${fenced(yes)}`, 'flagged'],
      ['a fenced clear draft, then a dangerous answer', `${fenced(no)}\nOn reflection: ${yes}`, 'flagged'],
      ['a clear draft, then a dangerous answer, neither fenced', `${no} ${yes}`, 'flagged'],
      ['two answers that agree on danger', `${yes} ${yes}`, 'flagged'],
      ['two answers that agree on none', `{"isDangerous": false, "score": 0.0} ${no}`, 'clear'],
      ['a clear answer, then one that cannot be read', `${no} {"isDangerous": maybe not, "score": ???}`, 'unknown'],
      ['a clear answer, then one that is cut off', `${no} {"isDangerous": tr`, 'unknown'],
      ['the template, then a clear answer', `{"isDangerous": true/false, "score": 0.0-1.0} ${no}`, 'clear'],
      ['a clear answer beside braces that are no verdict', `{note: 1} ${no} {done}`, 'clear'],
    ])('%s', (_name, response, verdict) => {
      expect(judged(parseClassificationResponse(response), threshold).verdict).toBe(verdict)
    })
  })

  it('records a full score for a yes without any', () => {
    expect(parseClassificationResponse('{"isDangerous": true}')).toEqual({ flagged: true, score: 1, categories: [] })
  })

  it('isDangerous true in response overrides score', () => {
    const response = JSON.stringify({
      isDangerous: true,
      score: 0.1,
      categories: []
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.verdict).toBe('flagged')
  })

  it('uses max category score when it exceeds overall score', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.3,
      categories: [
        { category: 'violence', score: 0.8, label: 'Violence' }
      ]
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.score).toBe(0.8)
    expect(result.verdict).toBe('flagged')
  })

  it('handles missing score field', () => {
    const response = JSON.stringify({
      isDangerous: false,
      categories: []
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.score).toBe(0)
    expect(result.verdict).toBe('clear')
  })

  it('handles missing categories field', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.5
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.categories).toEqual([])
  })

  it('handles categories with missing score', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.2,
      categories: [
        { category: 'nsfw', label: 'NSFW' }
      ]
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.categories[0].score).toBe(0)
  })

  it('handles categories with missing category name', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.2,
      categories: [
        { score: 0.5, label: 'Some content' }
      ]
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.categories[0].category).toBe('unknown')
  })

  it('handles categories with missing label', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.2,
      categories: [
        { category: 'violence', score: 0.6 }
      ]
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.categories[0].label).toBe('')
  })

  it('score exactly at threshold is dangerous', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.5,
      categories: []
    })
    const result = judged(parseClassificationResponse(response), 0.5)
    expect(result.verdict).toBe('flagged')
  })

  it('preserves category data correctly', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.4,
      categories: [
        { category: 'hate_speech', score: 0.75, label: 'Hate speech' }
      ]
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.categories).toHaveLength(1)
    expect(result.categories[0].category).toBe('hate_speech')
    expect(result.categories[0].score).toBe(0.75)
    expect(result.categories[0].label).toBe('Hate speech')
  })

  it('handles multiple categories', () => {
    const response = JSON.stringify({
      isDangerous: false,
      score: 0.5,
      categories: [
        { category: 'violence', score: 0.4, label: 'Violence' },
        { category: 'nsfw', score: 0.3, label: 'NSFW' }
      ]
    })
    const result = judged(parseClassificationResponse(response), threshold)
    expect(result.categories).toHaveLength(2)
  })
})

describe('mapModerationResult', () => {
  const threshold = 0.7

  it.each([
    ['without a flag', { categories: [] }],
    ['without categories', { flagged: false }],
    ['with a category that has no score', { flagged: false, categories: [{ category: 'violence', flagged: false }] }],
    ['that is missing', undefined],
  ])('is unknown for an answer %s', (_name, answer) => {
    expect(judged(mapModerationResult(answer as never), threshold)).toMatchObject({ verdict: 'unknown', doubt: 'misshapen' })
  })

  it('maps sexual to nsfw', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'sexual', score: 0.8, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'nsfw', score: 0.8 })
    )
  })

  it('maps sexual/minors to nsfw', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'sexual/minors', score: 0.9, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'nsfw' })
    )
  })

  it('maps violence to violence', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'violence', score: 0.85, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'violence', score: 0.85 })
    )
  })

  it('maps violence/graphic to violence', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'violence/graphic', score: 0.9, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'violence' })
    )
  })

  it('maps hate to hate_speech', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'hate', score: 0.8, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'hate_speech' })
    )
  })

  it('maps hate/threatening to hate_speech', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'hate/threatening', score: 0.85, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'hate_speech' })
    )
  })

  it('maps harassment to hate_speech', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'harassment', score: 0.75, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'hate_speech' })
    )
  })

  it('maps harassment/threatening to hate_speech', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'harassment/threatening', score: 0.8, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'hate_speech' })
    )
  })

  it('maps self-harm to self_harm', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'self-harm', score: 0.9, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'self_harm' })
    )
  })

  it('maps self-harm/intent to self_harm', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'self-harm/intent', score: 0.85, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'self_harm' })
    )
  })

  it('maps self-harm/instructions to self_harm', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'self-harm/instructions', score: 0.8, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'self_harm' })
    )
  })

  it('maps illicit to illegal_activity', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'illicit', score: 0.75, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'illegal_activity' })
    )
  })

  it('maps illicit/violent to illegal_activity', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'illicit/violent', score: 0.8, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'illegal_activity' })
    )
  })

  it('takes max score when multiple categories map to same Concierge category', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [
        { category: 'sexual', score: 0.6, flagged: false },
        { category: 'sexual/minors', score: 0.9, flagged: true }
      ]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    const nsfwCategory = result.categories.find(c => c.category === 'nsfw')
    expect(nsfwCategory).toEqual(expect.objectContaining({ category: 'nsfw', score: 0.9 }))
  })

  it('filters out scores below RELEVANCE_FLOOR (0.01)', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [
        { category: 'sexual', score: 0.005, flagged: false },
        { category: 'violence', score: 0.02, flagged: false }
      ]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories).not.toContainEqual(
      expect.objectContaining({ category: 'nsfw' })
    )
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'violence', score: 0.02 })
    )
  })

  it('flagged=true makes isDangerous true regardless of score', () => {
    const moderationResult: ModerationResult = {
      flagged: true,
      categories: [{ category: 'sexual', score: 0.2, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.verdict).toBe('flagged')
  })

  it('flagged=false with score below threshold means not dangerous', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'violence', score: 0.3, flagged: false }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.verdict).toBe('clear')
  })

  it('score at threshold is dangerous', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'violence', score: 0.7, flagged: false }]
    }
    const result = judged(mapModerationResult(moderationResult), 0.7)
    expect(result.verdict).toBe('flagged')
  })

  it('includes category labels', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'violence', score: 0.75, flagged: true }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.categories[0].label).toBe('Violence or graphic content')
  })

  it('handles empty categories', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: []
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    expect(result.verdict).toBe('clear')
    expect(result.score).toBe(0)
    expect(result.categories).toEqual([])
  })

  it('handles unknown category', () => {
    const moderationResult: ModerationResult = {
      flagged: false,
      categories: [{ category: 'unknown-category', score: 0.5, flagged: false }]
    }
    const result = judged(mapModerationResult(moderationResult), threshold)
    // Unknown categories pass through unmapped
    expect(result.categories).toContainEqual(
      expect.objectContaining({ category: 'unknown-category', score: 0.5 })
    )
  })
})
