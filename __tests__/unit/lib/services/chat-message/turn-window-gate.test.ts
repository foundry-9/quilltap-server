/**
 * The Salon turn's context-window gate, as wired (#779), and the door every
 * other request passes through (#771).
 *
 * `settleTurnFit` is the whole of the gate's decision: send, rebuild once with
 * no tools, or refuse. `processMessage` supplies only how a turn is measured
 * and rebuilt, so the four behaviours are held here against the real
 * function, and a source check holds that `processMessage` settles the fit
 * before the provider is called, the first time and again after the text-tool
 * retry's rebuild. `fitRequestToWindow` and `fitHistoryToWindow` are the
 * measures the other surfaces share.
 */

import {
  ContextWindowExceededError,
  describeWindowOverflow,
  fitHistoryToWindow,
  fitRequestToWindow,
  measureTurnFit,
  settleTurnFit,
  MIN_SHORTENED_RESULT_TOKENS,
  type TurnFit,
} from '@/lib/services/chat-message/turn-fit'
import { computeHardInputLimit, computeSafeInputLimit } from '@/lib/llm/model-context-data'
import { classifyFallbackTrigger } from '@/lib/llm/fallback/engine'
import { isRecoverableRequestError } from '@/lib/llm/errors'
import { readSourceFiles, stripComments } from '../../../../helpers/source-tree'

jest.mock('@/lib/plugins/provider-registry', () => ({
  getCharsPerToken: jest.fn(() => 3.5),
  getStaticModelInfo: jest.fn(() => null),
  getProviderMetadata: jest.fn(() => null),
  getProviderModelCatalog: jest.fn(() => null),
  getConfigRequirements: jest.fn(() => null),
  hasModelCatalog: jest.fn(() => false),
  getProvider: jest.fn(() => null),
}))

const WINDOW = 8192
const budget = { totalLimit: WINDOW, safeInputLimit: computeSafeInputLimit(WINDOW, 2048) }
const HARD = computeHardInputLimit(WINDOW)
const text = (tokens: number) => 'word '.repeat(tokens)
const PROFILE = { provider: 'OLLAMA' as never, modelName: 'qwen-mini', name: 'Local', maxContext: WINDOW }

/** A turn as the gate sees it: a prompt and the tokens of its tool schemas. */
interface Turn {
  messages: Array<{ role: string; content: string }>
  toolSchemaTokens: number
}

function gateFor(first: Turn, withoutTools?: Turn) {
  let turn = first
  const provider = jest.fn()
  const rebuildWithoutTools = jest.fn(async () => {
    turn = withoutTools ?? { ...turn, toolSchemaTokens: 0 }
  })
  const refuse = (fit: TurnFit): never => {
    throw new ContextWindowExceededError(describeWindowOverflow(fit, { modelName: 'qwen-mini', profileName: 'Local' }), fit)
  }
  const settle = (options: { mayRebuild?: boolean; refuse?: boolean } = {}) => settleTurnFit({
    measure: () => measureTurnFit({ ...turn, budget }),
    hasTools: () => turn.toolSchemaTokens > 0,
    rebuildWithoutTools,
    ...(options.refuse === false ? {} : { refuse }),
    ...(options.mayRebuild === false ? { mayRebuild: false } : {}),
  })
  /** The orchestrator's order: settle the fit, then call the provider. */
  const send = async (options?: { mayRebuild?: boolean }) => {
    const settled = await settle(options)
    provider(turn)
    return settled
  }
  return { settle, send, provider, rebuildWithoutTools, current: () => turn }
}

const prompt = (systemTokens: number, userTokens: number) => [
  { role: 'system', content: text(systemTokens) },
  { role: 'user', content: text(userTokens) },
]

