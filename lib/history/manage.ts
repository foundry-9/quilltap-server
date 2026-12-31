/**
 * The operator's side of a history, run in the parent from the routes:
 * starting one, changing its sweep, **Sweep now**, and reviewing what was
 * filed. Only `lib/history/` and `lib/scene-close/` write the history tables
 * (a grep-test holds it).
 *
 * @module history/manage
 */

import { DomainError } from '@/lib/domain-error'
import { getRepositories } from '@/lib/repositories/factory'
import { enqueueHistorySweep, isHistorySweepInFlight } from '@/lib/background-jobs/queue-service'
import { readOr } from '@/lib/database/repositories/read-or'
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard'
import { getHistorySettings } from '@/lib/instance-settings'
import { HistorySettingsSchema } from '@/lib/schemas/settings.types'
import { publishRealtime } from '@/lib/realtime/bus'
import type { History, HistoryFiling, HistoryOwnerKind } from '@/lib/schemas/history.types'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { HISTORY_RUBRIC_PATH, HISTORY_STANDING_PATH, blankStandingDocument, defaultRubricDocument } from './entry'
import {
  createHistoryDocument,
  deleteHistoryDocument,
  historyPathTaken,
  historyStoreRefusal,
  resolveHistoryOwnerStore,
} from './store'
import { countWords, readStandingFacts } from './standing'
import { readDraftingSettings } from './route'
import type { HistoryFilingView, HistoryView } from './view-types'

const moduleLogger = logger.child({ module: 'history.manage' })

/** A refusal the operator can act on. */
export class HistoryActionError extends DomainError {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) {
    super(message, { status, code: null })
    this.name = 'HistoryActionError'
  }
}

export type { HistoryFilingView, HistoryView } from './view-types'

/** The owner's name, from its row: a store that cannot be read does not hide its history. */
async function ownerName(ownerKind: HistoryOwnerKind, ownerId: string | null): Promise<string> {
  const repos = getRepositories()
  if (ownerKind === 'general') return 'Quilltap General'
  if (!ownerId) return ownerKind === 'project' ? 'Project' : 'Group'
  const row = ownerKind === 'project' ? await repos.projects.findByIdRaw(ownerId) : await repos.groups.findByIdRaw(ownerId)
  if (!row) throw new HistoryActionError(`No such ${ownerKind}.`, 404)
  return row.name
}

/**
 * Whether an entry's document is still there. A store that is gone or closed
 * holds none; one that cannot be read may, so the entry is not offered as gone.
 */
function entryStands(mountPointId: string, path: string): Promise<boolean> {
  return readOr(true, async () => {
    try {
      return await historyPathTaken(mountPointId, path)
    } catch (error) {
      if (isUnreadableError(error)) throw error
      return false
    }
  }, 'the entry is shown as still there')
}

/** The history card's view of one owner. */
export async function readHistoryView(ownerKind: 'project' | 'group', ownerId: string): Promise<HistoryView> {
  const repos = getRepositories()
  await ownerName(ownerKind, ownerId)
  const history = await repos.histories.findByOwner(ownerKind, ownerId)
  const settings = await readOr(HistorySettingsSchema.parse({}), getHistorySettings, 'the card shows the default word cap')
  if (!history) {
    return {
      history: null,
      storeName: null,
      storeMountPointId: null,
      storeRefusal: null,
      sweepInFlight: false,
      filings: [],
      standingWords: 0,
      standingText: '',
      standingCapWords: settings.standingFactsCapWords,
    }
  }
  const store = await resolveHistoryOwnerStore(ownerKind, ownerId)
  const [refusal, filings, inFlight, standing] = await Promise.all([
    store ? historyStoreRefusal(store.mountPointId) : Promise.resolve('The history has no store.'),
    repos.historyFilings.findWantingAttention(history.id),
    readOr(false, () => isHistorySweepInFlight(history.id), 'the card does not say that a sweep is queued'),
    store
      ? readOr({ content: '', mtime: null }, () => readStandingFacts(store.mountPointId), 'the card shows no standing facts')
      : Promise.resolve({ content: '', mtime: null }),
  ])
  const views: HistoryFilingView[] = []
  for (const filing of filings) {
    let documentPresent = true
    if (filing.kind === 'entry' && filing.mountPointId && filing.path) {
      documentPresent = await entryStands(filing.mountPointId, filing.path)
    }
    views.push({ ...filing, documentPresent })
  }
  return {
    history,
    storeName: store?.ownerName ?? null,
    storeMountPointId: store?.mountPointId ?? null,
    storeRefusal: refusal,
    sweepInFlight: inFlight,
    filings: views,
    standingWords: standing.content ? countWords(standing.content) : 0,
    standingText: standing.content,
    standingCapWords: settings.standingFactsCapWords,
  }
}

