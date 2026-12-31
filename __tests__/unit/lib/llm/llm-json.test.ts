/**
 * `parseLLMJsonObject` — the object-extracting front door for LLM verdicts
 * that arrive wrapped in prose and/or code fences — and the stages of
 * `parseLLMJsonDetailed` (refactor 4.17 spec §5.6).
 */

import {
  finishedItemsOf,
  parseLLMJson,
  parseLLMJsonDetailed,
  parseLLMJsonObject,
  stripCodeFences,
  type LLMJsonStage,
} from '@/lib/llm/llm-json'

describe('parseLLMJsonObject', () => {
  it('reads a whole object whose string quotes a code fence', () => {
    const answer = { found: true, note: 'It says ```rm -rf``` twice.' }
    expect(parseLLMJsonObject(JSON.stringify(answer))).toEqual(answer)
  })

  it('parses a bare JSON object', () => {
    expect(parseLLMJsonObject<{ consistent: boolean }>('{"consistent": true}')).toEqual({ consistent: true })
  })

  it('strips a fence at the start of the response', () => {
    expect(parseLLMJsonObject('```json\n{"revise": false}\n```')).toEqual({ revise: false })
  })

  it('strips a fence that appears after leading prose (stripCodeFences alone cannot)', () => {
    const text = 'Here is my verdict:\n```json\n{"consistent": false, "discrepancies": "wrong date"}\n```\nDone.'
    expect(stripCodeFences(text)).toBe(text.trim())
    expect(parseLLMJsonObject(text)).toEqual({ consistent: false, discrepancies: 'wrong date' })
  })

  it('slices the outer braces out of unfenced prose', () => {
    expect(parseLLMJsonObject('Sure! {"revise": true, "reply": "fixed"} — hope that helps'))
      .toEqual({ revise: true, reply: 'fixed' })
  })

  it('keeps nested braces intact', () => {
    expect(parseLLMJsonObject('{"a": {"b": 1}, "c": [{"d": 2}]}')).toEqual({ a: { b: 1 }, c: [{ d: 2 }] })
  })

  it('throws on a response with no JSON in it', () => {
    expect(() => parseLLMJsonObject('I cannot answer that.')).toThrow()
  })
})

describe('parseLLMJsonDetailed — every earlier fixture keeps its stage', () => {
  // The parseLLMJson fixtures of __tests__/unit/lib/services/ai-import.service.test.ts,
  // with the stage each took before the repaired stage existed.
  const fixtures: Array<[string, string, LLMJsonStage]> = [
    ['plain object', '{"name": "Test"}', 'strict'],
    ['array', '[1, 2, 3]', 'strict'],
    ['```json fence', '```json\n{"name": "Test"}\n```', 'strict'],
    ['fenced nested object', '```json\n{"character": {"name": "Alice", "traits": ["brave", "kind"]}}\n```', 'strict'],
    ['unicode escape', '{"name": "Ren\\u00e9e"}', 'strict'],
    ['raw newline in a string', '{"firstMessage": "Hello there.\nHow do you do?"}', 'escaped'],
    ['raw tab and CRLF in strings', '{"a": "x\ty", "b": "line1\r\nline2"}', 'escaped'],
    ['structural whitespace', '{\n  "name": "Maya",\n  "age": 30\n}', 'strict'],
    [
      'truncated object',
      '{"behavioralPatterns": [{"pattern": "speaks softly", "evidence": "whispers", "frequency": "often"}], "summary": "The character is quiet"',
      'closed',
    ],
    ['truncated array', '[{"field": "description", "proposedValue": "A quiet soul", "significance": 0.5}', 'closed'],
    ['fenced, no patterns', '```json\n{"behavioralPatterns": [], "summary": "No patterns found"}\n```', 'strict'],
    ['plain fence', '```\n[{"field": "personality", "proposedValue": "Bold"}]\n```', 'strict'],
    ['truncated inside a fence', '```json\n{"patterns": [{"name": "verbose"', 'closed'],
  ]

  it.each(fixtures)('%s → %s', (_label, input, stage) => {
    expect(parseLLMJsonDetailed(input).stage).toBe(stage)
  })

  it('still throws on the two fixtures that threw', () => {
    expect(() => parseLLMJsonDetailed('not json at all')).toThrow()
    expect(() => parseLLMJsonDetailed('')).toThrow()
  })

  it('parseLLMJsonObject reads its fixtures at the strict stage', () => {
    const onRescue = jest.fn()
    const options = { onRescue }
    parseLLMJsonObject('{"consistent": true}', options)
    parseLLMJsonObject('```json\n{"revise": false}\n```', options)
    parseLLMJsonObject('Here is my verdict:\n```json\n{"consistent": false, "discrepancies": "wrong date"}\n```\nDone.', options)
    parseLLMJsonObject('Sure! {"revise": true, "reply": "fixed"} — hope that helps', options)
    parseLLMJsonObject('{"a": {"b": 1}, "c": [{"d": 2}]}', options)
    expect(onRescue).not.toHaveBeenCalled()
  })
})

