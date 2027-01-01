/**
 * `admitCandidate` — how a memory enters the Commonplace Book (memory
 * refactor §3.6).
 *
 * Two halves, split across processes:
 *
 *  1. **Wherever it is called** (the job child for an extraction, the parent
 *     for the Memories API): the candidate becomes its row, passes the safety
 *     nets (`prepare.ts`), and is embedded — the expensive part, one retry
 *     ({@link prepareCandidate}). A candidate that cannot be embedded is
 *     rejected; nothing is written (invariant 4). The preparation says whether
 *     the failure was a passing one (`embeddingFailureKind`): extraction
 *     prepares every candidate of a window before it admits the first, and
 *     admits none when an outage took one of them (`extraction/run.ts`).
 *  2. **In the parent** ({@link admitPrepared}): top-K search over both tiers,
 *     hydrate, {@link decideAdmission}, write, update the index, publish
 *     `memories`. From the child this is one host-RPC call (`admitMemory`), so
 *     every admission reads and writes the real rows on the read-write
 *     connection: a second candidate in the same job sees the first's row and
 *     reinforces it instead of inserting a twin (bug 209), and the count moves
 *     only through the atomic `incrementReinforcement`.
 *
 * Four guards keep the parent half honest:
 *
 *  - **No memory for an archived holder.** Once a character's `archivedAt` is
 *    set the archive prunes what its bundle carries; a memory admitted after
 *    that is in no bundle and lands on a tombstone (#675). The parent reads
 *    the holder's row afresh under the lock (a job child's read is buffered
 *    and may be stale) and rejects the write (`holder-archived`).
 *  - **One admission per character at a time.** Search → decide → write spans
 *    several awaits; two jobs admitting for one character would each miss the
 *    other's new row and both insert. A per-character lock serialises them.
 *  - **A retried job does not count twice.** Admission commits at once, outside
 *    the job's write batch, so a job that fails after admitting and is retried
 *    would otherwise reinforce the same observations again. From the child each
 *    admission carries a key (`jobId : content : occurrence-in-attempt`); the
 *    parent remembers the outcome per key and answers a repeat from memory.
 *  - **A target that vanishes is not a lost observation.** If the row the
 *    decision folded into is retired before the write lands, admission decides
 *    once more against the index as it now stands, and inserts if the target
 *    vanishes again.
 *
 * @module memory/admission/admit
 */

import { createHash } from 'node:crypto'
import type { Memory } from '@/lib/schemas/types'
import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { generateEmbeddingForUser, EmbeddingError } from '@/lib/embedding/embedding-service'
import { embeddingFailureKind, type EmbeddingFailureKind } from '@/lib/embedding/failure-kind'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { trackActivity } from '@/lib/background-jobs/activity-registry'
import { publishRealtime } from '@/lib/realtime/bus'
import { embeddingTextFor, lexicalEmbeddingTextFor, memoryIndex } from '../index-store'
import { dropChildMemoryIndex } from '../index-store/child-cache'
import { refreshMemoryTimeZone } from '../time/calendar-refresh'
import { ADMISSION_THRESHOLDS, admissionThresholdsForProvider } from '../settings-defaults'
import { toAdmissionRow, type MemoryCandidate, type ResolvedCandidateTime } from '../candidate'
import { decideAdmission } from './decide'
import { foldInto, FOLD_CAPS, type FoldPlan } from './fold'
import { ADMISSION_TOP_K, gatherNeighbours, type NeighbourProbe } from './neighbours'
import { bookNeighbours, recordBookFold, recordBookInsert, withBookFolds, type DryRunBook } from './dry-run-book'
import { applyEpisodicFallbackAnchors, applyNamePresenceCheck } from './prepare'
import { applyFold, asItNowStands, insertRow, raiseImportance, withoutEmbedding } from './apply'
import { linkBothWays } from './links'
import { admissionInserted } from './outcome'
import { recordAdmissionInsert } from './rate-ledger'
import type { AdmissionAction, AdmissionOutcome, AdmissionRow, AdmissionTrace } from './types'
import { processSingleton } from '@/lib/utils/process-singleton'
import { createKeyedLock } from '@/lib/utils/keyed-lock'
import { isJobChild } from '@/lib/process/runtime'
import { subjectsOfDigests, whileDigestsChange } from '../commonplace-owed'
import { getErrorMessage } from '@/lib/error-utils'

