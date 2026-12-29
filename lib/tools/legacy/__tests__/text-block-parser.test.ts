/**
 * Text-Block Parser Tests
 */

import {
  parseTextBlockCalls,
  convertTextBlockToToolCallRequest,
  findUnfinishedTextBlock,
  stripTextBlockMarkers,
  stripUnfinishedTextBlock,
  hasTextBlockMarkers,
  mapTextBlockToolName,
} from '../text-block-parser'

// Mock logger
jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}))

describe('parseTextBlockCalls', () => {
  it('parses a simple content-form block', () => {
    const response = 'Hello [[WHISPER to="Elena"]]secret message[[/WHISPER]] world'
    const results = parseTextBlockCalls(response)

    expect(results).toHaveLength(1)
    expect(results[0].toolName).toBe('WHISPER')
    expect(results[0].params).toEqual({ to: 'Elena' })
    expect(results[0].content).toBe('secret message')
    expect(results[0].fullMatch).toBe('[[WHISPER to="Elena"]]secret message[[/WHISPER]]')
  })

  it('parses a self-closing block', () => {
    const response = 'Roll dice: [[RNG type="d20" /]]'
    const results = parseTextBlockCalls(response)

    expect(results).toHaveLength(1)
    expect(results[0].toolName).toBe('RNG')
    expect(results[0].params).toEqual({ type: 'd20' })
    expect(results[0].content).toBe('')
  })

  it('parses multiple parameters', () => {
    const response = '[[RNG type="d6" count="3" /]]'
    const results = parseTextBlockCalls(response)

    expect(results).toHaveLength(1)
    expect(results[0].params).toEqual({ type: 'd6', count: '3' })
  })

  it('parses multi-line content', () => {
    const response = `[[GENERATE_IMAGE]]
a cozy coffee shop
on a rainy day
warm lighting
[[/GENERATE_IMAGE]]`
    const results = parseTextBlockCalls(response)

    expect(results).toHaveLength(1)
    expect(results[0].content).toBe('a cozy coffee shop\non a rainy day\nwarm lighting')
  })

  it('is case-insensitive for tool names', () => {
    const response = '[[whisper to="Elena"]]hello[[/whisper]]'
    const results = parseTextBlockCalls(response)

    expect(results).toHaveLength(1)
    expect(results[0].toolName).toBe('whisper')
  })

  it('parses multiple blocks in one response', () => {
    const response = `Let me search for that.
[[SEARCH_MEMORIES]]favorite food[[/SEARCH_MEMORIES]]
And also check the web.
[[SEARCH_WEB]]latest recipes[[/SEARCH_WEB]]`
    const results = parseTextBlockCalls(response)

    expect(results).toHaveLength(2)
    expect(results[0].toolName).toBe('SEARCH_MEMORIES')
    expect(results[1].toolName).toBe('SEARCH_WEB')
  })

  it('returns empty array for no matches', () => {
    const response = 'Just a normal response with no tools.'
    const results = parseTextBlockCalls(response)
    expect(results).toHaveLength(0)
  })

  it('does not match malformed tags', () => {
    // Missing closing tag
    const response1 = '[[WHISPER to="Elena"]]hello'
    expect(parseTextBlockCalls(response1)).toHaveLength(0)

    // Mismatched tag names
    const response2 = '[[WHISPER to="Elena"]]hello[[/SEARCH_WEB]]'
    expect(parseTextBlockCalls(response2)).toHaveLength(0)
  })

  it('does not false-positive on markdown brackets', () => {
    const response = 'Check out [this link](http://example.com) and [another one](http://test.com)'
    expect(parseTextBlockCalls(response)).toHaveLength(0)
  })

  it('does not false-positive on single-bracket content', () => {
    const response = '[TOOL:memory]search query[/TOOL]'
    expect(parseTextBlockCalls(response)).toHaveLength(0)
  })

  it('handles single-quoted parameter values', () => {
    const response = "[[WHISPER to='Elena']]hello[[/WHISPER]]"
    const results = parseTextBlockCalls(response)
    expect(results).toHaveLength(1)
    expect(results[0].params).toEqual({ to: 'Elena' })
  })

  it('handles content block with params', () => {
    const response = '[[SEARCH_MEMORIES limit="5"]]garden plans[[/SEARCH_MEMORIES]]'
    const results = parseTextBlockCalls(response)

    expect(results).toHaveLength(1)
    expect(results[0].params).toEqual({ limit: '5' })
    expect(results[0].content).toBe('garden plans')
  })

  it('records correct start and end indices', () => {
    const response = 'prefix [[RNG type="d20" /]] suffix'
    const results = parseTextBlockCalls(response)

    expect(results).toHaveLength(1)
    expect(results[0].startIndex).toBe(7)
    expect(results[0].endIndex).toBe(27)
    expect(response.substring(results[0].startIndex, results[0].endIndex)).toBe('[[RNG type="d20" /]]')
  })
})

