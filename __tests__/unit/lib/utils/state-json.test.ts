/**
 * The one verdict on a `state.json` body, shared by the store overlay, the
 * General state reader and the Almanack's content-problems check.
 */

import { readStateJsonBody } from '@/lib/utils/state-json'

describe('readStateJsonBody', () => {
  it('reads a JSON object as ok', () => {
    expect(readStateJsonBody('{"weather":"fog"}')).toEqual({ kind: 'ok', state: { weather: 'fog' } })
  })

  it('reads a null body as the empty object', () => {
    expect(readStateJsonBody('null')).toEqual({ kind: 'ok', state: {} })
  })

  it('calls JSON5 with an unquoted key unparseable', () => {
    const reading = readStateJsonBody('{ weather: "fog" }')
    expect(reading.kind).toBe('unparseable')
    if (reading.kind === 'unparseable') expect(reading.error.length).toBeGreaterThan(0)
  })

  it('calls an empty body unparseable', () => {
    expect(readStateJsonBody('').kind).toBe('unparseable')
  })

  it.each([
    ['an array', '[1, 2]'],
    ['a string', '"fog"'],
    ['a number', '42'],
    ['a boolean', 'true'],
  ])('calls %s not an object', (_label, body) => {
    expect(readStateJsonBody(body).kind).toBe('not-object')
  })
})