const log = logger.child({ module: 'memory:admission' })

/** Milliseconds before the one embedding retry. */
const EMBEDDING_RETRY_DELAY_MS = 500

/** How long the parent remembers a keyed admission's outcome (covers a job's retries). */
const ADMISSION_LEDGER_TTL_MS = 24 * 60 * 60 * 1000
/** Most keyed outcomes the parent keeps; the oldest go first. */
const ADMISSION_LEDGER_MAX = 5000

export interface AdmitOptions {
  userId: string
  /**
   * Decide and return without writing (the extraction dry run). The candidate
   * is still embedded and its neighbours searched, so the outcome names the
   * action live admission would take; nothing is inserted, folded, linked or
   * counted, and the outcome's `memory` is the row it would fold into (null
   * for an insert).
   */
  dryRun?: boolean
  /** A rebuild of history: the insert is not counted towards the extraction rate limit. */
  backfill?: boolean
  /**
   * With `dryRun`, in the parent: the dry run's scratch book — rows the
   * regenerate would retire are searched past, and this run's would-be
   * inserts are neighbours too (`dry-run-book.ts`).
   */
  dryRunBook?: DryRunBook
  /**
   * Rows the caller is about to retire (a scene close's automatic episodes):
   * searched past, so the candidate never folds into or links to a row that
   * will not survive the caller's own job.
   */
  searchPast?: readonly string[]
}

/** What the child hands the parent over host-RPC (`admitMemory`). Structured-clone safe. */
export interface AdmitPreparedRequest {
  row: AdmissionRow
  embedding: Float32Array
  /**
   * The provider that made `embedding` (`BUILTIN` is TF-IDF), so the parent
   * decides on that vector's cosine scale. Absent reads as neural.
   */
  embeddingProvider?: string | null
  userId: string
  embeddingAttempts: number
  notes: string[]
  /** `jobId:content:n` from the job child; absent outside a job. */
  idempotencyKey?: string | null
  /** Decide only; see {@link AdmitOptions.dryRun}. */
  dryRun?: boolean
  /** Not counted towards the rate limit; see {@link AdmitOptions.backfill}. */
  backfill?: boolean
  /** Rows searched past; see {@link AdmitOptions.searchPast}. */
  searchPast?: string[]
}

/**
 * A candidate that is ready to be admitted: its row as it will be stored, and
 * the vector made of it. Nothing has been searched, decided or written.
 */
export type PreparedCandidate = Pick<
  AdmitPreparedRequest,
  'row' | 'embedding' | 'embeddingProvider' | 'embeddingAttempts' | 'notes'
>

/** What {@link prepareCandidate} made of a candidate. */
export type CandidatePreparation =
  | { kind: 'prepared'; prepared: PreparedCandidate }
  /**
   * It cannot be admitted, and `outcome` is the reject to report.
   * `embeddingFailure` is null when it had no text to embed.
   */
  | { kind: 'rejected'; outcome: AdmissionOutcome; embeddingFailure: EmbeddingFailureKind | null }

/** The candidate's text, for neighbours the index cannot compare (bug 237). */
function neighbourProbe(row: AdmissionRow, userId: string): NeighbourProbe {
  return { text: `${row.summary}\n${row.content}`, userId }
}

function rejected(reason: 'embedding-failed' | 'empty' | 'holder-archived', notes: string[], attempts: number): AdmissionOutcome {
  return {
    action: { kind: 'reject', reason },
    memory: null,
    novelDetails: [],
    linkedIds: [],
    trace: {
      thresholds: ADMISSION_THRESHOLDS,
      assessments: [],
      embeddingAttempts: attempts,
      orphansIgnored: 0,
      searchedK: 0,
      notes,
    },
  }
}

