/**
 * Document references — what a turn does with the documents the operator
 * pointed at.
 *
 * The operator types `#` in the composer and a chip lands in the message as
 * `#[path](qtap://Store/path)` (`lib/chat/parse-doc-references.ts`). When a
 * character answers, the reference is delivered one of two ways:
 *
 * - **The seat holds `doc_read_file`:** a trailing section names each document
 *   by its address and says the tool will open it. Nothing is inlined; the
 *   model reads the file itself, under its own reach. If it may not read the
 *   document, the tool refuses and says so — a reference points, it does not
 *   grant.
 * - **The seat has no such tool:** the documents are handed back in
 *   `toAttach`, and the caller loads each through the file-attachment path
 *   (`lib/chat-files.ts`), as the Library File button's pick would arrive.
 *   Nothing goes in the trailing section. A document marked
 *   `character_read: false` is not handed over, also when it was closed on disk
 *   since the last scan (the doc tools' own gate is asked).
 *
 * **Which turns:** a seat is told once — on its first turn after the message
 * that carries the reference. {@link collectDocReferenceSources} walks back
 * from the newest line to the seat's own previous reply, the rule the
 * re-hydrated attachments use (bug 121), so every character answering the
 * message gets it and none gets it twice. The literal `#[path](address)` stays
 * in the message text, so history still shows what was pointed at.
 *
 * **Resolution** is by the address, through the path resolver, as the operator
 * (every store that may be read). A store that was renamed after the reference was made
 * still answers to the name in the address (`matchStoreRef`), so the reference
 * keeps resolving. One that no longer resolves — the file was deleted or
 * moved, or another store has since taken that name and holds no such file —
 * is logged at `warn` and skipped.
 *
 * Reads only, never throws, and empty-is-absent: a turn with no references is
 * byte-identical to one built before this existed.
 *
 * @module lib/chat/context/doc-references-section
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { parseDocReferences, type DocReference } from '@/lib/chat/parse-doc-references'
import { parseQtapUri } from '@/lib/doc-edit/qtap-uri'
import { resolveDocEditPath } from '@/lib/doc-edit/path-resolver'
import { isFileClosedToCharacter } from '@/lib/tools/handlers/doc-edit/shared'
import type { getRepositories } from '@/lib/repositories/factory'

/** The tool a seat must hold to follow a reference on its own. */
export const DOC_REFERENCE_READ_TOOL = 'doc_read_file'

/**
 * How far back the walk looks for a referencing message. The real bound is the
 * seat's own previous reply; this caps a seat that has never spoken.
 */
export const DOC_REFERENCE_LOOKBACK = 20

/** A history row, as the walk reads it — before Staff whispers are re-roled. */
export interface DocReferenceRow {
  type: string
  role?: string
  id?: string
  content?: string | null
  participantId?: string | null
  createdAt?: string
  systemSender?: string | null
}

/** The references one message carries. */
export interface DocReferenceSource {
  /** The carrying row's id, or null for the message being sent now. */
  messageId: string | null
  references: DocReference[]
}

/** A reference whose document was found. */
export interface ResolvedDocReference extends DocReference {
  mountPointId: string
  mountPointName: string
  relativePath: string
  fileName: string
  /** The `doc_mount_file_links` row id — what the file-attachment path loads. */
  linkId: string
  /** False when the document's frontmatter says `character_read: false`, in its index entry or in the file on disk now. */
  characterReadable: boolean
}

export interface TurnDocReferences {
  /** The trailing section for a seat that holds the read tool; '' otherwise. */
  section: string
  /** Documents to hand over whole, each beside the message that pointed at it. */
  toAttach: Array<{ messageId: string | null; reference: ResolvedDocReference }>
}

const EMPTY: TurnDocReferences = { section: '', toAttach: [] }

/**
 * The messages whose references this seat has not yet been told about: the
 * human's own lines since the seat last spoke, oldest first, then the message
 * being sent now. One entry per address across all of them — the first message
 * to point at a document keeps it.
 *
 * `messages` must still carry `systemSender` (the rows before whisper-role
 * normalization), so a Staff line is never mistaken for the operator's or for
 * the character's own reply.
 */
