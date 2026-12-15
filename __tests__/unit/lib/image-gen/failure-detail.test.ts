/**
 * How a failed generation is described (#595): by the error's shape and the
 * Concierge's trail, never by a refusal's wording.
 */

import { classifyImageFailure, describeImageFailure, innermostErrorMessage } from '@/lib/image-gen/failure-detail'
import { IMAGE_FAILURE_SUMMARIES } from '@/lib/image-gen/generation-record'
import type { RouteAttempt } from '@/lib/schemas/chat.types'

const withStatus = (status: number, message = 'nope') => Object.assign(new Error(message), { status })
const named = (name: string, message = 'nope') => Object.assign(new Error(message), { name })
const coded = (code: string) => Object.assign(new Error('socket'), { code })
const attempt = (outcome: RouteAttempt['outcome']) => ({ outcome } as RouteAttempt)

describe('classifyImageFailure', () => {
  it.each([
    [401, 'bad-key'],
    [403, 'bad-key'],
    [400, 'rejected-request'],
    [422, 'rejected-request'],
    [429, 'rate-limited'],
    [500, 'provider-error'],
    [503, 'provider-error'],
    [504, 'timeout'],
  ])('HTTP %i is %s', (status, kind) => {
    expect(classifyImageFailure(withStatus(status))).toBe(kind)
  })

  it('an SDK connection timeout is a timeout; a connection error is unreachable', () => {
    expect(classifyImageFailure(named('APIConnectionTimeoutError', 'Request timed out.'))).toBe('timeout')
    expect(classifyImageFailure(named('APIConnectionError'))).toBe('unreachable')
    expect(classifyImageFailure(coded('ETIMEDOUT'))).toBe('timeout')
    expect(classifyImageFailure(coded('ECONNREFUSED'))).toBe('unreachable')
  })

  it('reads through the wrappers to the provider\'s error', () => {
    const wrapped = Object.assign(new Error('Image generation failed: nope'), { details: withStatus(401) })
    expect(classifyImageFailure(wrapped)).toBe('bad-key')
    const caused = new Error('outer', { cause: named('APIConnectionTimeoutError') })
    expect(classifyImageFailure(caused)).toBe('timeout')
  })

  it('a refusal is the trail\'s verdict, whatever was thrown after it', () => {
    expect(classifyImageFailure(withStatus(400), [attempt('refused')])).toBe('refused')
    // Refused, then answered by an understudy: not a refusal.
    expect(classifyImageFailure(withStatus(400), [attempt('refused'), attempt('answered')])).toBe('rejected-request')
  })

  it('a refusal\'s wording alone is not read as a refusal', () => {
    expect(classifyImageFailure(new Error('Your request was rejected by the safety system'))).toBe('unknown')
  })
})

describe('describeImageFailure', () => {
  it('assembles the stage, kind, summary, the innermost message and the duration', () => {
    const error = Object.assign(new Error('Image generation failed: Request timed out.'), {
      details: named('APIConnectionTimeoutError', 'Request timed out.'),
    })
    expect(describeImageFailure({ stage: 'painting', startedAt: 1_000, now: 34_500, error })).toEqual({
      stage: 'painting',
      kind: 'timeout',
      summary: IMAGE_FAILURE_SUMMARIES.timeout,
      detail: 'Request timed out.',
      durationMs: 33_500,
      profilesTried: 1,
    })
  })

  it('counts the profiles the Concierge tried', () => {
    const failure = describeImageFailure({
      stage: 'painting',
      startedAt: 0,
      now: 10,
      error: withStatus(500),
      trail: [attempt('refused'), attempt('failed')],
    })
    expect(failure.profilesTried).toBe(2)
    expect(failure.kind).toBe('refused')
  })

  it('takes a stated kind and detail as given', () => {
    expect(describeImageFailure({ stage: 'preparing', startedAt: 0, now: 5, kind: 'no-key', detail: 'No key' }))
      .toMatchObject({ kind: 'no-key', detail: 'No key', durationMs: 5 })
  })
})

describe('innermostErrorMessage', () => {
  it('is the deepest message in the chain', () => {
    expect(innermostErrorMessage(Object.assign(new Error('outer'), { details: new Error('inner') }))).toBe('inner')
    expect(innermostErrorMessage('plain')).toBe('plain')
  })
})