type EmbeddedRow =
  | { embedding: Float32Array; provider: string | null; attempts: number }
  | { embedding: null; failure: EmbeddingFailureKind; attempts: number }

/**
 * Embed the row as it will be stored (anchor line included), one retry. The
 * profile, its key and the vocabulary are read strictly: a read that failed is
 * a passing failure, and must not be taken for embedding not being set up.
 */
async function embedRow(row: AdmissionRow, timeZone: string, userId: string, notes: string[]): Promise<EmbeddedRow> {
  const text = embeddingTextFor(row, timeZone)
  const call = { priority: 'background' as const, lexicalText: lexicalEmbeddingTextFor(row) }
  const embed = () => withStrictRepositoryFailures(() => generateEmbeddingForUser(text, undefined, call))
  const describe = (e: unknown) => (e instanceof EmbeddingError ? e.message : String(e))
  try {
    const { embedding, provider } = await embed()
    return { embedding, provider: provider ?? null, attempts: 1 }
  } catch (first) {
    notes.push(`embedding attempt 1 failed (${describe(first)})`)
    try {
      await new Promise((resolve) => setTimeout(resolve, EMBEDDING_RETRY_DELAY_MS))
      const { embedding, provider } = await embed()
      return { embedding, provider: provider ?? null, attempts: 2 }
    } catch (second) {
      const failure = embeddingFailureKind(second)
      notes.push(`embedding failed after retry (${describe(second)})`)
      log.warn('Memory not admitted: embedding failed after retry', {
        characterId: row.characterId,
        userId,
        failure,
        error: describe(second),
      })
      return { embedding: null, failure, attempts: 2 }
    }
  }
}

/** A stable key for what a row says and whom it is about (not where it came from in time). */
export function admissionContentKey(row: AdmissionRow): string {
  return createHash('sha1')
    .update(JSON.stringify([
      row.characterId,
      row.aboutCharacterId ?? null,
      row.kind ?? 'semantic',
      row.source ?? 'MANUAL',
      row.summary,
      row.content,
      row.sourceMessageId ?? null,
      row.occurredAt ?? null,
    ]))
    .digest('hex')
}

/**
 * Admit one candidate. The only way an AUTO row is created (invariant 4); the
 * Memories API's hand-written rows come through here too.
 */
export async function admitCandidate(
  candidate: MemoryCandidate,
  resolved: ResolvedCandidateTime,
  opts: AdmitOptions,
): Promise<AdmissionOutcome> {
  return admitRow(toAdmissionRow(candidate, resolved), opts)
}

/**
 * From the job child, have the parent do the part of a pass's work that must
 * commit at once: an admission, and what stands or falls with it (the fold
 * cursor past the slice, an episode's fragment links). Outside admission only
 * the extraction modules use it (`cursors.ts`, `fragments.ts`).
 */
export async function askMemoryHost<T>(
  method: 'admitMemory' | 'advanceFoldCursor' | 'linkFragments',
  request: object,
): Promise<T> {
  const { callHost } = await import('@/lib/background-jobs/child/host-rpc-client')
  return callHost<T>(method, request)
}

/** {@link admitCandidate} for a row already built from a candidate. */
export async function admitRow(row: AdmissionRow, opts: AdmitOptions): Promise<AdmissionOutcome> {
  // Memories formed outside a job (a tool call, the API) have no job row to
  // count them, so admission registers itself. Re-entrant by kind.
  return trackActivity('memory', async () => {
    const preparation = await prepareRow(row, opts.userId)
    return preparation.kind === 'prepared' ? admitPreparedCandidate(preparation.prepared, opts) : preparation.outcome
  })
}

/**
 * The first half of {@link admitCandidate}, and all of it that is slow: the
 * safety nets and the embedding. Writes nothing. A caller whose candidates
 * stand or fall together prepares them all, then hands each to
 * {@link admitPreparedCandidate}.
 */