export function collectDocReferenceSources(input: {
  messages: ReadonlyArray<DocReferenceRow>
  /** The responding seat (a chat participant id). */
  respondingParticipantId?: string
  isMultiCharacter: boolean
  /** ISO time before which a joining seat without history access sees nothing. */
  historyCutoff?: string | null
  /** The operator's words on this send, as typed — absent on a turn with no new message. */
  newUserContent?: string
  lookback?: number
}): DocReferenceSource[] {
  const lookback = input.lookback ?? DOC_REFERENCE_LOOKBACK
  const fromHistory: DocReferenceSource[] = []
  let scanned = 0

  for (let i = input.messages.length - 1; i >= 0 && scanned < lookback; i--) {
    const row = input.messages[i]
    if (row.type !== 'message' || row.systemSender) continue

    if (row.role === 'ASSISTANT') {
      // The seat's own previous reply: everything older was already delivered.
      if (!input.isMultiCharacter || row.participantId === input.respondingParticipantId) break
      scanned++
      continue
    }
    if (row.role !== 'USER') continue
    scanned++

    if (!row.id || !row.content) continue
    if (input.historyCutoff && row.createdAt && row.createdAt < input.historyCutoff) continue

    const references = parseDocReferences(row.content)
    if (references.length > 0) fromHistory.push({ messageId: row.id, references })
  }

  const ordered: DocReferenceSource[] = fromHistory.reverse()
  const fresh = parseDocReferences(input.newUserContent)
  if (fresh.length > 0) ordered.push({ messageId: null, references: fresh })

  const seen = new Set<string>()
  const sources: DocReferenceSource[] = []
  for (const source of ordered) {
    const references = source.references.filter((reference) => {
      if (seen.has(reference.uri)) return false
      seen.add(reference.uri)
      return true
    })
    if (references.length > 0) sources.push({ messageId: source.messageId, references })
  }
  return sources
}

/**
 * Find the document a reference names, as the operator would: any enabled
 * store, by the store's name or UUID. Null when the address is malformed, is
 * not a store address, or names nothing that is there now.
 */
export async function resolveDocReference(
  reference: DocReference,
  context: { repos: ReturnType<typeof getRepositories>; projectId?: string | null }
): Promise<ResolvedDocReference | null> {
  const parts = parseQtapUri(reference.uri)
  // A chip only ever carries a store's published address. `self` names the
  // reader's own vault, which is not something the operator can point at, and
  // the scoped authorities are not documents in a store.
  if (parts.scope !== 'document_store' || !parts.mountPoint || parts.mountPoint.toLowerCase() === 'self') {
    return null
  }
  if (!parts.path) return null

  const resolved = await resolveDocEditPath('document_store', parts.path, {
    mountPoint: parts.mountPoint,
    projectId: context.projectId ?? undefined,
    operatorOverride: true,
  })
  if (!resolved.mountPointId) return null

  // Through a symbolic link, or in other letters than the disk's, the file has
  // its entry under the path as the disk has it (#1135).
  const { docMountFileLinks } = context.repos
  const link =
    (await docMountFileLinks.findByMountPointAndPath(resolved.mountPointId, resolved.relativePath)) ??
    (resolved.diskRelativePath
      ? await docMountFileLinks.findByMountPointAndPath(resolved.mountPointId, resolved.diskRelativePath)
      : null)
  if (!link) return null

  return {
    uri: reference.uri,
    displayName: reference.displayName,
    mountPointId: resolved.mountPointId,
    mountPointName: resolved.mountPointName ?? '',
    relativePath: link.relativePath,
    fileName: link.originalFileName ?? link.fileName,
    linkId: link.id,
    characterReadable: link.allowCharacterRead !== false && !(await isFileClosedToCharacter(resolved)),
  }
}

/**
 * The trailing section for a seat that can read the documents itself. In the
 * register of the other Salon notes: model-facing, so plain, and it names no
 * member of the Staff.
 */
