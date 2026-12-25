/**
 * What a failed theme-draft operation says: a file still in use, a refused
 * manifest, the server's sentence, and which 409 means the draft changed
 * under it.
 */

import { ApiFetchError } from '@/lib/query/fetcher'
import { CHANGED_ELSEWHERE, describeFailure, isStale } from '@/lib/ui/theme-editor/operations'

const refused = (status: number, info?: unknown) => new ApiFetchError('request failed', status, info)
const FALLBACK = 'The atelier could not do that.'

describe('describeFailure', () => {
  it('says what uses a file that is still in use', () => {
    const error = refused(409, { error: 'The file is still in use', details: { usedBy: ['the token --spare', 7] } })
    expect(describeFailure(error)).toEqual({ ok: false, message: 'The file is still in use', usedBy: ['the token --spare', '7'] })
  })

  it('lists what a refused manifest got wrong', () => {
    const error = refused(422, { error: 'The manifest would not be valid', details: { errors: ['tags: too many', 'name: missing'] } })
    expect(describeFailure(error)).toEqual({
      ok: false,
      message: 'The manifest would not be valid: tags: too many; name: missing',
    })
  })

  it("otherwise gives the server's sentence alone", () => {
    for (const info of [
      { error: 'No', details: { errors: [] } },
      { error: 'No' },
      { error: 'No', details: 'why' },
    ]) {
      expect(describeFailure(refused(422, info))).toEqual({ ok: false, message: 'No' })
    }
    expect(describeFailure(refused(409, { error: 'No', details: { currentManifestRevision: 'r' } }))).toEqual({ ok: false, message: 'No' })
    expect(describeFailure(refused(400, { error: 'No', details: { usedBy: ['x'], errors: ['y'] } }))).toEqual({ ok: false, message: 'No' })
  })

  it('has its own words when the body says nothing', () => {
    expect(describeFailure(refused(500))).toEqual({ ok: false, message: FALLBACK })
    expect(describeFailure(refused(500, 'oops'))).toEqual({ ok: false, message: FALLBACK })
    expect(describeFailure(undefined)).toEqual({ ok: false, message: FALLBACK })
    expect(describeFailure(new Error('the wire went dead'))).toEqual({ ok: false, message: 'the wire went dead' })
  })
})

describe('isStale', () => {
  it('is a 409 that names no users of a file', () => {
    expect(isStale(refused(409, { details: { currentManifestRevision: 'r' } }))).toBe(true)
    expect(isStale(refused(409))).toBe(true)
    expect(isStale(refused(409, { details: { usedBy: [] } }))).toBe(false)
    expect(isStale(refused(422, {}))).toBe(false)
    expect(isStale(Object.assign(new Error('x'), { status: 409 }))).toBe(false)
  })

  it('has a warning that says who may have changed the draft', () => {
    expect(CHANGED_ELSEWHERE).toMatch(/Document Mode/)
    expect(CHANGED_ELSEWHERE).toMatch(/set aside/)
  })
})
