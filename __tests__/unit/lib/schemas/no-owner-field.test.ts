/**
 * @jest-environment node
 *
 * `userId` is not a field of the data model (refactor-4-17-data-model-leftovers
 * §5.7 U3, Phase 9; §7). Quilltap has one user per instance: the `userId`
 * columns stay physically and the insert builders fill them
 * (`lib/database/legacy-owner-columns.ts`), but no schema declares the field
 * and no repository method takes an owner.
 *
 *   - No Zod schema under `lib/schemas/` has a `userId` key: neither in the
 *     source nor on any object schema the module exports.
 *   - No method name under `lib/` ends `ByUserId`, and none of the other
 *     retired owner-taking names comes back.
 *
 * No allowance: the frozen `chat_settings` repository, the last owner-taking
 * code, went with its table in 4.18 (`drop-chat-settings-table-v1`, settings
 * spec Phase 7). The retired row's schema lives in
 * `lib/instance-settings/legacy-row.ts`, outside `lib/schemas/`, for restore's
 * reading of old archives, so the schema checks never see it.
 */

import { z } from 'zod'
import * as schemas from '@/lib/schemas/types'
import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const RETIRED_METHODS: ReadonlyArray<[string, RegExp]> = [
  ['a *ByUserId method', /\b\w*ByUserId(?:OrThrow)?\s*\(/],
  ['findAllForUser', /\bfindAllForUser\s*\(/],
  ['findByUserAndPlugin', /\bfindByUserAndPlugin\s*\(/],
  ['upsertForUserPlugin', /\bupsertForUserPlugin\s*\(/],
  ['findApiKeyByIdAndUserId', /\bfindApiKeyByIdAndUserId\s*\(/],
  ['the user-owned base', /\bUserOwned(?:BaseRepository|Entity)\b/],
  ['the Phase 8 owner stamp', /\bwith(?:SingleOwner|outOwner)\s*\(/],
]

describe('no userId field in the schemas', () => {
  const files = readSourceFiles({ roots: ['lib/schemas'], extensions: ['.ts'] })

  it('reads the schema sources', () => {
    expect(files.length).toBeGreaterThan(20)
  })

  it('no schema source declares a userId key', () => {
    const offenders: string[] = []
    for (const { rel, text } of files) {
      stripComments(text).split('\n').forEach((line, i) => {
        if (/\buserId\??\s*:/.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('no exported object schema has a userId key', () => {
    const offenders: string[] = []
    let objects = 0
    for (const [name, value] of Object.entries(schemas)) {
      if (!(value instanceof z.ZodObject)) continue
      objects++
      if ('userId' in value.shape) offenders.push(name)
    }
    expect(objects).toBeGreaterThan(50)
    expect(offenders).toEqual([])
  })
})

describe('no owner-taking repository method', () => {
  const files = readSourceFiles({
    roots: ['lib', 'app', 'components', 'hooks'],
    extensions: ['.ts', '.tsx'],
  })

  it('scans the production tree', () => {
    expect(files.length).toBeGreaterThan(1000)
    expect(files.some((f) => f.rel.startsWith('lib/database/repositories/'))).toBe(true)
  })

  it('names none of the retired methods', () => {
    const offenders: string[] = []
    for (const { rel, text } of files) {
      stripComments(text).split('\n').forEach((line, i) => {
        for (const [what, pattern] of RETIRED_METHODS) {
          if (pattern.test(line)) offenders.push(`${rel}:${i + 1} (${what}): ${line.trim()}`)
        }
      })
    }
    expect(offenders).toEqual([])
  })
})
