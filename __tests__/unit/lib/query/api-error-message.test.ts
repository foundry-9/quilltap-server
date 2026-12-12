/**
 * @jest-environment node
 */
import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher'
import { errorSentence } from '@/lib/api/contract/errors'
import errorBodyCases from '../api/error-body-cases.fixture.json'

describe('apiErrorMessage', () => {
  const failure = (info?: unknown) =>
    new ApiFetchError('Request to /api/v1/things failed: 500 Internal Server Error', 500, info)

  it('reads the server sentence from { error }', () => {
    expect(apiErrorMessage(failure({ error: 'That name is taken.' }), 'Could not save.')).toBe(
      'That name is taken.',
    )
  })

  it('a validation failure shows what was wrong', () => {
    const body = {
      error: 'Validation error',
      message: 'name: Name is required',
      details: [{ code: 'too_small', path: ['name'], message: 'Name is required' }],
    }
    expect(apiErrorMessage(failure(body), 'Could not save.')).toBe('name: Name is required')
  })

  it('accepts a { message }-only body, and prefers message over error when both are sent', () => {
    // Every body that sends both uses `error` as a category label and
    // `message` as the sentence (validationError, the plugin route dispatcher).
    expect(apiErrorMessage(failure({ message: 'Older shape.' }), 'Could not save.')).toBe('Older shape.')
    expect(apiErrorMessage(failure({ error: 'Not Found', message: 'No plugin route found for GET /api/x' }), 'Could not save.')).toBe(
      'No plugin route found for GET /api/x',
    )
  })

  it("falls back to the caller's sentence when the body carried none", () => {
    // The error's own message names the URL and status: fit for a log, not a toast.
    expect(apiErrorMessage(failure(), 'Could not save.')).toBe('Could not save.')
    expect(apiErrorMessage(failure({}), 'Could not save.')).toBe('Could not save.')
    expect(apiErrorMessage(failure({ error: '' }), 'Could not save.')).toBe('Could not save.')
    expect(apiErrorMessage(failure('<html>'), 'Could not save.')).toBe('Could not save.')
  })

  it('keeps the message of any other Error, and the fallback for a non-Error', () => {
    expect(apiErrorMessage(new Error('Network down'), 'Could not save.')).toBe('Network down')
    expect(apiErrorMessage('boom', 'Could not save.')).toBe('Could not save.')
  })

  describe('the shared table of error bodies', () => {
    const FALLBACK = 'The fallback sentence.'
    it.each(errorBodyCases.cases.map((c) => [c.name, c.body, c.sentence] as const))(
      '%s',
      (_name, body, sentence) => {
        expect(errorSentence(body)).toBe(sentence ?? undefined)
        expect(apiErrorMessage(failure(body), FALLBACK)).toBe(sentence ?? FALLBACK)
      },
    )

    it('an absent body (no JSON at all) has no sentence', () => {
      expect(errorSentence(undefined)).toBeUndefined()
      expect(apiErrorMessage(failure(undefined), FALLBACK)).toBe(FALLBACK)
    })
  })
})
