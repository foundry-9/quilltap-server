/** The sentence a memory-tool card shows for a failed read or write. */

import { readErrorText, writeErrorText } from '@/lib/query/error-text'
import { ApiFetchError } from '@/lib/query/fetcher'

const refusal = (info?: unknown) => new ApiFetchError('Request to /x failed: 500', 500, info)

describe('readErrorText', () => {
  it('shows the fallback for any HTTP failure, whatever the body', () => {
    expect(readErrorText(refusal({ error: 'Server words' }), 'Could not load')).toBe('Could not load')
  })

  it('keeps a network error’s own message, else the fallback', () => {
    expect(readErrorText(new TypeError('Failed to fetch'), 'Could not load')).toBe('Failed to fetch')
    expect(readErrorText(undefined, 'Could not load')).toBe('Could not load')
  })
})

describe('writeErrorText', () => {
  it('shows the body’s sentence, message before error', () => {
    expect(writeErrorText(refusal({ error: 'Name is taken' }), 'Could not save')).toBe('Name is taken')
    expect(writeErrorText(refusal({ error: 'Validation error', message: 'Cap is too small' }), 'x')).toBe('Cap is too small')
  })

  it('falls back when the body holds none', () => {
    expect(writeErrorText(refusal(), 'Could not save')).toBe('Could not save')
    expect(writeErrorText(refusal({ ok: false }), 'Could not save')).toBe('Could not save')
  })

  it('keeps a network error’s own message, else the fallback', () => {
    expect(writeErrorText(new TypeError('Failed to fetch'), 'Could not save')).toBe('Failed to fetch')
    expect(writeErrorText(null, 'Could not save')).toBe('Could not save')
  })
})