export async function prepareCandidate(
  candidate: MemoryCandidate,
  resolved: ResolvedCandidateTime,
  opts: Pick<AdmitOptions, 'userId'>,
): Promise<CandidatePreparation> {
  return trackActivity('memory', () => prepareRow(toAdmissionRow(candidate, resolved), opts.userId))
}

async function prepareRow(row: AdmissionRow, userId: string): Promise<CandidatePreparation> {
  const notes: string[] = []
  if (!row.content?.trim() || !row.summary?.trim()) {
    log.debug('Memory not admitted: empty text', { characterId: row.characterId })
    return { kind: 'rejected', outcome: rejected('empty', notes, 0), embeddingFailure: null }
  }

  const timeZone = await refreshMemoryTimeZone()
  let ready = await applyNamePresenceCheck(row, notes)
  ready = applyEpisodicFallbackAnchors(ready, timeZone)

  const embedded = await embedRow(ready, timeZone, userId, notes)
  if (!embedded.embedding) {
    return {
      kind: 'rejected',
      outcome: rejected('embedding-failed', notes, embedded.attempts),
      embeddingFailure: embedded.failure,
    }
  }
  log.debug('Memory candidate prepared', { characterId: row.characterId, embeddingAttempts: embedded.attempts })
  return {
    kind: 'prepared',
    prepared: {
      row: ready,
      embedding: embedded.embedding,
      embeddingProvider: embedded.provider,
      embeddingAttempts: embedded.attempts,
      notes,
    },
  }
}

/** The second half of {@link admitCandidate}: search, decide and write, in the parent wherever it is called. */
export async function admitPreparedCandidate(prepared: PreparedCandidate, opts: AdmitOptions): Promise<AdmissionOutcome> {
  return trackActivity('memory', async () => {
    const request: AdmitPreparedRequest = {
      ...prepared,
      userId: opts.userId,
      ...(opts.dryRun ? { dryRun: true } : {}),
      ...(opts.backfill ? { backfill: true } : {}),
      ...(opts.searchPast && opts.searchPast.length > 0 ? { searchPast: [...opts.searchPast] } : {}),
    }
    if (!isJobChild()) return opts.dryRun ? decideOnly(request, opts.dryRunBook) : admitPrepared(request)
    // A dry run writes nothing, so it carries no idempotency key.
    if (!opts.dryRun) {
      const { nextAdmissionKey } = await import('@/lib/background-jobs/child/child-repositories-proxy')
      request.idempotencyKey = nextAdmissionKey(admissionContentKey(prepared.row))
    }
    return askMemoryHost<AdmissionOutcome>('admitMemory', request)
  })
}

// ---------------------------------------------------------------------------
// Parent-side guards
// ---------------------------------------------------------------------------

/**
 * Run `fn` after every earlier admission for this character has finished.
 * Exported as {@link withAdmissionLock} for the other parent-side writers that
 * fold rows together (maintenance's near-duplicate fold, consolidation and
 * staleness writes).
 */
const withCharacterLock = createKeyedLock('memory.admission.characterLocks')

export const withAdmissionLock = withCharacterLock

/** Outcomes of keyed admissions, oldest first (Map keeps insertion order). */
const admissionLedger = processSingleton('memory.admission.ledger', () => new Map<string, { outcome: AdmissionOutcome; at: number }>())

function recallAdmission(key: string, now: number): AdmissionOutcome | null {
  const entry = admissionLedger.get(key)
  if (!entry) return null
  if (now - entry.at > ADMISSION_LEDGER_TTL_MS) {
    admissionLedger.delete(key)
    return null
  }
  return entry.outcome
}

function recordAdmission(key: string, outcome: AdmissionOutcome, now: number): void {
  admissionLedger.set(key, { outcome, at: now })
  for (const [oldest, entry] of admissionLedger) {
    if (admissionLedger.size <= ADMISSION_LEDGER_MAX && now - entry.at <= ADMISSION_LEDGER_TTL_MS) break
    admissionLedger.delete(oldest)
  }
}

