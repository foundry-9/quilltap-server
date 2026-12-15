/**
 * The one verdict on a `state.json` body, shared by the store overlay, the
 * General state reader and the Almanack's content-problems check.
 */

import { readStateJsonBody, findUnreadableStateJson } from '@/lib/utils/state-json'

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

describe('findUnreadableStateJson (#700)', () => {
  it('answers null for a missing body or a usable one', () => {
    expect(findUnreadableStateJson(null)).toBeNull()
    expect(findUnreadableStateJson(undefined)).toBeNull()
    expect(findUnreadableStateJson('{"lanternOil":12}')).toBeNull()
    expect(findUnreadableStateJson('null')).toBeNull()
  })

  it('carries the raw text and the reason for an unparseable body', () => {
    const raw = '{\n   lanternOil: 12\n}'
    const found = findUnreadableStateJson(raw)
    expect(found?.raw).toBe(raw)
    expect(found?.error.length).toBeGreaterThan(0)
  })

  it('counts valid JSON that is not an object as unreadable', () => {
    expect(findUnreadableStateJson('[1, 2]')).toEqual({ raw: '[1, 2]', error: expect.stringMatching(/not an object/) })
  })
})