describe('mapTextBlockToolName', () => {
  it('maps whisper correctly', () => {
    expect(mapTextBlockToolName('WHISPER')).toBe('whisper')
    expect(mapTextBlockToolName('whisper')).toBe('whisper')
  })

  it('maps memory aliases', () => {
    expect(mapTextBlockToolName('MEMORY')).toBe('search')
    expect(mapTextBlockToolName('SEARCH_MEMORIES')).toBe('search')
    expect(mapTextBlockToolName('memories')).toBe('search')
  })

  it('maps image aliases', () => {
    expect(mapTextBlockToolName('IMAGE')).toBe('generate_image')
    expect(mapTextBlockToolName('GENERATE_IMAGE')).toBe('generate_image')
    expect(mapTextBlockToolName('create_image')).toBe('generate_image')
  })

  it('maps search aliases', () => {
    expect(mapTextBlockToolName('SEARCH')).toBe('search')
    expect(mapTextBlockToolName('SEARCH_WEB')).toBe('search_web')
    expect(mapTextBlockToolName('web_search')).toBe('search_web')
  })

  it('maps rng aliases', () => {
    expect(mapTextBlockToolName('RNG')).toBe('rng')
    expect(mapTextBlockToolName('dice')).toBe('rng')
    expect(mapTextBlockToolName('roll')).toBe('rng')
  })

  it('passes through unknown names', () => {
    expect(mapTextBlockToolName('unknown_tool')).toBe('unknown_tool')
  })
})

describe('convertTextBlockToToolCallRequest', () => {
  it('converts whisper with content as message', () => {
    const result = convertTextBlockToToolCallRequest({
      toolName: 'WHISPER',
      params: { to: 'Elena' },
      content: 'secret message',
      fullMatch: '',
      startIndex: 0,
      endIndex: 0,
    })

    expect(result.name).toBe('whisper')
    expect(result.arguments).toEqual({
      target: 'Elena',
      message: 'secret message',
    })
  })

  it('converts memory search with content as query', () => {
    const result = convertTextBlockToToolCallRequest({
      toolName: 'SEARCH_MEMORIES',
      params: { limit: '5' },
      content: 'favorite food',
      fullMatch: '',
      startIndex: 0,
      endIndex: 0,
    })

    expect(result.name).toBe('search')
    expect(result.arguments.query).toBe('favorite food')
    expect(result.arguments.limit).toBe(5) // numeric conversion
  })

  it('converts image generation with content as prompt', () => {
    const result = convertTextBlockToToolCallRequest({
      toolName: 'GENERATE_IMAGE',
      params: {},
      content: 'a sunset over mountains',
      fullMatch: '',
      startIndex: 0,
      endIndex: 0,
    })

    expect(result.name).toBe('generate_image')
    expect(result.arguments.prompt).toBe('a sunset over mountains')
  })

  it('converts web search with content as query', () => {
    const result = convertTextBlockToToolCallRequest({
      toolName: 'SEARCH_WEB',
      params: {},
      content: 'latest news',
      fullMatch: '',
      startIndex: 0,
      endIndex: 0,
    })

    expect(result.name).toBe('search_web')
    expect(result.arguments.query).toBe('latest news')
  })

  it('resolves parameter aliases', () => {
    const result = convertTextBlockToToolCallRequest({
      toolName: 'WHISPER',
      params: { recipient: 'Bob', msg: 'hello' },
      content: '',
      fullMatch: '',
      startIndex: 0,
      endIndex: 0,
    })

    expect(result.name).toBe('whisper')
    expect(result.arguments.target).toBe('Bob')
    // msg alias should map to message, but content is empty so message comes from params
    expect(result.arguments.message).toBe('hello')
  })

  it('converts boolean string values', () => {
    const result = convertTextBlockToToolCallRequest({
      toolName: 'STATE',
      params: { operation: 'set', key: 'active', value: 'true' },
      content: '',
      fullMatch: '',
      startIndex: 0,
      endIndex: 0,
    })

    expect(result.arguments.value).toBe(true)
  })

  it('does not convert text params to numbers', () => {
    const result = convertTextBlockToToolCallRequest({
      toolName: 'SEARCH_WEB',
      params: {},
      content: '42',
      fullMatch: '',
      startIndex: 0,
      endIndex: 0,
    })

    // Query content should stay as string even if numeric
    expect(result.arguments.query).toBe('42')
  })

  it('content does not override explicit param', () => {
    const result = convertTextBlockToToolCallRequest({
      toolName: 'WHISPER',
      params: { to: 'Elena', message: 'from param' },
      content: 'from content',
      fullMatch: '',
      startIndex: 0,
      endIndex: 0,
    })

    // Explicit message param should win over content
    expect(result.arguments.message).toBe('from param')
  })
})

