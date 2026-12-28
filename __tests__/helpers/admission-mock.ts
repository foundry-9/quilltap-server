/**
 * A stand-in for `@/lib/memory/admission` in tests of the code that produces
 * candidates (the extraction passes, the episode pass).
 *
 *   jest.mock('@/lib/memory/admission', () =>
 *     require('../../../helpers/admission-mock').admissionModuleMock())
 *
 * `mockAdmitRow` receives each admission as `(row, opts)` — the row the
 * candidate becomes (`toAdmissionRow`) — so a test asserts on the fields that
 * would be written. Its resolved value is the outcome; build one with
 * {@link admissionOutcome}. The pure helpers (`admissionInserted`,
 * `describeAdmission`) and `linkBothWays` are the real ones; the admission lock
 * just runs its work. A suite that plays the job child needs the real module.
 */

import type { Memory } from '@/lib/schemas/types'
import type { AdmissionAction, AdmissionOutcome } from '@/lib/memory/admission/types'
import { ADMISSION_THRESHOLDS } from '@/lib/memory/settings-defaults'

export const mockAdmitRow = jest.fn()

/**
 * The two halves of admission as extraction calls them, over a mocked
 * `admitCandidate`: preparing always succeeds and embeds nothing, and admitting
 * asks `admitCandidate` as a caller of the whole door would.
 */
export function admissionHalves(admitCandidate: (candidate: unknown, resolved: unknown, opts: unknown) => unknown) {
  return {
    prepareCandidate: jest.fn(async (candidate: unknown, resolved: unknown) => ({ kind: 'prepared', prepared: { candidate, resolved } })),
    admitPreparedCandidate: jest.fn(async (prepared: { candidate: unknown; resolved: unknown }, opts: unknown) =>
      admitCandidate(prepared.candidate, prepared.resolved, opts)),
  }
}

export function admissionModuleMock() {
  const { toAdmissionRow } = jest.requireActual('@/lib/memory/candidate')
  const outcome = jest.requireActual('@/lib/memory/admission/outcome')
  const { describeAdmission } = jest.requireActual('@/lib/memory/admission/describe')
  const { linkBothWays } = jest.requireActual('@/lib/memory/admission/links')
  const admitCandidate = jest.fn((candidate: unknown, resolved: unknown, opts: unknown) =>
    mockAdmitRow(toAdmissionRow(candidate, resolved), opts),
  )
  return {
    admitCandidate,
    ...admissionHalves(admitCandidate),
    admissionInserted: outcome.admissionInserted,
    admissionReinforced: outcome.admissionReinforced,
    describeAdmission,
    linkBothWays,
    withAdmissionLock: (_characterId: string, fn: () => Promise<unknown>) => fn(),
  }
}

/** An outcome for `mockAdmitRow` to resolve with. */
export function admissionOutcome(
  kind: AdmissionAction['kind'],
  memory: Partial<Memory> | null,
  extra: { linkTo?: string[]; novelDetails?: string[] } = {},
): AdmissionOutcome {
  const into = memory?.id ?? 'unknown'
  const action: AdmissionAction =
    kind === 'insert'
      ? { kind }
      : kind === 'insert-linked'
        ? { kind, linkTo: extra.linkTo ?? [], reason: 'band' }
        : kind === 'reinforce'
          ? { kind, into }
          : kind === 'absorb'
            ? { kind, into }
            : kind === 'promote-and-reinforce'
              ? { kind, into, withFootnotes: true }
              : { kind: 'reject', reason: 'embedding-failed' }
  return {
    action,
    memory: memory as Memory | null,
    novelDetails: extra.novelDetails ?? [],
    linkedIds: extra.linkTo ?? [],
    trace: {
      thresholds: ADMISSION_THRESHOLDS,
      assessments: [],
      embeddingAttempts: 1,
      orphansIgnored: 0,
      searchedK: 5,
      notes: kind === 'reject' ? ['embedding failed after retry (provider down)'] : [],
    },
  }
}