describe('settleTurnFit: the Salon turn gate (#779)', () => {
  it('sends a request that fits as it was built', async () => {
    const gate = gateFor({ messages: prompt(500, 200), toolSchemaTokens: 300 })
    const settled = await gate.send()
    expect(settled.fit.verdict).toBe('fits')
    expect(settled.rebuiltWithoutTools).toBe(false)
    expect(gate.rebuildWithoutTools).not.toHaveBeenCalled()
    expect(gate.provider).toHaveBeenCalledTimes(1)
  })

  it('sends a request between the safe and hard limits, marked tight', async () => {
    const base = measureTurnFit({ messages: prompt(500, 200), toolSchemaTokens: 0, budget })
    const gate = gateFor({ messages: prompt(500, 200), toolSchemaTokens: budget.safeInputLimit - base.estimatedInputTokens + 100 })
    const settled = await gate.send()
    expect(settled.fit.verdict).toBe('tight')
    expect(gate.rebuildWithoutTools).not.toHaveBeenCalled()
    expect(gate.provider).toHaveBeenCalledTimes(1)
  })

  it('rebuilds once with no tools when over the limit with tools, then sends', async () => {
    const gate = gateFor({ messages: prompt(500, 200), toolSchemaTokens: 15192 })
    const settled = await gate.send()
    expect(gate.rebuildWithoutTools).toHaveBeenCalledTimes(1)
    expect(settled.rebuiltWithoutTools).toBe(true)
    expect(settled.fit.verdict).toBe('fits')
    expect(settled.fit.toolSchemaTokens).toBe(0)
    // The slate sent is the second one: no tools on it.
    expect(gate.provider).toHaveBeenCalledWith(expect.objectContaining({ toolSchemaTokens: 0 }))
  })

  it('refuses when over the limit with no tools, and never calls the provider', async () => {
    const gate = gateFor({ messages: prompt(HARD + 500, 200), toolSchemaTokens: 0 })
    await expect(gate.send()).rejects.toBeInstanceOf(ContextWindowExceededError)
    expect(gate.rebuildWithoutTools).not.toHaveBeenCalled()
    expect(gate.provider).not.toHaveBeenCalled()
  })

  it('refuses when the rebuild with no tools is still over', async () => {
    const gate = gateFor({ messages: prompt(HARD + 500, 200), toolSchemaTokens: 2000 })
    await expect(gate.send()).rejects.toThrow(/This turn was not sent/)
    expect(gate.rebuildWithoutTools).toHaveBeenCalledTimes(1)
    expect(gate.provider).not.toHaveBeenCalled()
  })

  it('hands an over fit back, unrebuilt, when there is no refusal to make (a storyteller bid)', async () => {
    const gate = gateFor({ messages: prompt(500, 200), toolSchemaTokens: 15192 })
    const settled = await gate.settle({ mayRebuild: false, refuse: false })
    expect(settled.fit.verdict).toBe('over')
    expect(gate.rebuildWithoutTools).not.toHaveBeenCalled()
  })

  it('refuses, without a second rebuild, when over after the text-tool retry', async () => {
    // The retry's rebuild put the tool instructions in the prompt.
    const gate = gateFor({ messages: prompt(HARD + 500, 200), toolSchemaTokens: 400 })
    await expect(gate.send({ mayRebuild: false })).rejects.toBeInstanceOf(ContextWindowExceededError)
    expect(gate.rebuildWithoutTools).not.toHaveBeenCalled()
    expect(gate.provider).not.toHaveBeenCalled()
  })
})