/**
 * Whether the holder is archived, read on the parent's own connection. A read
 * that fails does not block admission (logged): the archive's prune keeps
 * anything its bundle does not carry, so a memory let through is not lost.
 */
async function holderIsArchived(characterId: string): Promise<boolean> {
  try {
    const holder = await getRepositories().characters.findByIdRaw(characterId)
    return !!holder?.archivedAt
  } catch (error) {
    log.debug('Could not read the holder before admission; admitting', { characterId, error: getErrorMessage(error) })
    return false
  }
}

/** Test hook. */
export function resetAdmissionStateForTests(): void {
  admissionLedger.clear()
}

/**
 * Hand the job child the vectors and tiers just written, so its cache is
 * patched rather than dropped. Best-effort.
 */
async function patchChildIndex(characterId: string, entries: IndexEntry[]): Promise<void> {
  if (entries.length === 0) return
  try {
    const { patchChildMemoryIndex } = await import('@/lib/background-jobs/host/processor-host')
    patchChildMemoryIndex(characterId, entries)
  } catch (error) {
    log.debug('Could not patch the job child\'s memory index cache', {
      characterId,
      error: getErrorMessage(error),
    })
  }
}

// ---------------------------------------------------------------------------
// The parent half
// ---------------------------------------------------------------------------

/**
 * The parent half: search, decide, write. Never call it from the job child —
 * {@link admitPreparedCandidate} reaches it over host-RPC.
 */
