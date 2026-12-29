/**
 * The steps of a generating session: an attempt as it starts, what it sends,
 * how a stage event, an answer or a refusal changes it, which pictures are
 * kept under which prompt, and the duration and option words.
 */

import { ApiFetchError } from '@/lib/query/fetcher'
import {
  answeredChange,
  attemptInput,
  changeAttempt,
  chosenPictureGroups,
  formatDuration,
  optionText,
  refusedChange,
  stageChange,
  startedAttempt,
  toggledSelection,
  type GenerationAttempt,
  type GenerationRequest,
} from '@/lib/ui/image-generation/attempts'

const request: GenerationRequest = {
  profileId: 'p-1',
  profileName: 'Atelier',
  provider: 'OPENAI',
  model: 'dall-e-3',
  prompt: 'a lighthouse',
  count: 2,
  options: { quality: 'hd' },
  useScene: false,
}

const running = (): GenerationAttempt => startedAttempt(request, 'a-1', 1000)
const picture = (id: string) => ({ id, filename: `${id}.png`, filepath: `/f/${id}`, mimeType: 'image/png' })

describe('an attempt', () => {
  it('starts running at the first stage', () => {
    expect(running()).toEqual({
      ...request,
      id: 'a-1',
      startedAt: 1000,
      status: 'running',
      stage: 'preparing',
      stageLabel: 'Checking the profile',
      stageStartedAt: 1000,
    })
  })

  it('sends the request keyed to its progress channel', () => {
    expect(attemptInput(request, 'a-1')).toEqual({
      prompt: 'a lighthouse',
      count: 2,
      chatId: undefined,
      parameters: { quality: 'hd' },
      useScene: false,
      fileForChat: undefined,
      progressId: 'a-1',
    })
  })

  it("holds back a chat's pictures until they are kept", () => {
    expect(attemptInput({ ...request, chatId: 'c-1', useScene: true }, 'a-1')).toMatchObject({
      chatId: 'c-1',
      useScene: true,
      fileForChat: false,
    })
  })

  it('moves to the stage an event names, only while running', () => {
    const event = { kind: 'stage' as const, stage: 'painting' as const, label: 'Waiting on the provider', ts: 1 }
    expect(stageChange(running(), event, 2000)).toEqual({
      stage: 'painting',
      stageLabel: 'Waiting on the provider',
      stageStartedAt: 2000,
    })
    expect(stageChange({ ...running(), status: 'failed' }, event, 2000)).toEqual({})
    expect(stageChange(running(), { kind: 'done', ts: 1 }, 2000)).toEqual({})
  })
})

describe('answeredChange', () => {
  it('succeeds with the pictures and the prompt actually sent', () => {
    const change = answeredChange(running(), { data: [picture('i-1')], expandedPrompt: 'a red lighthouse' }, 3500)
    expect(change).toEqual({
      status: 'succeeded',
      images: [picture('i-1')],
      sentPrompt: 'a red lighthouse',
      durationMs: 2500,
    })
  })

  it("takes the server's own duration", () => {
    expect(answeredChange(running(), { data: [picture('i')], metadata: { durationMs: 90 } }, 3500).durationMs).toBe(90)
  })

  it('names the profile that answered only when it is another one', () => {
    const data = [picture('i-1')]
    const same = answeredChange(running(), { data, metadata: { profileName: 'Atelier' } }, 2000)
    expect(same).not.toHaveProperty('answeredBy')
    const other = answeredChange(
      running(),
      { data, metadata: { profileName: 'Understudy', provider: 'GOOGLE', model: 'imagen' } },
      2000,
    )
    expect(other.answeredBy).toEqual({ profileName: 'Understudy', provider: 'GOOGLE', model: 'imagen' })
  })

  it('counts the pictures that were lost beside the ones that arrived (L094)', () => {
    const data = [picture('i-1'), picture('i-2')]
    expect(answeredChange(running(), { data, failed: 1 }, 2000)).toMatchObject({ status: 'succeeded', images: data, failed: 1 })
    expect(answeredChange(running(), { data, failed: 0 }, 2000)).not.toHaveProperty('failed')
    expect(answeredChange(running(), { data }, 2000)).not.toHaveProperty('failed')
  })

  it.each([{}, { data: [] }])('fails when %j carries no pictures', (response) => {
    expect(answeredChange(running(), response, 1500)).toEqual({
      status: 'failed',
      error: 'The provider answered with no pictures.',
      durationMs: 500,
    })
  })
})

