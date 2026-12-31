/**
 * Standing facts: what is true now in a history's scope.
 *
 * `Knowledge/History/standing.md` (`embed: false`: it is delivered by its own
 * prompt section and must not also arrive through recall). A world change's
 * bare fact never goes into it directly: one model call takes the current
 * file and the new facts and returns the whole file with only what the facts
 * add or contradict changed, headings and order kept, what is no longer true
 * replaced rather than left beside its contradiction. That proposal waits for
 * the operator, because the text goes into every prompt in scope.
 *
 * - A sweep's proposal is stored as a `pending` filing. A later run that
 *   finds one still pending replaces it with a proposal built from the
 *   current file and every fact not yet accepted.
 * - Accepting writes the file under the mtime it was proposed against. A
 *   conflict means the file was edited meanwhile: propose again from the new
 *   text.
 * - A close shows its proposal in the dialog; confirming the close accepts it.
 *
 * @module history/standing
 */

import { randomUUID } from 'node:crypto'
import { getRepositories } from '@/lib/repositories/factory'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { parseFrontmatter, serializeFrontmatter } from '@/lib/doc-edit/markdown-parser'
import { DocumentConflictError } from '@/lib/documents/core'
import type { LLMMessage } from '@/lib/llm/base'
import type { ChatMetadata } from '@/lib/schemas/types'
import type { History, HistoryFiling, HistoryFilingOrigin } from '@/lib/schemas/history.types'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { isStoreShut } from '@/lib/mount-index/file-op-error'
import { HISTORY_STANDING_PATH, blankStandingDocument } from './entry'
import { readHistoryDocument, replaceHistoryDocument, resolveHistoryStore } from './store'
import { readDraftingSettings, resolveHistoryRoute } from './route'

const moduleLogger = logger.child({ module: 'history.standing' })

/** A file's frontmatter data and its body. */
export function splitFrontmatter(text: string): { data: Record<string, unknown> | null; body: string } {
  const parsed = parseFrontmatter(text)
  return { data: parsed.data, body: text.slice(parsed.bodyStartOffset) }
}

/** Count words the way the cap counts them: the body only. */
export function countWords(text: string): number {
  return splitFrontmatter(text).body.split(/\s+/).filter(Boolean).length
}

/** The standing-facts file of a history's store: its text and mtime (null when it does not exist). A failed read throws. */
export async function readStandingFacts(
  mountPointId: string,
): Promise<{ content: string; mtime: number | null }> {
  const doc = await readHistoryDocument(mountPointId, HISTORY_STANDING_PATH)
  return doc ? { content: doc.content, mtime: doc.mtime } : { content: '', mtime: null }
}

const STANDING_SYSTEM = `You maintain a short file of STANDING FACTS for a body of ongoing stories: what is true now, stated plainly in the present tense. Every character in scope carries this file for the whole of every conversation, so it must stay brief, current and free of contradiction.

You are given the CURRENT FILE and some NEW FACTS. Return the whole file again with only what the new facts add or contradict changed:
- Keep the existing headings and their order. Add a heading only when a fact fits under none.
- Where a new fact contradicts a line, replace that line. Never leave the old statement beside its contradiction.
- State facts, not accounts: no "because", no who-did-what, no dates unless the date is the fact.
- Leave every other line exactly as it is.
- Stay under {{CAP}} words.

Return the file's Markdown body only: no frontmatter, no code fences, no commentary.`

/** The proposal call's messages. */
export function buildStandingProposalMessages(input: {
  currentBody: string
  facts: readonly string[]
  capWords: number
  ownerName: string
}): LLMMessage[] {
  const current = input.currentBody.trim() || `# Standing facts: ${input.ownerName}\n`
  return [
    { role: 'system', content: STANDING_SYSTEM.replace('{{CAP}}', String(input.capWords)) },
    {
      role: 'user',
      content: `CURRENT FILE:\n\n${current}\n\nNEW FACTS:\n${input.facts.map(f => `- ${f}`).join('\n')}`,
    },
  ]
}