/**
 * Start the owner's history (or return the one it keeps): the row, the
 * folder, a default rubric and an empty standing-facts file. `sweepFrom` is
 * now, so an old instance is not summarized wholesale on the first night.
 */
export async function startHistory(
  ownerKind: HistoryOwnerKind,
  ownerId: string | null,
  opts: { sweepEnabled: boolean },
): Promise<History> {
  const repos = getRepositories()
  const name = await ownerName(ownerKind, ownerId)
  const store = await resolveHistoryOwnerStore(ownerKind, ownerId, { ensure: true })
  if (!store) throw new HistoryActionError(`The ${ownerKind === 'general' ? 'Quilltap General store' : `${ownerKind}'s store`} could not be found or made.`, 409)
  // The guard's own refusal, which a route answers with its `storeShut`.
  await guardStoreWriteById(store.mountPointId, 'write', { door: 'start a history' })

  const now = new Date().toISOString()
  const { row, created } = await repos.histories.upsertForOwner(ownerKind, ownerKind === 'general' ? null : ownerId, () => ({
    ownerKind,
    ownerId: ownerKind === 'general' ? null : ownerId,
    sweepEnabled: ownerKind === 'general' ? false : opts.sweepEnabled,
    sourceProjectIds: [],
    sweepFrom: now,
    lastSweptAt: null,
  }))

  // The rubric and standing facts, created only where nothing is.
  try {
    await createHistoryDocument(store.mountPointId, HISTORY_RUBRIC_PATH, defaultRubricDocument(name))
    await createHistoryDocument(store.mountPointId, HISTORY_STANDING_PATH, blankStandingDocument(name))
  } catch (error) {
    moduleLogger.warn('Could not write the history\'s starting documents', {
      historyId: row.id,
      error: getErrorMessage(error),
    })
  }
  moduleLogger.info(created ? 'History started' : 'History already kept', { historyId: row.id, ownerKind, ownerId })
  publishRealtime('histories')
  return row
}

/** Change a history's sweep: on or off, the group's project narrowing, and how far back it reads. */
export async function updateHistorySweep(
  ownerKind: 'project' | 'group',
  ownerId: string,
  patch: { sweepEnabled?: boolean; sourceProjectIds?: string[]; sweepFrom?: string },
): Promise<History> {
  const repos = getRepositories()
  const history = await repos.histories.findByOwner(ownerKind, ownerId)
  if (!history) throw new HistoryActionError('This keeps no history yet.', 404)
  const next: Partial<History> = {}
  if (patch.sweepEnabled !== undefined) next.sweepEnabled = patch.sweepEnabled
  if (patch.sourceProjectIds !== undefined) {
    if (ownerKind !== 'group') throw new HistoryActionError('Only a group\'s history reads from chosen projects.')
    next.sourceProjectIds = [...new Set(patch.sourceProjectIds)]
  }
  if (patch.sweepFrom !== undefined) {
    const ms = Date.parse(patch.sweepFrom)
    if (!Number.isFinite(ms)) throw new HistoryActionError('That is not a date the sweep can read from.')
    next.sweepFrom = new Date(ms).toISOString()
  }
  const updated = await repos.histories.update(history.id, next)
  if (!updated) throw new HistoryActionError('This keeps no history any more.', 404)
  moduleLogger.info('History sweep settings changed', { historyId: history.id, ...patch })
  publishRealtime('histories')
  return updated
}

/** **Sweep now**: queue a sweep that ignores the two-hour wait. */
export async function sweepHistoryNow(ownerKind: 'project' | 'group', ownerId: string): Promise<{ queued: boolean; reason?: string }> {
  const repos = getRepositories()
  const history = await repos.histories.findByOwner(ownerKind, ownerId)
  if (!history) throw new HistoryActionError('This keeps no history yet.', 404)
  if (await isHistorySweepInFlight(history.id)) {
    return { queued: false, reason: 'A sweep is already queued or running.' }
  }
  // The sweep's first question; a job queued without an answer only fails.
  await readDraftingSettings()
  await enqueueHistorySweep({ historyId: history.id, ignoreWait: true })
  moduleLogger.info('Sweep now queued', { historyId: history.id })
  publishRealtime('histories')
  return { queued: true }
}

/** Load a filing that belongs to the owner's history, or refuse. */
export async function filingOfOwner(ownerKind: 'project' | 'group', ownerId: string, filingId: string): Promise<HistoryFiling> {
  const repos = getRepositories()
  const history = await repos.histories.findByOwner(ownerKind, ownerId)
  if (!history) throw new HistoryActionError('This keeps no history yet.', 404)
  const filing = await repos.historyFilings.findById(filingId)
  if (!filing || filing.historyId !== history.id) throw new HistoryActionError('No such filing in this history.', 404)
  return filing
}

/** Mark an entry reviewed. */
export async function markEntryReviewed(ownerKind: 'project' | 'group', ownerId: string, filingId: string): Promise<void> {
  const filing = await filingOfOwner(ownerKind, ownerId, filingId)
  if (filing.kind !== 'entry') throw new HistoryActionError('Only an entry is reviewed.')
  await getRepositories().historyFilings.markSettled(filing.id, 'reviewed', new Date().toISOString())
  publishRealtime('histories')
}

/**
 * Delete an entry's document (through the documents core) and settle its row
 * as `discarded`, so Recent History stops offering its leads. An entry
 * already gone from the store is only cleared.
 */
export async function deleteEntry(ownerKind: 'project' | 'group', ownerId: string, filingId: string): Promise<'deleted' | 'cleared'> {
  const filing = await filingOfOwner(ownerKind, ownerId, filingId)
  if (filing.kind !== 'entry') throw new HistoryActionError('Only an entry is deleted.')
  let outcome: 'deleted' | 'cleared' = 'cleared'
  if (filing.mountPointId && filing.path) {
    const result = await deleteHistoryDocument(filing.mountPointId, filing.path)
    if (result === 'deleted') outcome = 'deleted'
  }
  await getRepositories().historyFilings.markSettled(filing.id, 'discarded', new Date().toISOString())
  moduleLogger.info('History entry deleted', { filingId, outcome })
  publishRealtime('histories')
  return outcome
}

/** Clear an entry whose document is gone: settled as `discarded`, out of Recent History. */
export async function clearGoneEntry(ownerKind: 'project' | 'group', ownerId: string, filingId: string): Promise<void> {
  const filing = await filingOfOwner(ownerKind, ownerId, filingId)
  const status = filing.kind === 'entry' ? 'discarded' : 'reviewed'
  await getRepositories().historyFilings.markSettled(filing.id, status, new Date().toISOString())
  moduleLogger.debug('History filing cleared', { filingId, kind: filing.kind, status })
  publishRealtime('histories')
}

/**
 * Throws when the owner's history cannot be read. The delete of an owner asks
 * this before it changes anything, and calls `deleteHistoryOfOwner` last: a
 * step that fails between the two leaves the history whole.
 */
export async function assertHistoryReadable(ownerKind: 'project' | 'group', ownerId: string): Promise<void> {
  const history = await getRepositories().histories.findByOwner(ownerKind, ownerId)
  moduleLogger.debug('The history of an owner about to be deleted can be read', { ownerKind, ownerId, historyId: history?.id ?? null })
}

/**
 * Delete an owner's history row, cursors and filings (the owner is being
 * deleted). Filed documents stay or go with their store. The history is read
 * again here, so one started while the delete ran goes too.
 */
export async function deleteHistoryOfOwner(ownerKind: 'project' | 'group', ownerId: string): Promise<void> {
  const repos = getRepositories()
  // A failed read stops the owner's delete: the rows would be left behind, and nothing would remove them later.
  const history = await repos.histories.findByOwner(ownerKind, ownerId)
  if (!history) {
    moduleLogger.debug('No history to delete with its owner', { ownerKind, ownerId })
    return
  }
  await repos.historySweepCursors.deleteByHistoryId(history.id)
  await repos.historyFilings.deleteByHistoryId(history.id)
  await repos.histories.delete(history.id)
  moduleLogger.info('History deleted with its owner', { historyId: history.id, ownerKind, ownerId })
}