export async function admitPrepared(request: AdmitPreparedRequest): Promise<AdmissionOutcome> {
  if (isJobChild()) {
    throw new Error('admitPrepared runs in the parent; the job child admits through host-RPC (admitMemory)')
  }
  const { row, embedding, userId, idempotencyKey } = request
  const characterId = row.characterId

  if (request.dryRun) return decideOnly(request)

  return withCharacterLock(characterId, async () => {
    const now = Date.now()
    if (idempotencyKey) {
      const earlier = recallAdmission(idempotencyKey, now)
      if (earlier) {
        log.debug('Admission already made by an earlier attempt of this job; nothing written', {
          characterId,
          action: earlier.action.kind,
          memoryId: earlier.memory?.id ?? null,
        })
        return {
          ...earlier,
          trace: { ...earlier.trace, notes: [...earlier.trace.notes, 'already admitted by an earlier attempt of this job'] },
        }
      }
    }

    if (await holderIsArchived(characterId)) {
      log.info('Memory not admitted: its holder is archived', { characterId, source: row.source, keyed: !!idempotencyKey })
      const outcome = rejected('holder-archived', [...request.notes, 'holder is archived; nothing written'], request.embeddingAttempts)
      if (idempotencyKey) recordAdmission(idempotencyKey, outcome, now)
      return outcome
    }

    const notes = [...request.notes]
    let trace: AdmissionTrace | null = null
    let applied: Applied | null = null
    let neighbourCount = 0
    let bestCosine: number | null = null

    const thresholds = admissionThresholdsForProvider(request.embeddingProvider)
    const searchPast = request.searchPast && request.searchPast.length > 0 ? new Set(request.searchPast) : null
    if (searchPast) log.debug('Admission searches past rows the caller is retiring', { characterId, count: searchPast.size })
    for (let attempt = 0; attempt < 2 && !applied; attempt++) {
      const gathered = await gatherNeighbours(characterId, embedding, {
        probe: neighbourProbe(row, userId),
        ...(searchPast ? { exclude: searchPast } : {}),
      })
      const decision = decideAdmission({
        candidate: {
          holderId: characterId,
          aboutId: row.aboutCharacterId,
          kind: row.kind,
          source: row.source,
          occurredAt: row.occurredAt,
          content: row.content,
          entities: row.entities,
          narrativeTime: row.narrativeTime,
          keywords: row.keywords,
          sourceMessageId: row.sourceMessageId,
          sceneCloseId: row.sceneCloseId,
        },
        neighbours: gathered.neighbours,
        thresholds,
      })
      trace = {
        thresholds,
        assessments: decision.assessments,
        embeddingAttempts: request.embeddingAttempts,
        orphansIgnored: gathered.orphanIds.length,
        searchedK: gathered.searchedK,
        notes,
      }
      neighbourCount = gathered.neighbours.length
      bestCosine = gathered.neighbours[0]?.cosine ?? null
      const neighbourById = new Map(gathered.neighbours.map((n) => [n.memory.id, n.memory]))

      const result = await applyDecision(decision.action, row, embedding, neighbourById, userId, notes)
      if (result !== 'vanished') {
        applied = result
      } else if (attempt === 0) {
        notes.push('target retired before the write; deciding again')
        log.debug('Admission target vanished; deciding again', { characterId, action: decision.action.kind })
      } else {
        notes.push('target retired again; inserted instead')
        log.warn('Admission target vanished twice; inserting the candidate', { characterId })
        applied = (await applyAction({ kind: 'insert' }, row, embedding, new Map(), userId, notes)) as Applied
      }
    }

    const outcome: AdmissionOutcome = {
      action: applied!.action,
      memory: applied!.memory,
      novelDetails: applied!.novelDetails,
      linkedIds: applied!.linkedIds,
      trace: trace!,
    }

    if (outcome.memory) publishRealtime('memories')
    if (admissionInserted(outcome) && row.source === 'AUTO' && !request.backfill) recordAdmissionInsert(characterId)
    void patchChildIndex(characterId, applied!.indexEntries)
    if (admissionInserted(outcome)) {
      // The maintenance watermarks (the cap and consolidation's backlog) count
      // the row just written; the ledger they consult lives here in the parent.
      void import('../maintenance/triggers')
        .then((mod) => mod.maybeEnqueueMaintenance([characterId]))
        .catch((error) => log.debug('Maintenance watermark check skipped after admission', { characterId, error: String(error) }))
    }
    if (idempotencyKey) recordAdmission(idempotencyKey, outcome, now)

    log.debug('Memory admitted', {
      characterId,
      action: outcome.action.kind,
      memoryId: outcome.memory?.id ?? null,
      neighbours: neighbourCount,
      bestCosine,
      novelDetails: outcome.novelDetails.length,
      linked: outcome.linkedIds.length,
      lineBound: outcome.trace.assessments.filter((a) => a.excludedBy === 'line-bound').length,
      keyed: !!idempotencyKey,
      thresholdScale: thresholds === ADMISSION_THRESHOLDS ? 'neural' : 'tfidf',
    })
    return outcome
  })
}

/**
 * The dry run's parent half: search and decide as live admission would, and
 * write nothing. The outcome's `memory` is the row the action names (the fold
 * target), or null for an insert.
 */