/** Strip fences a model may have wrapped round the file anyway. */
export function cleanProposedBody(raw: string): string {
  let text = raw.trim()
  const fence = text.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/)
  if (fence) text = fence[1].trim()
  // A model that echoed frontmatter: keep only the body.
  return `${splitFrontmatter(text).body.trim()}\n`
}

/** The proposed file: the current frontmatter (or the default) over the proposed body. */
export function composeStandingFile(currentContent: string, proposedBody: string, ownerName: string): string {
  const existing = currentContent.trim() ? splitFrontmatter(currentContent).data : null
  const frontmatter = existing && Object.keys(existing).length > 0
    ? { ...existing, embed: false }
    : splitFrontmatter(blankStandingDocument(ownerName)).data
  return `${serializeFrontmatter(frontmatter ?? { kind: 'history-standing', embed: false })}\n${proposedBody.trim()}\n`
}

/**
 * Ask the model for the standing-facts file with `facts` folded into
 * `current`, as `readStandingFacts` answered it (which throws for a file that
 * cannot be read, so nothing is drafted from one). Returns the proposed file
 * (frontmatter included) and the mtime it was built against, or null when no
 * model could be reached.
 */
export async function draftStandingProposal(input: {
  history: Pick<History, 'id'> | null
  /** The file as it stands; empty when the owner has no store yet. */
  current: { content: string; mtime: number | null }
  ownerName: string
  facts: readonly string[]
  chat: ChatMetadata | null
}): Promise<{ proposedText: string; baseMtime: number | null } | null> {
  if (input.facts.length === 0) return null
  const { content, mtime } = input.current
  const [settings, route] = await Promise.all([
    readDraftingSettings(),
    resolveHistoryRoute(input.chat),
  ])
  if (!route) {
    moduleLogger.warn('No profile to propose standing facts with', { historyId: input.history?.id ?? null })
    return null
  }
  const currentBody = content.trim() ? splitFrontmatter(content).body : ''
  const messages = buildStandingProposalMessages({
    currentBody,
    facts: input.facts,
    capWords: settings.standingFactsCapWords,
    ownerName: input.ownerName,
  })
  const result = await executeCheapLLMTask(
    route.selection,
    messages,
    SINGLE_USER_ID,
    raw => cleanProposedBody(raw),
    'history-standing-proposal',
    input.chat?.id,
    undefined,
    route.uncensoredFallback ?? undefined,
    route.maxTokens,
  )
  if (!result.success || !result.result) {
    moduleLogger.warn('Standing-facts proposal failed', { historyId: input.history?.id ?? null, error: result.error })
    return null
  }
  const proposedText = composeStandingFile(content, result.result, input.ownerName)
  moduleLogger.debug('Standing-facts proposal drafted', {
    historyId: input.history?.id ?? null,
    facts: input.facts.length,
    words: countWords(proposedText),
  })
  return { proposedText, baseMtime: mtime }
}

/**
 * The filing row a sweep writes for new world changes: a fresh pending
 * proposal, or the pending one updated in place to carry every fact not yet
 * accepted. Computed, not written: the caller writes it with its other rows.
 */
export async function planStandingProposal(input: {
  history: History
  mountPointId: string
  ownerName: string
  newFacts: readonly string[]
  chat: ChatMetadata | null
  origin: HistoryFilingOrigin
  sceneCloseId?: string | null
  filedAt: string
}): Promise<{ kind: 'create'; row: Omit<HistoryFiling, 'id' | 'createdAt' | 'updatedAt'> } | { kind: 'update'; id: string; patch: Partial<HistoryFiling> } | null> {
  if (input.newFacts.length === 0) return null
  const pending = await getRepositories().historyFilings.findPendingProposal(input.history.id)
  const facts = [...(pending?.facts ?? []), ...input.newFacts].filter((f, i, all) => all.indexOf(f) === i)
  const drafted = await draftStandingProposal({
    history: input.history,
    current: await readStandingFacts(input.mountPointId),
    ownerName: input.ownerName,
    facts,
    chat: input.chat,
  })
  if (!drafted) return null
  if (pending) {
    return {
      kind: 'update',
      id: pending.id,
      patch: { facts, proposedText: drafted.proposedText, baseMtime: drafted.baseMtime, filedAt: input.filedAt },
    }
  }
  return {
    kind: 'create',
    row: {
      historyId: input.history.id,
      kind: 'standing-proposal',
      origin: input.origin,
      sceneCloseId: input.sceneCloseId ?? null,
      mountPointId: input.mountPointId,
      path: HISTORY_STANDING_PATH,
      runId: randomUUID(),
      leads: [],
      sources: [],
      itemCount: 0,
      facts,
      proposedText: drafted.proposedText,
      baseMtime: drafted.baseMtime,
      status: 'pending',
      filedAt: input.filedAt,
      settledAt: null,
    },
  }
}

