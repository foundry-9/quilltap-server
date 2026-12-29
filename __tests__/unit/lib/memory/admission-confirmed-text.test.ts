/**
 * `admitConfirmedText`: which of a holder's own rows is the memory an earlier
 * admission left, and the fence that keeps the jobs on it.
 */

jest.mock('@/lib/memory/admission/admit', () => ({
  prepareCandidate: jest.fn(async (candidate: unknown) => ({ kind: 'prepared', prepared: { candidate } })),
  admitPreparedCandidate: jest.fn(async () => ({ memory: { id: 'new' }, action: { kind: 'insert' }, trace: { notes: [] } })),
}))

import { admitConfirmedText } from '@/lib/memory/admission/confirmed-text'
import type { Memory } from '@/lib/schemas/types'
import { defineFence } from '../../../helpers/fence'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const QUEUED = '2026-10-01T10:00:00.000Z'
const BEFORE = '2026-09-01T10:00:00.000Z'
const TEXT = 'Odile relit the lamp.'

let repos: FakeRepositories
beforeEach(() => {
  repos = useFakeRepositories({
    characters: { findByIdRaw: async (id) => ({ id }) as never },
    memories: {
      findByCharacterAndSourceMessageIds: async () => [],
      findIdsByContent: async () => [],
      findByIdsWithoutVectors: async () => [],
    },
  })
})

const row = (extra: Partial<Memory>) =>
  ({ id: 'old', characterId: 'c-odile', source: 'AUTO', content: TEXT, sourceMessageId: 'm4', sceneCloseId: 'close-1', createdAt: BEFORE, ...extra }) as Memory

const admit = async (attempts: number) => (await admitConfirmedText({
  content: TEXT, summary: 'The lamp', keywords: [], targeting: { temporal: 'past', scope: 'wide', context: 'history' }, importance: 0.7,
  kind: 'episodic', when: null, entities: [], tags: [], subject: { holderId: 'c-odile', aboutId: null },
  provenance: {
    source: 'AUTO', witnessedContext: 'user_present', chatId: 'chat-1', projectId: null, sourceMessageId: 'm4',
    anchorTimeMs: 0, pass: 'scene-close', sceneCloseId: 'close-1',
  },
}, { occurredAt: null, narrativeTime: null }, { id: 'job-1', attempts, createdAt: QUEUED })).kind

it.each([
  ['the same words', {}, 'already-admitted'],
  ['the same words with details added since', { content: `${TEXT}\n[+] Bram` }, 'already-admitted'],
  ['a longer item of the close that begins with the same words', { content: `${TEXT} Then she slept.` }, 'admitted'],
  ['the same words of another close', { sceneCloseId: 'close-0' }, 'admitted'],
])('a row stamped with the line: %s', async (_which, extra, expected) => {
  repos.mocks.memories.findByCharacterAndSourceMessageIds.mockResolvedValue([row(extra)])
  expect(await admit(1)).toBe(expected)
})

it.each([
  ['counted since the job was queued, on a retry', 2, QUEUED, 'already-admitted'],
  ['counted since the job was queued, on the first attempt', 1, QUEUED, 'admitted'],
  ['last counted before the job was queued', 2, BEFORE, 'admitted'],
  ['never counted', 2, null, 'admitted'],
])('a row of another line in the same words: %s', async (_which, attempts, lastReinforcedAt, expected) => {
  repos.mocks.memories.findIdsByContent.mockResolvedValue(['old'])
  repos.mocks.memories.findByIdsWithoutVectors.mockResolvedValue([row({ sourceMessageId: 'm1', sceneCloseId: null, createdAt: QUEUED, lastReinforcedAt })])
  expect(await admit(attempts)).toBe(expected)
})

it('its own rows cannot be read: tried again, and nothing is admitted', async () => {
  repos.failReads('memories', 'findByCharacterAndSourceMessageIds')
  expect(await admit(1)).toBe('missed')
})

it.each(['findIdsByContent', 'findByIdsWithoutVectors'] as const)(
  'the rows in the same words cannot be read on a retry (%s): tried again, and nothing is admitted',
  async (method) => {
    repos.mocks.memories.findIdsByContent.mockResolvedValue(['old'])
    repos.failReads('memories', method)
    expect(await admit(2)).toBe('missed')
  },
)

defineFence({
  name: 'a job admits a confirmed text',
  door: 'admitConfirmedText (lib/memory/admission/confirmed-text.ts), which says whether a holder that missed out is worth a retry',
  roots: ['lib/background-jobs/handlers', 'lib/scene-close', 'lib/disguises'],
  sees: ['lib/background-jobs/handlers/established-fact-memories.ts', 'lib/background-jobs/handlers/disguise-reveal-memories.ts', 'lib/scene-close/pass.ts'],
  find: /\b(?:admitCandidate|admitRow|prepareCandidate|admitPreparedCandidate)\(/,
  catches: ['const outcome = await admitCandidate(candidate, resolved, options)', 'await admitPreparedCandidate(prepared, options)'],
  passes: ['const result = await admitConfirmedText(candidate, resolved, job)'],
})