describe('convertTextBlockToToolCallRequest — inventory tools', () => {
  const block = (toolName: string, params: Record<string, string>) =>
    convertTextBlockToToolCallRequest({ toolName, params, content: '', fullMatch: '', startIndex: 0, endIndex: 0 })

  it('keeps numeric- and boolean-looking text as text', () => {
    const result = block('inventory_create', { name: '42', title: 'true', description: '7' })
    expect(result.arguments).toMatchObject({ name: '42', title: 'true', description: '7' })
  })

  it('still converts the parameters that are numbers or booleans', () => {
    const result = block('inventory_create', { name: 'arrow', max_equipped: '20', equip: 'true' })
    expect(result.arguments).toMatchObject({ name: 'arrow', max_equipped: 20, equip: true })
    expect(block('inventory_archive', { ref: '12', archived: 'false' }).arguments).toMatchObject({ archived: false })
  })
})

describe('stripTextBlockMarkers', () => {
  it('strips content-form blocks', () => {
    const response = 'Hello [[WHISPER to="Elena"]]secret[[/WHISPER]] world'
    expect(stripTextBlockMarkers(response)).toBe('Hello world')
  })

  it('strips self-closing blocks', () => {
    const response = 'Roll: [[RNG type="d20" /]] result'
    expect(stripTextBlockMarkers(response)).toBe('Roll: result')
  })

  it('strips multiple blocks', () => {
    const response = 'A [[SEARCH]]query[[/SEARCH]] B [[RNG type="d6" /]] C'
    expect(stripTextBlockMarkers(response)).toBe('A B C')
  })

  it('collapses excess whitespace', () => {
    const response = 'Before\n\n\n[[WHISPER to="x"]]msg[[/WHISPER]]\n\n\nAfter'
    const stripped = stripTextBlockMarkers(response)
    expect(stripped).not.toContain('\n\n\n')
  })

  it('returns unchanged text with no markers', () => {
    const response = 'Just normal text.'
    expect(stripTextBlockMarkers(response)).toBe('Just normal text.')
  })
})

describe('hasTextBlockMarkers', () => {
  it('returns true for content-form blocks', () => {
    expect(hasTextBlockMarkers('[[WHISPER to="Elena"]]hello[[/WHISPER]]')).toBe(true)
  })

  it('returns true for self-closing blocks', () => {
    expect(hasTextBlockMarkers('[[RNG type="d20" /]]')).toBe(true)
  })

  it('returns false for normal text', () => {
    expect(hasTextBlockMarkers('Just normal text.')).toBe(false)
  })

  it('returns false for markdown links', () => {
    expect(hasTextBlockMarkers('[click here](http://example.com)')).toBe(false)
  })

  it('returns false for pseudo-tool markers', () => {
    expect(hasTextBlockMarkers('[TOOL:memory]query[/TOOL]')).toBe(false)
  })

  it('returns true for blocks without params', () => {
    expect(hasTextBlockMarkers('[[SEARCH]]food[[/SEARCH]]')).toBe(true)
  })

  // The Salon asks this before it parses, so a "no" here is a call ignored (L328).
  it.each([
    ['a comma', '[[search query="storms, 1968" /]]'],
    ['a hyphen and a period', '[[whisper to="Mary-Ann St. Clair"]]Nine o\'clock.[[/whisper]]'],
    ['a single bracket', '[[search query="the [north] wall" /]]'],
    ['escaped quotes', '[[search query="the \\"Gull\\", moored" /]]'],
    ['a line break', '[[create_note title="Dock,\nnine" /]]'],
  ])('says yes to a call the parser reads, with %s in a parameter', (_label, response) => {
    expect(parseTextBlockCalls(response)).toHaveLength(1)
    expect(hasTextBlockMarkers(response)).toBe(true)
  })

  it.each([
    ['a wiki link of several words', 'the [[North Wall]] beyond'],
    ['a wiki link with a label', 'the [[Harbor|old harbor]]'],
    ['an opening tag that never ends', 'She leans in. [[whisper to="Ada, dear'],
  ])('says no to %s', (_label, response) => {
    expect(parseTextBlockCalls(response)).toHaveLength(0)
    expect(hasTextBlockMarkers(response)).toBe(false)
  })
})