describe('refusedChange', () => {
  const failure = {
    stage: 'saving' as const,
    kind: 'unknown' as never,
    summary: 's',
    durationMs: 42,
    profilesTried: 1,
  }

  it('takes the stage and duration from the record', () => {
    const refused = new ApiFetchError('x', 500, { error: 'The shelf is full' })
    expect(refusedChange(running(), refused, failure, 9000)).toEqual({
      status: 'failed',
      error: 'The shelf is full',
      failure,
      stage: 'saving',
      stageLabel: 'Saving the pictures',
      durationMs: 42,
    })
  })

  it('keeps the stage reached when there is no record', () => {
    const attempt = { ...running(), stage: 'crafting' as const, stageLabel: 'Crafting the prompt' }
    expect(refusedChange(attempt, undefined, null, 1800)).toEqual({
      status: 'failed',
      error: 'The picture could not be generated',
      failure: null,
      stage: 'crafting',
      stageLabel: 'Crafting the prompt',
      durationMs: 800,
    })
  })
})

describe('the list and the selection', () => {
  it('changes one attempt, from its own state', () => {
    const list = [running(), startedAttempt(request, 'a-2', 1)]
    const next = changeAttempt(list, 'a-2', (a) => ({ durationMs: a.startedAt + 1 }))
    expect(next[0]).toBe(list[0])
    expect(next[1]).toMatchObject({ id: 'a-2', durationMs: 2, prompt: 'a lighthouse' })
  })

  it('turns a tick on and off without touching the old set', () => {
    const none: ReadonlySet<string> = new Set()
    const one = toggledSelection(none, 'i-1')
    expect([...one]).toEqual(['i-1'])
    expect(none.size).toBe(0)
    expect([...toggledSelection(one, 'i-1')]).toEqual([])
    expect(none.size).toBe(0)
  })

  it('groups the ticked pictures by attempt, oldest first, under the prompt sent', () => {
    // Newest first, as the session holds them.
    const attempts: GenerationAttempt[] = [
      { ...running(), prompt: 'third', images: [picture('e')] },
      { ...running(), prompt: 'unticked', images: [picture('d')] },
      { ...running(), prompt: 'typed', sentPrompt: 'expanded', images: [picture('b'), picture('c')] },
      { ...running(), prompt: 'failed' },
    ]
    expect(chosenPictureGroups(attempts, new Set(['b', 'e']))).toEqual([
      { prompt: 'expanded', images: [picture('b')] },
      { prompt: 'third', images: [picture('e')] },
    ])
    expect(attempts[0].prompt).toBe('third')
  })
})

describe('words', () => {
  it.each([
    [-5, '0.0 s'],
    [4200, '4.2 s'],
    [9900, '9.9 s'],
    [10400, '10 s'],
    [59000, '59 s'],
    [59700, '1 min 0 s'],
    [119600, '2 min 0 s'],
    [60000, '1 min 0 s'],
    [72000, '1 min 12 s'],
  ])('%i ms reads "%s"', (ms, words) => {
    expect(formatDuration(ms)).toBe(words)
  })

  it('shows an option value as its badge does', () => {
    expect([null, 'hd', 4, false, { a: 1 }, ['x']].map(optionText)).toEqual([
      '(cleared)',
      'hd',
      '4',
      'false',
      '{"a":1}',
      '["x"]',
    ])
  })
})