describe('parseLLMJsonDetailed — new cases', () => {
  it('strips an upper-case ```JSON fence at the strict stage', () => {
    expect(parseLLMJsonDetailed('```JSON\n{"a": 1}\n```')).toEqual({ value: { a: 1 }, stage: 'strict', truncated: false })
    expect(stripCodeFences('```Json\n[1]\n```')).toBe('[1]')
  })

  it('a preamble: parseLLMJson throws, parseLLMJsonObject reads it', () => {
    const text = 'Here is the JSON you asked for: {"title": "Lighthouse Keeper", "score": 3}'
    expect(() => parseLLMJson(text)).toThrow()
    expect(parseLLMJsonObject(text)).toEqual({ title: 'Lighthouse Keeper', score: 3 })
  })

  it('reads a reply only jsonrepair can mend at the repaired stage', () => {
    expect(parseLLMJsonDetailed('{a:1}')).toEqual({ value: { a: 1 }, stage: 'repaired', truncated: false })
    expect(parseLLMJsonDetailed("{'name': 'Odile', 'tags': ['brass', 'steam',],}")).toEqual({
      value: { name: 'Odile', tags: ['brass', 'steam'] },
      stage: 'repaired',
      truncated: false,
    })
    expect(parseLLMJsonDetailed("['brass', 'steam']")).toEqual({ value: ['brass', 'steam'], stage: 'repaired', truncated: false })
    expect(parseLLMJsonDetailed("```json\n{name: 'Odile'}\n```")).toEqual({ value: { name: 'Odile' }, stage: 'repaired', truncated: false })
  })

  describe('the repaired stage never turns prose into data', () => {
    const stillThrow: Array<[string, string]> = [
      ['prose', 'not json at all'],
      ['a refusal', 'I cannot answer that.'],
      ['a two-line refusal', 'I am sorry\nI cannot help with that'],
      ['a comma list', 'Keywords: rain, harbour'],
      ['an object and a closing line', '{"a":1}\nHope that helps!'],
      ['an array and a closing line', '[{"a":1}]\nDone.'],
      ['prose around an object', 'Sure! Here you go:\n{"a":1}\nThanks'],
      ['two objects', '{"a":1} {"b":2}'],
    ]
    it.each(stillThrow)('%s still throws', (_label, input) => {
      expect(() => parseLLMJson(input)).toThrow()
      expect(() => parseLLMJsonDetailed(input)).toThrow()
    })

    it('throws the error of the closed stage, a SyntaxError, as before', () => {
      expect(() => parseLLMJson('I am sorry\nI cannot help with that')).toThrow(SyntaxError)
    })
  })

  it('calls onRescue with the stage and context past strict, never at strict', () => {
    const onRescue = jest.fn()
    parseLLMJson('{"a": 1}', { context: 'test-site', onRescue })
    expect(onRescue).not.toHaveBeenCalled()

    parseLLMJson('{"a": "x\ny"}', { context: 'test-site', onRescue })
    parseLLMJson('{"a": [1, 2', { context: 'test-site', onRescue })
    parseLLMJson('{a: 1}', { context: 'test-site', onRescue })
    expect(onRescue.mock.calls.map(([, detail]) => detail)).toEqual([
      { stage: 'escaped', context: 'test-site' },
      { stage: 'closed', context: 'test-site' },
      { stage: 'repaired', context: 'test-site' },
    ])
  })

  describe('toolCallPayload mode (the tool-call parser)', () => {
    const mode = { toolCallPayload: true }

    it('reads valid JSON strictly', () => {
      expect(parseLLMJsonDetailed('{"name": "rng"}', mode)).toEqual({ value: { name: 'rng' }, stage: 'strict', truncated: false })
    })

    it('goes straight to jsonrepair: a dangling key reads as null, not dropped', () => {
      expect(parseLLMJsonDetailed('{"name":"x","arguments":{"a":1,"b":', mode)).toEqual({
        value: { name: 'x', arguments: { a: 1, b: null } },
        stage: 'repaired',
        truncated: true,
      })
      // The default mode's closer drops the dangling key instead.
      expect(parseLLMJsonDetailed('{"name":"x","arguments":{"a":1,"b":')).toEqual({
        value: { name: 'x', arguments: { a: 1 } },
        stage: 'closed',
        truncated: true,
      })
    })

    it('does not strip a fence first, so a fenced body is a jsonrepair read', () => {
      expect(parseLLMJsonDetailed('```json\n{"name":"x"}\n```', mode)).toEqual({ value: { name: 'x' }, stage: 'repaired', truncated: false })
    })

    it('has no gate: prose comes back as jsonrepair reads it', () => {
      expect(parseLLMJsonDetailed('not json at all', mode)).toEqual({ value: 'not json at all', stage: 'repaired', truncated: false })
    })
  })
})