/** What accepting a proposal did. */
export type AcceptStandingOutcome =
  | { status: 'accepted' }
  | { status: 'reproposed'; filing: HistoryFiling }
  | { status: 'failed'; reason: string }

/**
 * Accept a pending proposal (the parent only), with the operator's edits when
 * given. The file is written under the mtime the proposal was built against;
 * if the file changed meanwhile, the proposal is built again from the new
 * text and left pending.
 */
export async function acceptStandingProposal(filingId: string, editedText?: string | null): Promise<AcceptStandingOutcome> {
  const repos = getRepositories()
  const filing = await repos.historyFilings.findById(filingId)
  if (!filing || filing.kind !== 'standing-proposal' || filing.status !== 'pending') {
    return { status: 'failed', reason: 'There is no pending proposal to accept.' }
  }
  const history = await repos.histories.findById(filing.historyId)
  if (!history) return { status: 'failed', reason: 'The history is gone.' }
  const store = await resolveHistoryStore(history, { ensure: true })
  if (!store) return { status: 'failed', reason: 'The history has no store to write to.' }

  const text = (editedText ?? filing.proposedText ?? '').trim()
  if (!text) return { status: 'failed', reason: 'The proposal is empty.' }
  const content = text.startsWith('---') ? `${text}\n` : composeStandingFile(
    (await readStandingFacts(store.mountPointId)).content,
    text,
    store.ownerName,
  )

  try {
    await replaceHistoryDocument(store.mountPointId, HISTORY_STANDING_PATH, content, filing.baseMtime ?? null)
  } catch (error) {
    // The guard's own refusal, which the route answers with its `storeShut`.
    if (isStoreShut(error)) throw error
    const isConflict = error instanceof DocumentConflictError
    if (!isConflict) {
      moduleLogger.warn('Accepting standing facts failed', { filingId, error: getErrorMessage(error) })
      return { status: 'failed', reason: getErrorMessage(error) }
    }
    moduleLogger.info('Standing facts changed since the proposal; proposing again', { filingId })
    const redrafted = await draftStandingProposal({
      history,
      current: await readStandingFacts(store.mountPointId),
      ownerName: store.ownerName,
      facts: filing.facts,
      chat: null,
    })
    if (!redrafted) return { status: 'failed', reason: 'The file changed meanwhile, and a new proposal could not be drafted.' }
    const updated = await repos.historyFilings.update(filing.id, {
      proposedText: redrafted.proposedText,
      baseMtime: redrafted.baseMtime,
    })
    if (!updated) return { status: 'failed', reason: 'The proposal is gone.' }
    return { status: 'reproposed', filing: updated }
  }

  await repos.historyFilings.markSettled(filing.id, 'accepted', new Date().toISOString())
  moduleLogger.info('Standing facts accepted', { filingId, historyId: history.id, words: countWords(content) })
  return { status: 'accepted' }
}

/** Discard a pending proposal. */
export async function discardStandingProposal(filingId: string): Promise<boolean> {
  const repos = getRepositories()
  const filing = await repos.historyFilings.findById(filingId)
  if (!filing || filing.kind !== 'standing-proposal' || filing.status !== 'pending') return false
  await repos.historyFilings.markSettled(filing.id, 'discarded', new Date().toISOString())
  moduleLogger.info('Standing-facts proposal discarded', { filingId })
  return true
}