describe('findUnfinishedTextBlock, the call a cut-off reply was still writing', () => {
  it.each([
    ['content that was never closed', 'She leans in. [[WHISPER to="Ada"]]Meet me at the do', 'whisper'],
    ['a closing tag cut short', 'She leans in. [[whisper to="Ada"]]Meet me.[[/whis', 'whisper'],
    ['a parameter cut short', 'She leans in. [[whisper to="Ada" message="Meet [me', 'whisper'],
    ['a self-closing tag cut short', 'She leans in. [[rng type="d6" /]', 'rng'],
    ['a tool the map does not list', 'She leans in. [[doc_write_file path="a.md"]]Once', 'doc_write_file'],
    ['a tool name and nothing more', 'She leans in. [[whisper', 'whisper'],
    ['a parameter name cut short', 'She leans in. [[whisper targ', 'whisper'],
    ['an alias with a parameter', 'She leans in. [[to="x" [[note title="Dock"]]The ti', 'create_note'],
  ])('finds %s', (_label, response, name) => {
    expect(findUnfinishedTextBlock(response)?.name).toBe(name)
    expect(stripUnfinishedTextBlock(response)).toMatch(/^She leans in\.( \[\[to="x")?$/)
  })

  // The part of a final answer that arrived is all there is of it on a last turn (L376).
  it.each([
    ['an open value', '[[submit_final_response response="The answer is', 'The answer is'],
    ['escaped quotes', '[[submit_final_response response="She said \\"nine\\" and le', 'She said "nine" and le'],
    ['a cut in the middle of an escape', '[[submit_final_response response="She said \\', 'She said '],
    ['quotes that are not escaped', '[[submit_final_response response="She said "nine" and le', 'She said "nine" and le'],
    ['a value opened by an escaped quote', '[[submit_final_response response=\\"The answer is', 'The answer is'],
    ['single quotes', "[[SUBMIT_FINAL_RESPONSE response='The \"Gull\" is", 'The "Gull" is'],
    ['line breaks and a link', '[[submit_final_response response="East.\n\nSee [[Harbor]] and the', 'East.\n\nSee [[Harbor]] and the'],
    ['another parameter before it', '[[submit_final_response confidence="0.9" response="The answer is', 'The answer is'],
    ['a value that closed before the tag did', '[[submit_final_response response="Nine." /', 'Nine.'],
    ['a value that closed before a parameter cut short', '[[submit_final_response response="Nine." conf', 'Nine.'],
    ['a tag that closed and content that did not', '[[submit_final_response response="Nine."]]\n', 'Nine.'],
  ])('reads a cut-off final answer up to the cut: %s', (_label, block, answer) => {
    const response = `Here it is. ${block}`
    expect(findUnfinishedTextBlock(response)).toEqual({
      name: 'submit_final_response', startIndex: response.indexOf('[['), finalAnswer: answer,
    })
    expect(stripUnfinishedTextBlock(response)).toBe('Here it is.')
  })

  it.each([
    ['a final answer of which nothing came', '[[submit_final_response response="'],
    ['the message of a whisper', '[[whisper to="Ada" message="Meet me at'],
    ['a parameter of that name on another tool', '[[whisper to="Ada" response="Meet me at'],
  ])('hands over no text of %s', (_label, block) => {
    expect(findUnfinishedTextBlock(block)).not.toBeNull()
    expect(findUnfinishedTextBlock(block)?.finalAnswer).toBeUndefined()
  })

  it('looks only after the last closed block, and leaves that block alone', () => {
    const response = '[[rng type="d6" /]] Then [[search]]harbor'
    expect(findUnfinishedTextBlock(response)).toEqual({ name: 'search', startIndex: response.indexOf('[[search') })
    expect(stripUnfinishedTextBlock(response)).toBe('[[rng type="d6" /]] Then')
  })

  it.each([
    ['no marker', 'Just normal text, cut'],
    ['closed blocks', '[[search]]harbor[[/search]] [[rng type="d6" /]] and th'],
    ['a wiki link', 'She points at [[Harbor]] and the [[North Wall]] beyond'],
    ['a wiki link that shares a loose alias', 'A [[note]] lies on the ta'],
    ['a wiki link cut short', 'She points at [[Harb'],
    ['nothing', ''],
  ])('finds nothing in %s', (_label, response) => {
    expect(findUnfinishedTextBlock(response)).toBeNull()
    expect(stripUnfinishedTextBlock(response)).toBe(response)
  })

  // Processor time, not the clock: a loaded machine must not fail it. Four times
  // the text may take four times as long (a quadratic scan takes sixteen).
  const expectLinear = (read: (copies: number) => void): void => {
    const cost = (copies: number): number => {
      let least = Infinity
      for (let run = 0; run < 3; run++) {
        const before = process.cpuUsage()
        read(copies)
        const { user, system } = process.cpuUsage(before)
        least = Math.min(least, (user + system) / 1000)
      }
      return least
    }
    const short = cost(20_000)
    // Under 10 ms is noise, not growth.
    expect(cost(80_000)).toBeLessThan(10 * Math.max(short, 10))
  }

  it.each([
    ['openings', '[[a b="', true],
    ['wiki links', '[[Harbor]] ', false],
    ['openings that never end', '[[Harbor ', false],
  ])('reads a very long reply full of %s in time that grows with its length', (_label, unit, found) => {
    expectLinear((copies) => expect(findUnfinishedTextBlock(unit.repeat(copies)) !== null).toBe(found))
  }, 60_000)

  it('strips a call from a very long reply full of wiki links in time that grows with its length', () => {
    expectLinear((copies) => {
      const links = '[[Harbor]] '.repeat(copies)
      expect(stripTextBlockMarkers(`[[rng type="d6" /]][[search]]pier[[/search]] ${links}`)).toBe(links.trim())
    })
  }, 60_000)
})

describe('quotes the model escaped with a backslash', () => {
  it('reads each parameter by itself', () => {
    const [call] = parseTextBlockCalls('[[whisper to=\\"Ada\\" message=\\"Meet me, at nine.\\" /]]')
    expect(call.params).toEqual({ to: 'Ada', message: 'Meet me, at nine.' })
    const quoting = parseTextBlockCalls('[[whisper to=\\"Ada\\" message=\\"He said \\"nine\\", I think.\\" /]]')
    expect(quoting[0].params).toEqual({ to: 'Ada', message: 'He said "nine", I think.' })
  })

  it('keeps escaped quotes inside a plainly quoted value, and takes one that ends the tag for its closing quote', () => {
    expect(parseTextBlockCalls('[[search query="the \\"Gull\\" at sea" /]]')[0].params).toEqual({ query: 'the "Gull" at sea' })
    expect(parseTextBlockCalls('[[search query="notes\\" /]]')[0].params).toEqual({ query: 'notes' })
  })

  it.each([
    ['[[whisper to="Ada\\" message="Meet me" /]]', { to: 'Ada', message: 'Meet me' }],
    ["[[whisper to=\"Ada\\\" message='Meet me' /]]", { to: 'Ada', message: 'Meet me' }],
    ['[[whisper to="Ada\\" message="Say \\"nine\\" now" /]]', { to: 'Ada', message: 'Say "nine" now' }],
    ['[[search query="C:\\dir\\" limit="3" /]]', { query: 'C:dir', limit: '3' }],
  ])('takes an escaped quote for the closing one where another parameter follows: %s', (response, params) => {
    expect(hasTextBlockMarkers(response)).toBe(true)
    expect(parseTextBlockCalls(response).map((call) => call.params)).toEqual([params])
    expect(stripTextBlockMarkers(`She nods. ${response}`)).toBe('She nods.')
  })

  it.each([
    ['[[search query="say \\"x\\" y=2" /]]', 'say "x" y=2'],
    ['[[search query="say \\"x\\" y=\\"z\\"" /]]', 'say "x" y="z"'],
    ['[[search query="say \\"x\\" y=\'z\'" /]]', 'say "x" y=\'z\''],
    ['[[search query="say \\"x\\" y=" /]]', 'say "x" y='],
  ])('keeps an escaped quote that only looks as if a parameter followed: %s', (response, query) => {
    expect(parseTextBlockCalls(response).map((call) => call.params)).toEqual([{ query }])
  })

  // Reading one quote in two ways doubles the work for each parameter (L329).
  it.each([' a=\\"b\\"', ' a="b\\"', ' a="b \\"c\\" d="e"', ' a="b\\" d=\'e'])('gives up on an unclosed tag at once, however many parameters like %s it has', (parameter) => {
    const response = `She leans in. [[whisper${parameter.repeat(400)} and then the line broke off`
    const started = Date.now()
    expect(parseTextBlockCalls(response)).toEqual([])
    expect(hasTextBlockMarkers(response)).toBe(false)
    expect(stripTextBlockMarkers(response)).toBe(response)
    expect(findUnfinishedTextBlock(response)?.name).toBe('whisper')
    expect(Date.now() - started).toBeLessThan(500)
  })
})
