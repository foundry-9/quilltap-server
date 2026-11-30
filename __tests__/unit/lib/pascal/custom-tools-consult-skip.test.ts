/**
 * Custom tools — a consult nothing will read is not run (researched-consult
 * spec §2.9), and a `file` effect resolved pure onto the run result.
 *
 * In table-first order the table is dealt before the consult, so whether
 * anything reads the answer is known before any model is called: the winning
 * row's message, the chip label, or an effect that could still fire. When
 * nothing reads it, no call is made and the run carries no `llm` at all. It is
 * a small saving for the plain consult and a large one for a research loop.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

import {
  consultIsRead,
  executeCustomTool,
  isApplicableEffect,
  isApplicableFileEffect,
  type EffectSubjects,
  type LlmInvokeOptions,
} from '@/lib/pascal/custom-tools'
import { QtapCustomToolSchema, type QtapCustomTool } from '@/lib/pascal/custom-tool.types'
import { recomputeRun, type RunSnapshot } from '@/lib/pascal/intervention/recompute'

/** Parse through the real schema so tests can never drift from what loads. */
function define(doc: unknown): QtapCustomTool {
  const result = QtapCustomToolSchema.safeParse(doc)
  if (!result.success) {
    throw new Error(`fixture is not a valid definition: ${result.error.issues.map((i) => i.message).join('; ')}`)
  }
  return result.data
}

const LLM = { prompt: 'Speak of {{params.topic}}.', errorMessage: 'Only static.' }
const TOPIC = { topic: { type: 'string', default: 'the charter' } }

/** An invoker that records every call it is posed. */
function oracle(output = 'The record is clear.') {
  const calls: Array<{ prompt: string; options?: LlmInvokeOptions }> = []
  const invoke = async (prompt: string, options?: LlmInvokeOptions) => {
    calls.push({ prompt, options })
    return { ok: true as const, output }
  }
  return { calls, invoke }
}

/** A fixed draw: `value` lands on the row the test wants. */
const at = (value: number) => ({ min: value, max: value })

/**
 * The spec's own shape: the dice decide how good the answer is, and the worst
 * band never calls a model at all.
 */
const archive = (roll: { min: number; max: number }, extra: Record<string, unknown> = {}) =>
  define({
    name: 'archive_query',
    description: 'Put a question to the Archive.',
    parameters: TOPIC,
    roll,
    llm: LLM,
    outcomes: [
      { when: { gt: 7 }, message: '{{llm}}', state: 'success' },
      { when: { gt: 2 }, message: '{{llm}}', state: 'partial' },
      { when: true, message: 'ACCESS DENIED.', state: 'failure' },
    ],
    ...extra,
  })