async function decideOnly(request: AdmitPreparedRequest, book?: DryRunBook): Promise<AdmissionOutcome> {
  const { row, embedding } = request
  const thresholds = admissionThresholdsForProvider(request.embeddingProvider)
  const gathered = await gatherNeighbours(row.characterId, embedding, {
    ...(book ? { exclude: book.retiring } : {}),
    probe: neighbourProbe(row, request.userId),
  })
  if (book) {
    gathered.neighbours = withBookFolds(book, [...gathered.neighbours, ...bookNeighbours(book, row.characterId, embedding)])
      .sort((a, b) => b.cosine - a.cosine)
      .slice(0, ADMISSION_TOP_K)
  }
  const decision = decideAdmission({
    candidate: {
      holderId: row.characterId,
      aboutId: row.aboutCharacterId,
      kind: row.kind,
      source: row.source,
      occurredAt: row.occurredAt,
      content: row.content,
      entities: row.entities,
      narrativeTime: row.narrativeTime,
      keywords: row.keywords,
      sourceMessageId: row.sourceMessageId,
      sceneCloseId: row.sceneCloseId,
    },
    neighbours: gathered.neighbours,
    thresholds,
  })
  const action = decision.action
  const target =
    action.kind === 'absorb' || action.kind === 'reinforce' || action.kind === 'promote-and-reinforce'
      ? gathered.neighbours.find((n) => n.memory.id === action.into)?.memory ?? null
      : null
  if (book && (action.kind === 'insert' || action.kind === 'insert-linked')) recordBookInsert(book, row, embedding)
  if (book && target) {
    const plan = foldsWords(action) ? planCandidateFold(target, row, observationTime(row)) : null
    recordBookFold(book, target, plan, action.kind === 'promote-and-reinforce')
  }
  log.debug('Admission decided (dry run; nothing written)', {
    characterId: row.characterId,
    action: action.kind,
    targetId: target?.id ?? null,
    neighbours: gathered.neighbours.length,
  })
  return {
    action,
    memory: target ? withoutEmbedding(target) : null,
    novelDetails: [],
    linkedIds: action.kind === 'insert-linked' ? [...action.linkTo] : [],
    trace: {
      thresholds,
      assessments: decision.assessments,
      embeddingAttempts: request.embeddingAttempts,
      orphansIgnored: gathered.orphanIds.length,
      searchedK: gathered.searchedK,
      notes: [...request.notes, 'dry run: decided, nothing written'],
    },
  }
}

type IndexEntry = { id: string; embedding: Float32Array; tier: 'hot' | 'cold' }

interface Applied {
  action: AdmissionAction
  memory: Memory | null
  novelDetails: string[]
  linkedIds: string[]
  /** Vectors and tiers this write changed, for the job child's cache. */
  indexEntries: IndexEntry[]
}

/** The row's vector and tier as a cache entry, when it carries one. */
function indexEntryOf(memory: Memory): IndexEntry[] {
  const embedding = memory.embedding
  if (!(embedding instanceof Float32Array) || embedding.length === 0) return []
  return [{ id: memory.id, embedding, tier: memory.tier === 'cold' ? 'cold' : 'hot' }]
}

/** Whether an action folds the candidate's words in, not only its count. */
function foldsWords(action: AdmissionAction): boolean {
  return action.kind === 'reinforce' || (action.kind === 'promote-and-reinforce' && action.withFootnotes)
}

/**
 * When the candidate was observed. A regenerate or backfill dates it to the
 * source message, as its inserts are (`insertRow`), never wall-clock now (A13).
 */
function observationTime(row: AdmissionRow): string {
  return row.sourceMessageTimestamp ?? new Date().toISOString()
}

/** The one combine, with the candidate as a source of one observation. */
function planCandidateFold(target: Memory, row: AdmissionRow, observedAt: string): FoldPlan {
  return foldInto(
    target,
    [{
      content: row.content,
      occurredAt: row.occurredAt,
      narrativeTime: row.narrativeTime,
      entities: row.entities,
      reinforcementCount: 1,
      lastReinforcedAt: observedAt,
    }],
    FOLD_CAPS,
  )
}

/**
 * {@link applyAction}, and the Commonplace file of a digest that took the
 * candidate in. Not for one that was only counted: that can move the digest up
 * in its file and changes nothing it says, happens turn after turn, and each
 * new file is a document to embed. The next writing of the file has the order.
 */
async function applyDecision(...args: Parameters<typeof applyAction>): Promise<Applied | 'vanished'> {
  const [action, row, , neighbours] = args
  const target = 'into' in action ? neighbours.get(action.into) : undefined
  const restated = target !== undefined && (
    foldsWords(action) || action.kind === 'promote-and-reinforce' || (row.source === 'MANUAL' && (row.importance ?? 0) > target.importance)
  )
  const subjects = restated ? subjectsOfDigests([target]) : new Set<string>()
  const result = await whileDigestsChange((owe) => {
    owe(row.characterId, subjects)
    return applyAction(...args)
  })
  if (subjects.size > 0) {
    // Never throws. A file that failed stays owed.
    const { mirrorCommonplaceForSubjects } = await import('../commonplace-mirror')
    const written = await mirrorCommonplaceForSubjects(row.characterId, subjects)
    log.debug('Refreshed the Commonplace file of a digest that took a memory in', { characterId: row.characterId, action: action.kind, written })
  }
  return result
}