export function buildDocReferencesNote(references: ReadonlyArray<DocReference>, operatorName: string): string {
  if (references.length === 0) return ''
  const one = references.length === 1
  const lines = references.map((reference) => `- ${reference.displayName} — ${reference.uri}`)
  return [
    '[Note from the Salon — not spoken by any character]',
    `${operatorName} pointed you at ${one ? 'a document' : 'these documents'} in a recent message. ` +
      `${one ? 'Its contents are' : 'Their contents are'} not included here. ` +
      `Open ${one ? 'it' : 'each one'} with ${DOC_REFERENCE_READ_TOOL}, passing the address as \`uri\`, ` +
      `when you need what ${one ? 'it says' : 'they say'}:`,
    ...lines,
  ].join('\n')
}

/**
 * Resolve this turn's references and decide how each is delivered.
 *
 * With `docReadOffered` the result is the trailing section and nothing to
 * attach; without it, the documents to attach and no section. Either way a
 * reference that does not resolve is skipped with a `warn`.
 */
export async function buildTurnDocReferences(input: {
  sources: ReadonlyArray<DocReferenceSource>
  /** The responding seat holds {@link DOC_REFERENCE_READ_TOOL} this turn. */
  docReadOffered: boolean
  operatorName: string
  repos: ReturnType<typeof getRepositories>
  chatId: string
  projectId?: string | null
  participantId?: string
}): Promise<TurnDocReferences> {
  const { sources, chatId, participantId } = input
  const total = sources.reduce((count, source) => count + source.references.length, 0)
  if (total === 0) return EMPTY

  logger.debug('[DocRefs] Parsed document references for this turn', {
    chatId,
    participantId,
    references: total,
    messages: sources.length,
    onNewUserMessage: sources.some((source) => source.messageId === null),
    docReadOffered: input.docReadOffered,
  })

  const resolved: Array<{ messageId: string | null; reference: ResolvedDocReference }> = []
  for (const source of sources) {
    for (const reference of source.references) {
      try {
        const found = await resolveDocReference(reference, { repos: input.repos, projectId: input.projectId })
        if (!found) {
          logger.warn('[DocRefs] A referenced document no longer resolves; skipping it', {
            chatId,
            participantId,
            uri: reference.uri,
            displayName: reference.displayName,
          })
          continue
        }
        logger.debug('[DocRefs] Resolved a document reference', {
          chatId,
          uri: reference.uri,
          mountPointId: found.mountPointId,
          relativePath: found.relativePath,
          linkId: found.linkId,
        })
        resolved.push({ messageId: source.messageId, reference: found })
      } catch (error) {
        // The resolver throws for a store that is gone or out of sight, a
        // malformed address, a traversal attempt. All of them mean the same
        // thing here: there is nothing to point at.
        logger.warn('[DocRefs] A referenced document could not be resolved; skipping it', {
          chatId,
          participantId,
          uri: reference.uri,
          displayName: reference.displayName,
          error: getErrorMessage(error),
        })
      }
    }
  }
  if (resolved.length === 0) return EMPTY

  if (input.docReadOffered) {
    const section = buildDocReferencesNote(resolved.map((entry) => entry.reference), input.operatorName)
    logger.debug('[DocRefs] Delivering references as a trailing context section', {
      chatId,
      participantId,
      references: resolved.length,
      length: section.length,
    })
    return { section, toAttach: [] }
  }

  const toAttach = resolved.filter((entry) => {
    if (entry.reference.characterReadable) return true
    logger.warn('[DocRefs] A referenced document is marked character_read: false; not attaching it', {
      chatId,
      participantId,
      uri: entry.reference.uri,
      mountPointId: entry.reference.mountPointId,
      relativePath: entry.reference.relativePath,
    })
    return false
  })
  if (toAttach.length > 0) {
    logger.debug('[DocRefs] Delivering references as attached documents (the seat holds no read tool)', {
      chatId,
      participantId,
      documents: toAttach.length,
    })
  }
  return { section: '', toAttach }
}
