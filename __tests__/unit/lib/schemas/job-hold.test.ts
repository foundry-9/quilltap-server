/**
 * Why a held job waits (`lib/schemas/job-hold`), read both from the module
 * itself and through `lib/schemas/job.types`, which re-exports it.
 */

import { describe, expect, it } from '@jest/globals'
import { holdReasonOf } from '@/lib/schemas/job-hold'
import { holdReasonOf as holdReasonOfFromJobTypes } from '@/lib/schemas/job.types'

describe('holdReasonOf', () => {
  it('is the same function from job.types', () => {
    expect(holdReasonOfFromJobTypes).toBe(holdReasonOf)
  })

  it('is null for a job that is not held, whatever its type', () => {
    expect(holdReasonOf({ status: 'PENDING', type: 'CHARACTER_AVATAR_GENERATION' })).toBeNull()
    expect(holdReasonOf({ status: 'PAUSED', type: 'EMBEDDING_GENERATE' })).toBeNull()
  })

  it('a held avatar refresh waits for the next turn; a held embedding for an API key', () => {
    expect(holdReasonOf({ status: 'HELD', type: 'CHARACTER_AVATAR_GENERATION' })).toBe('next-turn')
    expect(holdReasonOf({ status: 'HELD', type: 'EMBEDDING_GENERATE' })).toBe('api-key')
  })

  it('a held job of any other type reads as waiting for the next turn', () => {
    expect(holdReasonOf({ status: 'HELD', type: 'TITLE_UPDATE' })).toBe('next-turn')
    expect(holdReasonOf({ status: 'HELD', type: 'SOMETHING_NEWER' })).toBe('next-turn')
  })
})