/**
 * Write one decision. `'vanished'` when the row it folds into is gone before
 * the write lands (retired meanwhile); the caller decides again.
 */
async function applyAction(
  action: AdmissionAction,
  row: AdmissionRow,
  embedding: Float32Array,
  neighbours: ReadonlyMap<string, Memory>,
  userId: string,
  notes: string[],
): Promise<Applied | 'vanished'> {
  const none = { novelDetails: [] as string[], linkedIds: [] as string[], indexEntries: [] as IndexEntry[] }
  switch (action.kind) {
    case 'reject':
      return { action, memory: null, ...none }

    case 'insert': {
      const memory = await insertRow(row, embedding)
      return { action, memory: withoutEmbedding(memory), ...none, indexEntries: [{ id: memory.id, embedding, tier: 'hot' }] }
    }

    case 'insert-linked': {
      const memory = await insertRow(row, embedding)
      const linkedIds = await linkBothWays(row.characterId, memory.id, action.linkTo)
      // The post-link row: callers that union `relatedMemoryIds` must start
      // from the links written here (bug 26).
      return {
        action,
        memory: withoutEmbedding({ ...memory, relatedMemoryIds: linkedIds }),
        novelDetails: [],
        linkedIds,
        indexEntries: [{ id: memory.id, embedding, tier: 'hot' }],
      }
    }

    case 'absorb':
    case 'reinforce':
    case 'promote-and-reinforce': {
      let target = neighbours.get(action.into)
      if (!target) {
        // The decider only names neighbours it was shown.
        throw new Error(`Admission target ${action.into} is not among the gathered neighbours`)
      }
      if (action.kind === 'promote-and-reinforce') {
        // The world asked for a cap-demoted row again: back to the hot tier.
        // Retired meanwhile, the tier move touches nothing.
        const moved = await memoryIndex.setTier(target.characterId, [target.id], 'hot', { supersededById: null })
        if (moved === 0) return 'vanished'
        target = { ...target, tier: 'hot', supersededById: null }
        notes.push(`promoted cold row ${target.id} to hot`)
      }
      // Scoring the neighbours can wait for the provider, row by row, and the
      // target was read before that. Plan against the row as it is now: an edit
      // made meanwhile keeps its anchors, and its vector is the one handed on.
      target = await asItNowStands(target)

      const observedAt = observationTime(row)
      const withFootnotes = foldsWords(action)
      let memory: Memory | null
      let novelDetails: string[] = []
      if (withFootnotes) {
        const plan = planCandidateFold(target, row, observedAt)
        memory = await applyFold(target, plan, { userId })
        novelDetails = memory ? plan.footnotes : []
      } else {
        // Count only: a near-duplicate's text and vector stay as they are.
        const counted = await getRepositories().memories.incrementReinforcement(
          target.characterId,
          target.id,
          observedAt,
          1,
        )
        memory = counted ? { ...target, ...counted } : null
      }
      if (!memory) {
        log.debug('Admission target vanished before the write', { memoryId: action.into })
        return 'vanished'
      }
      if (row.source === 'MANUAL') memory = await raiseImportance(memory, row.importance)
      const changedIndex = action.kind === 'promote-and-reinforce' || (withFootnotes && memory.embedding !== target.embedding)
      const indexEntries = changedIndex ? indexEntryOf(memory) : []
      // No vector to send: the row was deleted meanwhile, could not be read
      // again, or holds no vector. The child reloads what there is.
      if (changedIndex && indexEntries.length === 0) dropChildMemoryIndex(memory.characterId)
      return { action, memory: withoutEmbedding(memory), novelDetails, linkedIds: [], indexEntries }
    }
  }
}