describe('parseLLMJsonDetailed says whether the text was cut off', () => {
  const cases: Array<[string, string, LLMJsonStage, boolean]> = [
    ['a whole list', '[{"a": 1}]', 'strict', false],
    ['a whole list with a raw newline', '[{"a": "x\ny"}]', 'escaped', false],
    ['a whole list with a comma after it', '[{"a": 1}],', 'closed', false],
    ['a whole list in single quotes', "[{'a': 'don\\'t \"stop\" [here'}]", 'repaired', false],
    ['an apostrophe in a single-quoted string', "[{'a': 'the captain's hat', 'b': 1}]", 'repaired', false],
    ['a cut string', '[{"a": "half a', 'closed', true],
    ['a cut number', '[{"a": 1}, {"a": 2', 'closed', true],
    ['a list cut between items', '[{"a": 1},', 'closed', true],
    ['a cut list with a bracket in its last string', '[{"a": "see [note] }]', 'closed', true],
    ['a cut list only jsonrepair can mend', "[{a: 'one'}, {a: 'tw", 'repaired', true],
    ['a whole list with an inch mark in a string', '[{"a": "He is 5" tall", "b": "x"}, {"a": "y", "b": "z"}]', 'repaired', false],
    ['a whole list with an inch mark in its last string', '[{"a": "y"}, {"a": "He is 5" tall"}]', 'repaired', false],
    ['a whole list with quoted words in a string', '[{"a": "the "old" pier"}, {"a": "y"}]', 'repaired', false],
    ['a whole list with a comma missing', '[{"a": "x" "b": "y"}, {"a": "}"}]', 'repaired', false],
    ['a cut list with an inch mark in a string', '[{"a": "He is 5" tall"}, {"a": "She is 6" t', 'repaired', true],
    ['a cut list in a fence', '```json\n[{"a": 1}, {"a"', 'repaired', true],
  ]
  it.each(cases)('%s', (_label, input, stage, truncated) => {
    expect(parseLLMJsonDetailed(input)).toMatchObject({ stage, truncated })
  })
})

describe('finishedItemsOf', () => {
  it.each<[string, string, unknown[]]>([
    ['a cut last item is left out', '[{"a": 1}, {"a": {"b": [2]}}, {"a": "thr', [{ a: 1 }, { a: { b: [2] } }]],
    ['a cut between items loses none', '[{"a": 1}, {"a": 2},', [{ a: 1 }, { a: 2 }]],
    ['brackets in a string end nothing', '[{"a": "}] ["}, {"a": "}', [{ a: '}] [' }]],
    ['a cut first item leaves nothing', '[{"a": "on', []],
    ['an object is not a list', '{"a": [1], "b"', []],
    ['nothing', '', []],
    ['a fence', '```json\n[{"a": 1}, {"a', [{ a: 1 }]],
    ['an inch mark in a finished item', '[{"a": "He is 5" tall"}, {"a": "She is 6" t', [{ a: 'He is 5" tall' }]],
  ])('%s', (_label, input, items) => {
    expect(parseLLMJson(finishedItemsOf(input))).toEqual(items)
  })
})
