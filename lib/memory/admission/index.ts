/**
 * Admission: how a memory enters or changes in the Commonplace Book (memory
 * refactor §3.6).
 *
 *  - `admitCandidate` — the one way a candidate becomes (or reinforces) a row;
 *    decides in the parent, over host-RPC from the job child.
 *    `prepareCandidate` and `admitPreparedCandidate` are its two halves, for a
 *    caller whose candidates stand or fall together.
 *  - `admitConfirmedText` — the same for a job whose text needs no model, with
 *    the answer to whether a holder that missed out is worth a retry.
 *  - `decideAdmission` — the pure decision.
 *  - `foldInto` / `applyFold` — the one combine, and its writes; `mayTakeIn`
 *    says whether one memory may take in another at all.
 *  - `updateMemory` — a hand edit.
 *
 * @module memory/admission
 */

export {
  admitCandidate,
  admitRow,
  admitPrepared,
  prepareCandidate,
  admitPreparedCandidate,
  admissionContentKey,
  askMemoryHost,
  withAdmissionLock,
  type AdmitOptions,
  type AdmitPreparedRequest,
  type CandidatePreparation,
  type PreparedCandidate,
} from './admit'
export { admitConfirmedText, type ConfirmedTextAttempt, type ConfirmedTextResult } from './confirmed-text'
export { admissionInserted, admissionReinforced, isNearDuplicateDecision } from './outcome'
export { decideAdmission, occasionsAreDistinct, type AdmissionCandidateView } from './decide'
export { foldInto, foldAddsDetails, mayTakeIn, FOLD_CAPS, type FoldPlan, type FoldSource, type FoldSurvivor, type FoldCaps } from './fold'
export { applyFold } from './apply'
export { linkBothWays } from './links'
export {
  supersedeStaleMemories,
  supersedeStaleMemoriesOnHost,
  staleMoveSkipReason,
  type StaleMove,
  type StaleMoveSkip,
  type SupersedeStaleRequest,
  type SupersedeStaleResult,
} from './staleness-writes'
export { countRecentAdmissions, RATE_LEDGER_WINDOW_MS } from './rate-ledger'
export { createDryRunBook, type DryRunBook } from './dry-run-book'
export { extractNovelDetails } from './novel-details'
export { describeAdmission } from './describe'
export type {
  AdmissionAction,
  AdmissionActionKind,
  AdmissionDecision,
  AdmissionNeighbour,
  AdmissionOutcome,
  AdmissionRow,
  AdmissionTrace,
  NeighbourAssessment,
  NeighbourExclusion,
} from './types'
export {
  updateMemory,
  requestMemoryEdit,
  editMemoryOnHost,
  type MemoryEditRequest,
  type MemoryEditPatch,
  type MemoryEditPlanner,
  type MemoryLoadedValues,
  type UpdateMemoryResult,
} from './update-memory'