describe('table-first: the consult is posed only when something reads it', () => {
  it('poses it when the winning message quotes {{llm}}', async () => {
    const o = oracle()
    const result = await executeCustomTool(archive(at(9)), {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(1)
    expect(result.message).toBe('The record is clear.')
    expect(result.llm).toMatchObject({ ok: true, output: 'The record is clear.' })
    expect(result.llmSkipped).toBeUndefined()
  })

  it('skips it when the winning message does not, and the run carries no llm', async () => {
    const o = oracle()
    const result = await executeCustomTool(archive(at(1)), {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(0)
    expect(result.message).toBe('ACCESS DENIED.')
    expect(result.llm).toBeUndefined()
    expect(result.llmSkipped).toBe(true)
  })

  it('still renders the prompt a Re-ask would pose when it skips the call', async () => {
    const result = await executeCustomTool(archive(at(1)), { topic: 'the seal' }, { llmInvoke: oracle().invoke })
    expect(result.llmPromptRendered).toBe('Speak of the seal.')
  })

  it('poses it when only the chip label quotes {{llm}}', async () => {
    const o = oracle('Sealed')
    const tool = archive(at(1), { chipLabel: 'Archive — {{llm}}' })
    const result = await executeCustomTool(tool, {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(1)
    expect(result.chipLabel).toBe('Archive — Sealed')
  })

  it('poses it for an effect that fires and quotes the answer', async () => {
    const o = oracle('Sealed in 1887.')
    const tool = archive(at(1), { effects: [{ log: 'The Archive said: {{llm}}' }] })
    const result = await executeCustomTool(tool, {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(1)
    expect(result.effects).toEqual([{ index: 0, log: 'The Archive said: Sealed in 1887.' }])
  })

  it('poses it for an effect whose expression quotes the answer', async () => {
    const o = oracle('Sealed')
    const tool = archive(at(1), { effects: [{ target: 'state.lastAnswer', value: '{{llm}}' }] })
    await executeCustomTool(tool, {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(1)
  })

  it('poses it for an effect whose condition tests the answer, with everything else it tests holding', async () => {
    const o = oracle()
    const tool = archive(at(1), {
      effects: [{ when: { outcome: { eq: 'failure' }, llm: { ok: true } }, target: 'state.asked', value: 1 }],
    })
    await executeCustomTool(tool, {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(1)
  })

  it('skips it when the only effect that reads the answer cannot fire', async () => {
    // The filing wants a success; the roll dealt a failure. Its `llm` test is
    // assumed to pass, and the rest of the condition still rules it out.
    const o = oracle()
    const tool = archive(at(1), {
      effects: [
        {
          when: { outcome: { eq: 'success' }, llm: { ok: true } },
          file: { store: 'project', folder: 'Archive Answers', title: '{{params.topic}}', content: '{{llm}}' },
        },
      ],
    })
    const result = await executeCustomTool(tool, {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(0)
    expect(result.llm).toBeUndefined()
    expect(result.effects).toEqual([{ index: 0, skipped: 'condition did not hold' }])
  })

  it('skips it when an effect fires but reads nothing of the answer', async () => {
    const o = oracle()
    const tool = archive(at(1), { effects: [{ target: 'state.denied', value: 1 }, { log: 'Denied.' }] })
    await executeCustomTool(tool, {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(0)
  })

  it('reads an any-of condition group by group', async () => {
    const o = oracle()
    const tool = archive(at(1), {
      effects: [
        {
          // First group cannot hold (a success); the second can, and tests the answer.
          when: [{ outcome: { eq: 'success' } }, { outcome: { eq: 'failure' }, llm: { contains: 'sealed' } }],
          log: 'noted',
        },
      ],
    })
    await executeCustomTool(tool, {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(1)
  })

  it('errs toward asking: a group that tests the answer and is not ruled out is a reader', async () => {
    const o = oracle()
    const tool = archive(at(1), {
      effects: [{ when: [{ outcome: { eq: 'failure' } }, { llm: { ok: true } }], log: 'noted' }],
    })
    // The first group already holds, so this effect fires whatever the answer
    // is. The rule is still the simple one — "could still fire, and its
    // condition tests the answer" — rather than a proof that the answer
    // cannot change anything.
    await executeCustomTool(tool, {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(1)
  })

  it('passes the research reach to the invoker with the output cap', async () => {
    const o = oracle()
    const tool = archive(at(9), { llm: { ...LLM, research: 'instance', maxOutput: 1500 } })
    const result = await executeCustomTool(tool, {}, { llmInvoke: o.invoke })
    expect(o.calls[0].options).toEqual({ maxOutputChars: 1500, research: 'instance' })
    expect(result.llm?.research).toBeUndefined() // the scripted oracle did no research
  })

  it('passes no research key for the plain consult', async () => {
    const o = oracle()
    await executeCustomTool(archive(at(9)), {}, { llmInvoke: o.invoke })
    expect(o.calls[0].options).toEqual({ maxOutputChars: 8000 })
  })

  it('carries the research record the invoker reports onto the run', async () => {
    const tool = archive(at(9), { llm: { ...LLM, research: 'chat' } })
    const result = await executeCustomTool(tool, {}, {
      llmInvoke: async () => ({
        ok: true as const,
        output: 'Found it.',
        provider: 'anthropic',
        model: 'big',
        research: { reach: 'chat' as const, toolsExecuted: 4 },
      }),
    })
    expect(result.llm).toEqual({
      ok: true,
      output: 'Found it.',
      prompt: 'Speak of the charter.',
      provider: 'anthropic',
      model: 'big',
      research: { reach: 'chat', toolsExecuted: 4 },
    })
  })
})

describe('oracle-first: the table tests the answer, so the consult always runs', () => {
  const oracleFirst = define({
    name: 'omen',
    description: 'Read the omen.',
    roll: at(1),
    llm: { prompt: 'YES or NO?', errorMessage: 'Silence.' },
    outcomes: [
      { when: { llm: { eq: 'YES' } }, message: 'Auspicious.', state: 'success' },
      { when: true, message: 'Not today.', state: 'failure' },
    ],
  })

  it('consults even though no message quotes the answer', async () => {
    const o = oracle('NO')
    const result = await executeCustomTool(oracleFirst, {}, { llmInvoke: o.invoke })
    expect(o.calls).toHaveLength(1)
    expect(result.message).toBe('Not today.')
    expect(result.llm).toMatchObject({ ok: true, output: 'NO' })
    expect(result.llmSkipped).toBeUndefined()
  })
})

describe('consultIsRead', () => {
  const subjects = (state: 'success' | 'partial' | 'failure', index: number): EffectSubjects => ({
    value: 1,
    roll: 1,
    params: { topic: 'the charter' },
    metadata: {},
    state: {},
    dice: '',
    now: 0,
    outcome: { state, index },
  })

  it('names the first reader it finds', () => {
    expect(consultIsRead(archive(at(9)), 0, subjects('success', 0))).toBe('message')
    expect(consultIsRead(archive(at(1), { chipLabel: '{{llm}}' }), 2, subjects('failure', 2))).toBe('chipLabel')
    expect(consultIsRead(archive(at(1), { effects: [{ log: 'x' }, { log: '{{llm}}' }] }), 2, subjects('failure', 2))).toBe(
      'effect 1'
    )
    expect(consultIsRead(archive(at(1)), 2, subjects('failure', 2))).toBeNull()
  })

  it('honours a held run\'s pins: a pinned message reads nothing, an effect switched off cannot fire', () => {
    const tool = archive(at(9), { effects: [{ log: '{{llm}}' }] })
    expect(consultIsRead(tool, 0, subjects('success', 0), { message: 'Typed by the operator.' })).toBe('effect 0')
    expect(
      consultIsRead(tool, 0, subjects('success', 0), { message: 'Typed.', effects: { 0: { mode: 'off' } } })
    ).toBeNull()
    expect(
      consultIsRead(tool, 0, subjects('success', 0), { message: 'Typed.', effects: { 0: { mode: 'auto', log: 'Typed too.' } } })
    ).toBeNull()
  })

  it('counts an effect forced on, whatever its condition says', () => {
    const tool = archive(at(1), { effects: [{ when: { outcome: { eq: 'success' } }, log: '{{llm}}' }] })
    expect(consultIsRead(tool, 2, subjects('failure', 2))).toBeNull()
    expect(consultIsRead(tool, 2, subjects('failure', 2), { effects: { 0: { mode: 'on' } } })).toBe('effect 0')
  })
})

describe('a held run and the skip', () => {
  const SNAPSHOT: RunSnapshot = {
    params: null,
    private: undefined,
    metadata: {},
    progress: {},
    now: 1_000,
    character: 'Riya',
    state: {},
    inventory: null,
  }
  // Rolls 0..10: unit 0.05 → the ACCESS DENIED row; no consult was posed.
  const held = define({
    name: 'archive_query',
    description: 'Put a question to the Archive.',
    intervention: { enabled: true },
    roll: { min: 0, max: 10 },
    llm: LLM,
    parameters: TOPIC,
    outcomes: [
      { when: { gt: 7 }, message: '{{llm}}', state: 'success' },
      { when: true, message: 'ACCESS DENIED.', state: 'failure' },
    ],
  })

  it('falls back to the errorMessage when the operator moves to a row that reads an answer nobody asked for', async () => {
    const run = await recomputeRun({
      definition: held,
      snapshot: SNAPSHOT,
      draw: { form: 'range', unit: 0.05 },
      overrides: { outcomeIndex: 0 },
    })
    // No consult in hand and no invoker in a recompute: the existing
    // fail-soft path, until the operator presses Re-ask.
    expect(run.result.message).toBe('Only static.')
    expect(run.result.llm).toMatchObject({ ok: false, output: 'Only static.' })
    expect(run.promptNow).toBe('Speak of the charter.')
    expect(run.staleAnswer).toBe(false)
  })

  it('keeps the answer it was dealt, even on a row that does not read it', async () => {
    const consult = { ok: true, output: 'Signed by three.', prompt: 'Speak of the charter.' }
    const run = await recomputeRun({
      definition: held,
      snapshot: SNAPSHOT,
      draw: { form: 'range', unit: 0.95 },
      consult,
      overrides: { outcomeIndex: 1 },
    })
    expect(run.result.message).toBe('ACCESS DENIED.')
    // A consult ran, so the record keeps it.
    expect(run.result.llm).toEqual(consult)
    expect(run.result.llmSkipped).toBeUndefined()
  })

  it('stays skipped on a recompute that still lands where nothing reads the answer', async () => {
    const run = await recomputeRun({
      definition: held,
      snapshot: SNAPSHOT,
      draw: { form: 'range', unit: 0.05 },
      overrides: {},
    })
    expect(run.result.llm).toBeUndefined()
    expect(run.result.llmSkipped).toBe(true)
  })
})

describe('file effects, resolved pure', () => {
  const filing = (over: Record<string, unknown> = {}) => ({
    store: 'project',
    folder: 'Archive Answers',
    title: '{{params.topic}}',
    content: '{{llm}}',
    ...over,
  })

  it('renders the title and content and writes nothing', async () => {
    const tool = archive(at(9), {
      effects: [{ when: { outcome: { eq: 'success' }, llm: { ok: true } }, file: filing() }],
    })
    const result = await executeCustomTool(tool, { topic: 'Who signed the charter?' }, {
      llmInvoke: oracle('Three signatures, one forged.').invoke,
    })
    expect(result.effects).toEqual([
      {
        index: 0,
        file: {
          store: 'project',
          folder: 'Archive Answers',
          title: 'Who signed the charter?',
          content: 'Three signatures, one forged.',
        },
      },
    ])
    const [effect] = result.effects!
    expect(isApplicableFileEffect(effect)).toBe(true)
    expect(isApplicableEffect(effect)).toBe(true)
  })

  it('does not fire on a failed consult when its condition asks for an answer', async () => {
    const tool = archive(at(9), {
      effects: [{ when: { outcome: { eq: 'success' }, llm: { ok: true } }, file: filing() }],
    })
    const result = await executeCustomTool(tool, {}, {
      llmInvoke: async () => ({ ok: false as const, reason: 'the wire went dead' }),
    })
    expect(result.message).toBe('Only static.')
    expect(result.effects).toEqual([{ index: 0, skipped: 'condition did not hold' }])
  })

  it('skips a document that renders empty, and keeps an empty title for the applier to replace', async () => {
    const tool = define({
      name: 'ledger',
      description: 'Keep a ledger.',
      parameters: { note: { type: 'string', default: '' }, heading: { type: 'string', default: '' } },
      outcomes: [{ when: true, message: 'Noted.', state: 'info' }],
      effects: [
        { file: { store: 'general', folder: 'Ledger', title: '{{params.heading}}', content: '{{params.note}}' } },
      ],
    })
    expect((await executeCustomTool(tool, {})).effects).toEqual([{ index: 0, skipped: 'the document rendered empty' }])
    expect((await executeCustomTool(tool, { note: 'Paid in full.' })).effects).toEqual([
      { index: 0, file: { store: 'general', folder: 'Ledger', title: '', content: 'Paid in full.' } },
    ])
  })

  it('takes a held run\'s title and content as literals', async () => {
    const SNAPSHOT: RunSnapshot = {
      params: null, private: undefined, metadata: {}, progress: {}, now: 1_000, character: 'Riya', state: {}, inventory: null,
    }
    const tool = archive(at(9), { intervention: { enabled: true }, effects: [{ file: filing() }] })
    const run = await recomputeRun({
      definition: tool,
      snapshot: SNAPSHOT,
      draw: { form: 'range', unit: 0.5 },
      consult: { ok: true, output: 'The first answer.', prompt: 'Speak of the charter.' },
      overrides: { effects: { '0': { mode: 'auto', title: 'Kept title {{llm}}', content: 'Kept content.' } } },
    })
    expect(run.result.effects).toEqual([
      { index: 0, file: { store: 'project', folder: 'Archive Answers', title: 'Kept title {{llm}}', content: 'Kept content.' } },
    ])
  })

  it('follows an edited answer through to what is filed', async () => {
    const SNAPSHOT: RunSnapshot = {
      params: null, private: undefined, metadata: {}, progress: {}, now: 1_000, character: 'Riya', state: {}, inventory: null,
    }
    const tool = archive(at(9), { intervention: { enabled: true }, effects: [{ file: filing() }] })
    const run = await recomputeRun({
      definition: tool,
      snapshot: SNAPSHOT,
      draw: { form: 'range', unit: 0.5 },
      consult: { ok: true, output: 'The first answer.', prompt: 'Speak of the charter.' },
      overrides: { llmAnswer: { ok: true, output: 'The answer as the operator rewrote it.' } },
    })
    expect(run.result.effects).toEqual([
      {
        index: 0,
        file: {
          store: 'project',
          folder: 'Archive Answers',
          title: 'the charter',
          content: 'The answer as the operator rewrote it.',
        },
      },
    ])
  })

  it('lets the operator stop a filing', async () => {
    const SNAPSHOT: RunSnapshot = {
      params: null, private: undefined, metadata: {}, progress: {}, now: 1_000, character: 'Riya', state: {}, inventory: null,
    }
    const tool = archive(at(9), { intervention: { enabled: true }, effects: [{ file: filing() }] })
    const run = await recomputeRun({
      definition: tool,
      snapshot: SNAPSHOT,
      draw: { form: 'range', unit: 0.5 },
      consult: { ok: true, output: 'An invention.', prompt: 'Speak of the charter.' },
      overrides: { effects: { '0': { mode: 'off' } } },
    })
    expect(run.result.effects).toEqual([{ index: 0, skipped: 'switched off for this run' }])
  })
})