describe('processMessage settles the fit before every provider call (#779)', () => {
  const [orchestrator] = readSourceFiles({ roots: ['lib/services/chat-message/orchestrator.service.ts'] })
  const source = stripComments(orchestrator.text)

  it('measures with measureTurnFit only inside the gate\'s measure', () => {
    expect(source.match(/measureTurnFit\(/g)).toHaveLength(1)
  })

  it('settles the first build and the text-tool retry\'s rebuild, each before runPrimary', () => {
    const settles = [...source.matchAll(/settleTurnFit\(/g)].map(m => m.index!)
    const sends = [...source.matchAll(/await runPrimary\(\)/g)].map(m => m.index!)
    const bid = source.indexOf('await callForBid(')
    expect(settles).toHaveLength(2)
    expect(sends).toHaveLength(2)
    expect(settles[0]).toBeLessThan(bid)
    expect(settles[0]).toBeLessThan(sends[0])
    expect(sends[0]).toBeLessThan(settles[1])
    expect(settles[1]).toBeLessThan(sends[1])
  })

  it('records the operator\'s post before the gate, so a refusal leaves it saved', () => {
    expect(source.indexOf('await recordOperatorPost(')).toBeGreaterThan(-1)
    expect(source.indexOf('await recordOperatorPost(')).toBeLessThan(source.indexOf('settleTurnFit('))
  })

  it('asks for a window only the server knows before anything is planned against it, and refuses on no guess', () => {
    const asks = source.indexOf('await learnContextWindow(')
    expect(asks).toBeGreaterThan(-1)
    expect(asks).toBeLessThan(source.indexOf('await resolveTurnToolSlate('))
    expect(source).toContain('windowKnown: isContextWindowKnown(')
  })

  it('names the seat in the tool-room notice as the room knows it, since every character reads the notice', () => {
    const notice = source.slice(source.indexOf('await postProsperoToolRoomNotice('))
    expect(notice.slice(0, notice.indexOf('}, existingMessages)'))).toContain('characterName: shownName,')
  })

  it('refuses the retry without a second rebuild', () => {
    const second = source.slice(source.lastIndexOf('settleTurnFit('))
    expect(second.slice(0, second.indexOf('}))'))).toContain('mayRebuild: false')
  })
})

describe('fitRequestToWindow: the door (#771)', () => {
  const system = { role: 'system', content: text(400) }
  const ask = { role: 'user', content: 'What does the charter say about dues?' }

  it('returns a request that fits untouched', () => {
    const messages = [system, ask]
    const fitted = fitRequestToWindow({ messages, toolSchemaTokens: 300, profile: PROFILE })
    expect(fitted.messages).toBe(messages)
    expect(fitted.shortenedResults).toBe(0)
  })

  it('shortens a tool-role result that pushes a loop\'s next request over', () => {
    const messages = [
      system,
      ask,
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'doc_read_file', arguments: '{}' } }] },
      { role: 'tool', content: text(9000), toolCallId: 'c1', name: 'doc_read_file' },
    ]
    const fitted = fitRequestToWindow({ messages, toolSchemaTokens: 300, profile: PROFILE })
    expect(fitted.shortenedResults).toBe(1)
    expect(fitted.fit.verdict).not.toBe('over')
    expect(fitted.fit.estimatedInputTokens).toBeLessThanOrEqual(HARD)
    expect(fitted.messages[3].content).toMatch(/\[Shortened by Quilltap: .*qwen-mini's context window/)
    expect((fitted.messages[3] as { toolCallId?: string }).toolCallId).toBe('c1')
    // The caller's own messages are not changed.
    expect(messages[3].content).toBe(text(9000))
  })

  it('shortens a result framed as a user message, keeping its frame', () => {
    const messages = [system, ask, { role: 'assistant', content: 'Let me look.' }, { role: 'user', content: `[Tool Result: doc_read_file]\n${text(9000)}` }]
    const fitted = fitRequestToWindow({ messages, toolSchemaTokens: 0, profile: PROFILE })
    expect(fitted.shortenedResults).toBe(1)
    expect(fitted.messages[3].content.startsWith('[Tool Result: doc_read_file]\n')).toBe(true)
  })

  it('shortens the largest results first and leaves small ones whole', () => {
    const messages = [
      system,
      ask,
      { role: 'tool', content: text(150), toolCallId: 'c1' },
      { role: 'tool', content: text(5000), toolCallId: 'c2' },
      { role: 'tool', content: text(3000), toolCallId: 'c3' },
    ]
    const fitted = fitRequestToWindow({ messages, toolSchemaTokens: 0, profile: PROFILE })
    expect(fitted.fit.verdict).not.toBe('over')
    expect(fitted.messages[2].content).toBe(text(150))
    expect(fitted.messages[3].content).toContain('Shortened by Quilltap')
  })

  it('refuses a request with nothing to shorten, with the request wording', () => {
    const messages = [{ role: 'system', content: text(HARD + 800) }, ask]
    let thrown: unknown
    try {
      fitRequestToWindow({ messages, toolSchemaTokens: 0, profile: PROFILE })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(ContextWindowExceededError)
    expect((thrown as Error).message).toMatch(/^This request was not sent: it will not fit in qwen-mini\./)
    expect((thrown as Error).message).toContain('"Local" profile')
    expect((thrown as Error).message).toContain('raise Max Context')
  })

  it('refuses when every result is already at its floor', () => {
    const messages = [
      { role: 'system', content: text(HARD) },
      ask,
      { role: 'tool', content: text(MIN_SHORTENED_RESULT_TOKENS + 300), toolCallId: 'c1' },
    ]
    expect(() => fitRequestToWindow({ messages, toolSchemaTokens: 0, profile: PROFILE })).toThrow(ContextWindowExceededError)
  })

  it('counts an assistant turn\'s tool calls and reasoning', () => {
    const bare = measureTurnFit({ messages: [system, { role: 'assistant', content: '' }], toolSchemaTokens: 0, budget })
    const carrying = measureTurnFit({
      messages: [system, { role: 'assistant', content: '', toolCalls: [{ id: 'c1', function: { name: 'search', arguments: text(200) } }], reasoningContent: text(100) }],
      toolSchemaTokens: 0,
      budget,
    })
    expect(carrying.messageTokens).toBeGreaterThan(bare.messageTokens + 300)
  })

  it('is not a reason to try a stand-in or the attachment recovery', () => {
    const fit = measureTurnFit({ messages: [system, ask], toolSchemaTokens: 0, budget })
    const error = new ContextWindowExceededError(describeWindowOverflow(fit, { modelName: 'qwen-mini', profileName: 'Local', surface: 'request' }), fit)
    expect(classifyFallbackTrigger(error)).toBeNull()
    expect(isRecoverableRequestError(error)).toBe(false)
    const turnError = new ContextWindowExceededError(describeWindowOverflow(fit, { modelName: 'qwen-mini', profileName: 'Local' }), fit)
    expect(isRecoverableRequestError(turnError)).toBe(false)
  })
})

describe('fitHistoryToWindow: a surface that sends its whole transcript (#771)', () => {
  const system = { role: 'system', content: text(400) }
  const exchange = (n: number, tokens: number) => [
    { role: 'user', content: `question ${n} ${text(tokens)}` },
    { role: 'assistant', content: `answer ${n} ${text(tokens)}` },
  ]

  it('returns a transcript that fits untouched', () => {
    const messages = [system, ...exchange(1, 100), { role: 'user', content: 'and now?' }]
    const fitted = fitHistoryToWindow({ messages, toolSchemaTokens: 0, profile: PROFILE })
    expect(fitted.messages).toBe(messages)
    expect(fitted.droppedMessages).toBe(0)
  })

  it('drops the oldest turns, keeps the system prompt and the newest message, and opens on a user turn', () => {
    const newest = { role: 'user', content: 'and now?' }
    const messages = [system, ...exchange(1, 900), ...exchange(2, 900), ...exchange(3, 900), ...exchange(4, 900), newest]
    const fitted = fitHistoryToWindow({ messages, toolSchemaTokens: 500, profile: PROFILE })
    expect(fitted.droppedMessages).toBeGreaterThan(0)
    expect(fitted.droppedMessages % 2).toBe(0)
    expect(fitted.fit.verdict).toBe('fits')
    expect(fitted.messages[0]).toBe(system)
    expect(fitted.messages[1].role).toBe('user')
    expect(fitted.messages[fitted.messages.length - 1]).toBe(newest)
    expect(fitted.messages[1].content).not.toContain('question 1 ')
    expect(messages).toHaveLength(10)
  })

  it('never opens on a tool result whose call was dropped', () => {
    const newest = { role: 'user', content: 'and now?' }
    const messages = [
      system,
      { role: 'user', content: `first ${text(3000)}` },
      { role: 'user', content: `[Tool Result: search]\n${text(1500)}` },
      { role: 'tool', content: text(1500) },
      { role: 'assistant', content: text(200) },
      { role: 'user', content: 'second' },
      { role: 'assistant', content: text(200) },
      newest,
    ]
    const fitted = fitHistoryToWindow({ messages, toolSchemaTokens: 0, profile: PROFILE })
    expect(fitted.messages[1].content).toBe('second')
  })

  it('leaves a transcript it cannot fit down to the system prompt and the newest message, for the door to refuse', () => {
    const newest = { role: 'user', content: text(HARD + 500) }
    const messages = [system, ...exchange(1, 500), newest]
    const fitted = fitHistoryToWindow({ messages, toolSchemaTokens: 0, profile: PROFILE })
    expect(fitted.messages).toEqual([system, newest])
    expect(fitted.fit.verdict).toBe('over')
    expect(() => fitRequestToWindow({ messages: fitted.messages, toolSchemaTokens: 0, profile: PROFILE })).toThrow(ContextWindowExceededError)
  })
})
