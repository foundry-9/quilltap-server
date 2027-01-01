/**
 * The research kit's `lookup_pictures` (#660): the operator's picture lookup,
 * by id, owner, place and date. Operator surface only
 * (`OPERATOR_SURFACE_ONLY_TOOLS`): it reads every character's album and
 * Avatar Rolls.
 *
 * `list_images` is a character's view of their own album and stays that; this
 * is the operator's view of every place a picture lives. It reads through the
 * doors the Library's picture views read, never beside them:
 *
 *  - a character's album: `listCharacterGallery` (album membership is
 *    `isCharacterAlbumRelativePath`, inside it);
 *  - a character's Avatar Rolls: `findRollsForCharacter` (a keyed, tagged link);
 *  - My Photos: `listUserGallery` (every `photos/` folder outside the vaults);
 *  - one chat's pictures: `listChatGallery`, the one enumerator of a chat's images.
 *
 * What a picture is (its meta, its subjects, every link to its bytes) comes
 * from `lib/files/stored-file-records.ts` and the link meta repository's
 * subject reader. One picture is found by `resolveStoredFile` with
 * `fromText: true`, since the id is one a model quotes.
 *
 * The chat a picture was made in is a subject of the link the generator
 * wrote (the image tool, the avatar job and the Lantern file the chat id
 * there). An album copy carries no subjects (`addLinkAt` copies none), so the
 * subjects are read from every link to the same bytes.
 *
 * A text `query` ranks album and My Photos pictures by meaning (the kept-image
 * Markdown is embedded, as `list_images` searches it) and every picture by its
 * words (caption, tags, generation prompt); a semantic hit ranks above a word
 * hit. When embeddings are unavailable, words alone rank.
 *
 * @module lib/research/pictures
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { idsOfThingsGone, withoutGone } from '@/lib/file-storage/removals-owed'
import { readEach } from '@/lib/database/repositories/read-each'
import { readOr } from '@/lib/database/repositories/read-or'
import { getRepositories } from '@/lib/repositories/factory'
import type { ChatMetadata } from '@/lib/schemas/types'
import type { DocMountFileLinkWithContent, DocMountLinkMeta } from '@/lib/schemas/mount-index.types'
import { resolveStoredFile } from '@/lib/files/stored-file-ref'
import { findStoredFilesByLinkIds, findStoredFilesBySha256, storedFileNameOf, type StoredFileRecord } from '@/lib/files/stored-file-records'
import { storedFileCaption } from '@/lib/files/stored-file-caption'
import { classifyMount } from '@/lib/mount-index/reach'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { listCharacterGallery } from '@/lib/photos/character-gallery-service'
import { findRollsForCharacter } from '@/lib/photos/avatar-rolls-service'
import { listUserGallery } from '@/lib/photos/user-gallery-service'
import { listChatGallery } from '@/lib/photos/chat-gallery'
import { parseKeptImageFrontmatter } from '@/lib/photos/keep-image-markdown'
import { unreadStoresNote } from '@/lib/mount-index/unread-stores'
import { noteFileText } from '@/lib/mount-index/closed-file-text'
import { isInAlbum, searchAlbums } from '@/lib/photos/album-places'
import { isCharacterAlbumRelativePath } from '@/lib/photos/photos-paths'
import { resolveCharacterRef } from './characters'
import type { PicturePlace } from './picture-places'
import { resolveConversationRef } from './conversations'
import type { ResearchOutcome } from './documents'
import { windowOf } from './records'
import { captionLine, clipLine, dateOf, foldName, joinUnderCeiling } from './text'
import { getErrorMessage } from '@/lib/error-utils'
import { toolFailureText } from '@/lib/tool-failure'

const logger = createServiceLogger('ResearchPictures')


/** Words that name the operator as an owner. */
const OPERATOR_WORDS: ReadonlySet<string> = new Set(['operator', 'the operator', 'me', 'mine', 'user', 'my photos', 'my-photos'])

/** Pages read from one album or from My Photos, at most (200 a page). */
const MAX_PAGES_PER_SOURCE = 5
const PAGE = 200
/** Below this a semantic hit is noise (as `list_images` filters it). */
const SEMANTIC_MIN_SCORE = 0.3
/** Word hits rank below every semantic hit. */
const WORD_SCORE_SCALE = 0.29
const PROMPT_EXCERPT_CHARS = 200
const CAPTION_CHARS = 160

export interface LookupPicturesQuery {
  picture?: string
  owner?: string
  place?: PicturePlace
  conversation?: string
  since?: string
  until?: string
  query?: string
  limit?: number
  offset?: number
}

/** One picture found by a listing, before the page is described. */
interface Candidate {
  linkId: string
  place: PicturePlace
  /** Whose: a character's name, "the operator", or the chat's word for it. */
  owner: string
  /** When it entered this place (ISO). */
  at: string
  caption: string | null
  tags: string[]
  /** Store and path, for matching a semantic hit back to it. */
  mountPointId?: string
  relativePath?: string
  /** For a chat's picture: how it came into the chat (`ChatGallerySource`). */
  source?: string
  /** Set when a query ranked it. */
  score?: number
}

type OwnerFilter =
  | { kind: 'any' }
  | { kind: 'operator' }
  | { kind: 'character'; id: string; name: string }

const PLACE_LABEL: Record<PicturePlace, string> = {
  'album': 'album',
  'avatar-rolls': 'Avatar Rolls',
  'my-photos': 'My Photos',
  'chat': "chat's pictures",
}

async function resolveOwner(ref: string | undefined): Promise<OwnerFilter | { error: string }> {
  const trimmed = ref?.trim() ?? ''
  if (!trimmed) return { kind: 'any' }
  if (OPERATOR_WORDS.has(trimmed.toLowerCase())) return { kind: 'operator' }
  const name = trimmed.replace(/^character:\s*/i, '')
  const match = await resolveCharacterRef(name)
  if (match.kind === 'found') return { kind: 'character', id: match.character.id, name: match.character.name }
  if (match.kind === 'ambiguous') {
    return { error: `"${name}" matches more than one character: ${match.candidates.map((c) => `${c.name} (${c.id})`).join(', ')}.` }
  }
  return { error: `No character matches "${name}". For the operator's own pictures pass owner "operator".` }
}

// ============================================================================
// Gathering
// ============================================================================

async function albumCandidates(character: { id: string; name: string }): Promise<Candidate[]> {
  const repos = getRepositories()
  const out: Candidate[] = []
  for (let page = 0; page < MAX_PAGES_PER_SOURCE; page++) {
    const listed = await listCharacterGallery({ characterId: character.id, limit: PAGE, offset: page * PAGE, repos })
    for (const entry of listed.entries) {
      out.push({
        linkId: entry.linkId,
        place: 'album',
        owner: character.name,
        at: entry.keptAt,
        caption: entry.caption,
        tags: entry.tags,
        mountPointId: entry.mountPointId,
        relativePath: entry.relativePath,
      })
    }
    if (!listed.hasMore) break
  }
  return out
}

async function rollCandidates(character: { id: string; name: string }): Promise<Candidate[]> {
  const rolls = await findRollsForCharacter(character.id, getRepositories())
  return rolls.map((roll) => ({
    linkId: roll.linkId,
    place: 'avatar-rolls' as const,
    owner: character.name,
    at: String(roll.meta.createdAt),
    caption: storedFileCaption(roll.link),
    tags: [],
  }))
}

async function myPhotosCandidates(userId: string): Promise<Candidate[]> {
  const repos = getRepositories()
  const out: Candidate[] = []
  for (let page = 0; page < MAX_PAGES_PER_SOURCE; page++) {
    const listed = await listUserGallery({ userId, repos, limit: PAGE, offset: page * PAGE })
    for (const entry of listed.entries) {
      out.push({
        linkId: entry.linkId,
        place: 'my-photos',
        owner: 'the operator',
        at: entry.keptAt,
        caption: entry.caption,
        tags: entry.tags,
        mountPointId: entry.mountPointId,
        relativePath: entry.relativePath,
      })
    }
    if (!listed.hasMore) break
  }
  return out
}

async function chatCandidates(chat: ChatMetadata, owner: OwnerFilter): Promise<Candidate[]> {
  const entries = await listChatGallery(chat.id, getRepositories(), { strict: true })
  return entries
    .filter((entry) =>
      owner.kind === 'any' ||
      (owner.kind === 'character' ? entry.characterId === owner.id : !entry.characterId),
    )
    .map((entry) => ({
      linkId: entry.id,
      place: 'chat' as const,
      owner: entry.characterName ?? 'the chat',
      at: entry.createdAt,
      caption: null,
      tags: [],
      source: entry.source,
    }))
}

/** Every character whose pictures a listing reads. */
async function charactersFor(owner: OwnerFilter): Promise<Array<{ id: string; name: string }>> {
  if (owner.kind === 'character') return [{ id: owner.id, name: owner.name }]
  if (owner.kind === 'operator') return []
  const raw = await getRepositories().characters.findAllRaw()
  return raw.map((c) => ({ id: c.id, name: c.name }))
}

// ============================================================================
// Ranking
// ============================================================================

/**
 * Semantic scores for album and My Photos candidates, keyed by link id: the
 * kept-image Markdown under `photos/` is what is embedded. Null when
 * embeddings cannot answer (then words alone rank).
 */
async function semanticScores(query: string, candidates: readonly Candidate[]): Promise<Map<string, number> | null> {
  const stored = candidates.filter((c) => c.mountPointId && c.relativePath)
  const mountPointIds = Array.from(new Set(stored.map((c) => c.mountPointId as string)))
  if (mountPointIds.length === 0) return new Map()
  try {
    const embedding = await generateEmbeddingForUser(query)
    const hits = await searchAlbums(embedding.embedding, {
      mountPointIds,
      query,
      applyLiteralPhraseBoost: true,
      minScore: SEMANTIC_MIN_SCORE,
      limit: Math.max(stored.length, 60),
    })
    const byPlace = new Map<string, number>()
    for (const hit of hits) {
      const key = `${hit.mountPointId}::${hit.relativePath.toLowerCase()}`
      byPlace.set(key, Math.max(byPlace.get(key) ?? 0, hit.score))
    }
    const out = new Map<string, number>()
    for (const c of stored) {
      const score = byPlace.get(`${c.mountPointId}::${(c.relativePath as string).toLowerCase()}`)
      if (score !== undefined) out.set(c.linkId, score)
    }
    return out
  } catch (error) {
    logger.warn('lookup_pictures: semantic ranking unavailable; ranking by words', { error: getErrorMessage(error) })
    return null
  }
}

/** The share of the query's words a picture's caption, tags and prompt hold. */
function wordScore(words: readonly string[], c: Candidate, meta: DocMountLinkMeta | undefined): number {
  if (words.length === 0) return 0
  const text = foldName([c.caption ?? '', c.tags.join(' '), meta?.generationPrompt ?? '', meta?.generationRevisedPrompt ?? ''].join(' '))
  const found = words.filter((w) => text.includes(w)).length
  return found / words.length
}

// ============================================================================
// Describing
// ============================================================================

/** What a picture's subjects say, with the chats it was made in. */
interface SubjectFacts {
  chats: ChatMetadata[]
  /** Every subject, named; one that could not be read is said so. */
  named: string[]
  /** The subjects that could not be read: any of them may be a chat. */
  unread: string[]
}

/**
 * Read a picture's subjects from every link to its bytes (an album copy has
 * none of its own), and name them: characters, chats, messages (by their
 * chat), and anything else by id.
 */
async function subjectFacts(
  link: DocMountFileLinkWithContent,
  sisters: ReadonlyArray<StoredFileRecord>,
  characterNames: Map<string, string>,
): Promise<SubjectFacts> {
  const repos = getRepositories()
  const linkIds = Array.from(new Set([link.id, ...sisters.map((s) => s.linkId)]))
  const bySubject = await repos.docMountLinkMeta.findSubjectsByLinkIds(linkIds)
  const subjectIds = withoutGone(Array.from(new Set(Array.from(bySubject.values()).flat())), await idsOfThingsGone())

  const chats = new Map<string, ChatMetadata>()
  const named: string[] = []
  const unread: string[] = []
  const chatOf = async (id: string) => {
    const read = await readEach([id], (one) => repos.chats.findById(one))
    if (read.unread.length > 0) unread.push(`${id} (could not be read)`)
    return read.rows.get(id)
  }
  for (const id of subjectIds) {
    const characterName = characterNames.get(id)
    if (characterName) {
      named.push(`${characterName} (character)`)
      continue
    }
    const failures = unread.length
    const chat = await chatOf(id)
    if (unread.length > failures) {
      named.push(unread[failures])
      continue
    }
    if (chat) {
      chats.set(chat.id, chat)
      named.push(`"${chat.title || 'Untitled'}" (conversation ${chat.id})`)
      continue
    }
    const chatId = await repos.chats.findChatIdForMessage(id)
    if (chatId) {
      const owning = chats.get(chatId) ?? (await chatOf(chatId))
      if (owning) chats.set(owning.id, owning)
      named.push(`a message (${id}) in ${owning ? `"${owning.title || 'Untitled'}"` : `conversation ${chatId}`}`)
      continue
    }
    named.push(`${id} (an item, outfit or record)`)
  }
  return { chats: Array.from(chats.values()), named, unread }
}

function chatLabel(chat: ChatMetadata): string {
  return `"${chat.title || 'Untitled'}" (${chat.id}, ${dateOf(chat.createdAt)})`
}

/** Tag names: a meta tag is a tag id (or a character id, which is a subject's business). */
async function tagNames(meta: DocMountLinkMeta | null, kept: readonly string[]): Promise<string[]> {
  const ids = meta?.tags ?? []
  const found = ids.length > 0 ? await getRepositories().tags.findByIds([...ids]) : []
  return Array.from(new Set([...kept, ...found.map((t) => t.name)]))
}

/** The earliest moment any link to these bytes was made: when the picture was made. */
function madeAt(link: DocMountFileLinkWithContent, sisters: ReadonlyArray<StoredFileRecord>): string {
  const times = [link.createdAt, ...sisters.flatMap((s) => [s.link.createdAt, s.meta ? String(s.meta.createdAt) : ''])].filter(Boolean)
  return times.sort()[0] ?? link.createdAt
}

/** Where one link lives, and whose it is. */
async function placeOfLink(
  link: DocMountFileLinkWithContent,
  meta: DocMountLinkMeta | null,
  characterNames: Map<string, string>,
): Promise<{ owner: string; place: string }> {
  const repos = getRepositories()
  const store = await readOr(null, () => repos.docMountPoints.findById(link.mountPointId), 'a picture is placed by the id of its store and not by its name')
  const storeName = store?.name ?? `store ${link.mountPointId}`
  let ownerUnread = false
  const owner = await classifyMount(link.mountPointId, repos).catch((error: unknown) => {
    ownerUnread = true
    logger.warn('Whose store a picture is in could not be read', { mountPointId: link.mountPointId, error: getErrorMessage(error) })
    return null
  })

  if (meta?.generationKey && meta.category === 'IMAGE') {
    const rollOf = meta.tags.map((t) => characterNames.get(t)).find(Boolean) ?? owner?.ownerName ?? 'a character'
    return { owner: rollOf, place: `${rollOf}'s Avatar Rolls ("${storeName}" ${link.relativePath})` }
  }
  if (ownerUnread) return { owner: '(could not be read)', place: `"${storeName}" ${link.relativePath}` }
  if (owner?.scope === 'character') {
    return isCharacterAlbumRelativePath(link.relativePath)
      ? { owner: owner.ownerName, place: `${owner.ownerName}'s album ("${storeName}" ${link.relativePath})` }
      : { owner: owner.ownerName, place: `${owner.ownerName}'s vault ("${storeName}" ${link.relativePath})` }
  }
  if (await readOr(false, () => isInAlbum(link), 'a picture is placed in its store and not named as kept in an album')) {
    return { owner: 'the operator', place: `My Photos (the album in "${storeName}", ${link.relativePath})` }
  }
  const whose = owner?.scope === 'project' ? `the project ${owner.ownerName}` : owner?.scope === 'group' ? `the group ${owner.ownerName}` : 'the operator'
  return { owner: whose, place: `"${storeName}" ${link.relativePath}` }
}

/** Every link to a picture's bytes, oldest first. */
async function sistersOf(link: DocMountFileLinkWithContent): Promise<StoredFileRecord[]> {
  return findStoredFilesBySha256(link.sha256, getRepositories())
}

async function characterNameMap(): Promise<Map<string, string>> {
  const raw = await getRepositories().characters.findAllRaw()
  return new Map(raw.map((c) => [c.id, c.name]))
}

/** One picture in full. */
async function pictureInFull(ref: string): Promise<ResearchOutcome<{ count: number }>> {
  const repos = getRepositories()
  const resolved = await resolveStoredFile(ref.trim(), repos, { fromText: true })
  if (!resolved) {
    return { ok: false, error: `No picture has the id "${ref}". List pictures with \`owner\`, \`place\` or \`query\` instead.` }
  }
  const { link } = resolved
  const [record] = await findStoredFilesByLinkIds([link.id], repos)
  const meta = record?.meta ?? null
  const characterNames = await characterNameMap()
  const sisters = await sistersOf(link)
  const kept = parseKeptImageFrontmatter(link.extractedText ?? null)
  const [where, subjects] = await Promise.all([
    placeOfLink(link, meta, characterNames),
    subjectFacts(link, sisters, characterNames),
  ])
  const tags = await tagNames(meta, kept.tags)
  const elsewhere: string[] = []
  for (const sister of sisters) {
    if (sister.linkId === link.id) continue
    elsewhere.push(`  - ${sister.linkId}: ${(await placeOfLink(sister.link, sister.meta, characterNames)).place}`)
  }
  const prompt = meta?.generationPrompt?.replace(/\s+/g, ' ').trim()
  const caption = kept.caption ?? storedFileCaption(link)

  const lines = [
    `Picture ${link.id} (${storedFileNameOf(link)})${resolved.via === 'alias' ? ` — "${ref}" is an older id for it; use ${link.id}` : ''}`,
    `Owner: ${where.owner}`,
    `Lives in: ${where.place}`,
    `Made: ${dateOf(madeAt(link, sisters))}${meta?.generationModel ? ` by ${meta.generationModel}` : ''}${meta?.source ? ` (${meta.source.toLowerCase()})` : ''}; kept here: ${dateOf(link.createdAt)}${kept.linkedBy ? ` by ${kept.linkedBy}` : ''}`,
    `Made in: ${subjects.chats.length + subjects.unread.length > 0 ? [...subjects.chats.map(chatLabel), ...subjects.unread].join('; ') : 'no conversation is recorded for it'}`,
    `Caption: ${caption ? captionLine(caption) : '(none)'}`,
    `Tags: ${tags.length > 0 ? tags.join(', ') : '(none)'}`,
    `Linked to: ${subjects.named.length > 0 ? subjects.named.join('; ') : '(nothing)'}`,
    `Prompt: ${prompt ? clipLine(prompt, PROMPT_EXCERPT_CHARS) : '(not recorded)'}`,
    ...(elsewhere.length > 0 ? ['The same picture also lives at:', ...elsewhere] : []),
    '',
    `What it shows: describe_image with uuid ${link.id}. To put it in front of someone: show_image with uuid ${link.id}.`,
  ]
  logger.debug('lookup_pictures: one picture', {
    linkId: link.id,
    via: resolved.via,
    subjects: subjects.named.length,
    chats: subjects.chats.length,
    otherLinks: elsewhere.length,
  })
  return { ok: true, text: lines.join('\n'), data: { count: 1 } }
}

// ============================================================================
// lookup_pictures
// ============================================================================

export async function lookupPictures(
  q: LookupPicturesQuery,
  ctx: { userId: string },
): Promise<ResearchOutcome<{ count: number }>> {
  if (q.picture?.trim()) return pictureInFull(q.picture)

  const owner = await resolveOwner(q.owner)
  if ('error' in owner) return { ok: false, error: owner.error }

  let chat: ChatMetadata | null = null
  if (q.conversation?.trim()) {
    if (q.place && q.place !== 'chat') {
      return { ok: false, error: '`conversation` lists that chat\'s pictures; leave `place` out (or set it to "chat").' }
    }
    const found = await resolveConversationRef(q.conversation)
    if (!found) return { ok: false, error: `No conversation matches "${q.conversation}". Find it with lookup_conversations.` }
    if ('ambiguous' in found) {
      return { ok: false, error: `"${q.conversation}" matches more than one conversation: ${found.ambiguous.slice(0, 8).map((c) => `"${c.title}" (${c.id})`).join(', ')}. Pass the id.` }
    }
    chat = found
  } else if (q.place === 'chat') {
    return { ok: false, error: 'place "chat" needs `conversation` (an id or exact title — lookup_conversations finds one).' }
  }

  // Gather, place by place; each source fails alone.
  const failures: string[] = []
  let unreadStores: string[] = []
  const candidates: Candidate[] = []
  const gather = async (label: string, body: () => Promise<Candidate[]>) => {
    try {
      candidates.push(...(await body()))
    } catch (error) {
      failures.push(`${label} could not be read (${toolFailureText(error, 'lookup_pictures')})`)
    }
  }
  if (chat) {
    const target = chat
    await gather(`"${target.title || 'Untitled'}"`, () => chatCandidates(target, owner))
  } else {
    const wants = (place: PicturePlace) => !q.place || q.place === place
    for (const character of await charactersFor(owner)) {
      if (wants('album')) await gather(`${character.name}'s album`, () => albumCandidates(character))
      if (wants('avatar-rolls')) await gather(`${character.name}'s Avatar Rolls`, () => rollCandidates(character))
    }
    if (owner.kind !== 'character' && wants('my-photos')) {
      await gather('My Photos', async () => {
        const found = await myPhotosCandidates(ctx.userId)
        // The gallery is drawn from a list of stores that leaves a damaged one out.
        unreadStores = (await getRepositories().docMountPoints.findReadableWithUnread()).unread
        return found
      })
    }
  }

  // Dedupe by link: one place per link.
  const unique = Array.from(new Map(candidates.map((c) => [c.linkId, c])).values())

  const window = await windowOf(q.since, q.until)
  let pool = window ? unique.filter((c) => c.at >= window.from && c.at <= window.to) : unique

  const stored = new Map(
    (await findStoredFilesByLinkIds(pool.map((c) => c.linkId), getRepositories())).map((r) => [r.linkId, r]),
  )

  const query = q.query?.trim() ?? ''
  let semantic: Map<string, number> | null = null
  if (query) {
    const words = query.split(/\s+/).map(foldName).filter((w) => w.length > 1)
    semantic = await semanticScores(query, pool)
    for (const c of pool) {
      const s = semantic?.get(c.linkId)
      const w = wordScore(words, c, stored.get(c.linkId)?.meta ?? undefined)
      c.score = s !== undefined ? Math.max(s, w * WORD_SCORE_SCALE) : w > 0 ? w * WORD_SCORE_SCALE : undefined
    }
    pool = pool.filter((c) => c.score !== undefined)
    pool.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.at.localeCompare(a.at))
  } else {
    pool.sort((a, b) => b.at.localeCompare(a.at))
  }

  const limit = Math.min(Math.max(q.limit ?? 20, 1), 50)
  const offset = Math.max(q.offset ?? 0, 0)
  const page = pool.slice(offset, offset + limit)

  logger.debug('lookup_pictures completed', {
    owner: owner.kind,
    place: q.place ?? (chat ? 'chat' : 'all'),
    candidates: unique.length,
    matched: pool.length,
    returned: page.length,
    windowed: !!window,
    semantic: semantic === null ? 'unavailable' : semantic.size,
    failures: failures.length,
    unreadStores: unreadStores.length,
  })

  const scope = [
    owner.kind === 'character' ? ` of ${owner.name}` : owner.kind === 'operator' ? ' of the operator' : '',
    chat ? ` in ${chatLabel(chat)}` : q.place ? ` in ${PLACE_LABEL[q.place]}` : '',
    query ? ` matching "${query}"` : '',
    window ? ' in that window' : '',
  ].join('')
  if (query && semantic === null) failures.push('the pictures could not be searched by meaning, only by their words')
  const storesNote = unreadStoresNote(unreadStores)
  const failed = `${failures.length > 0 ? `\n(${failures.join('; ')}.)` : ''}${storesNote ? `\n${storesNote}` : ''}`

  if (page.length === 0) {
    return {
      ok: true,
      text: `No pictures${scope}${offset > 0 ? ` past ${offset}` : ''}.${failed}`,
      data: { count: 0 },
    }
  }

  await noteFileText(page.flatMap((c) => stored.get(c.linkId)?.link ?? []), 'lookup_pictures')
  const characterNames = await characterNameMap()
  const records: string[] = []
  for (const c of page) {
    const record = stored.get(c.linkId)
    const meta = record?.meta ?? null
    const sisters = record ? await sistersOf(record.link) : []
    const subjects: SubjectFacts = record ? await subjectFacts(record.link, sisters, characterNames) : { chats: [], named: [], unread: [] }
    const prompt = meta?.generationPrompt?.replace(/\s+/g, ' ').trim()
    const made = dateOf(record ? madeAt(record.link, sisters) : c.at)
    const tags = await tagNames(meta, c.tags)
    const parts = [
      `- ${c.linkId} — ${c.owner === 'the chat' ? '' : `${c.owner}'s `}${c.place === 'chat' ? `${c.source ?? 'picture'} in the chat` : PLACE_LABEL[c.place]}`,
      `made ${made}, kept ${dateOf(c.at)}`,
      ...(c.caption ? [`"${captionLine(c.caption, CAPTION_CHARS)}"`] : []),
      ...(tags.length > 0 ? [`tags: ${tags.join(', ')}`] : []),
      ...(subjects.chats.length + subjects.unread.length > 0 ? [`from ${[...subjects.chats.map(chatLabel), ...subjects.unread].join('; ')}`] : []),
    ]
    records.push(`${parts.join('; ')}${prompt ? `\n  prompt: ${clipLine(prompt, 140)}` : ''}`)
  }

  const head = `${page.length} of ${pool.length} picture${pool.length === 1 ? '' : 's'}${scope}${offset > 0 ? ` (from ${offset})` : ''}${pool.length > offset + page.length ? ` — more with offset ${offset + page.length}` : ''}:${failed}`
  return {
    ok: true,
    text: joinUnderCeiling(head, records, {
      separator: '\n',
      tail: 'One in full (owner, every place, subjects, the chat it was made in): lookup_pictures with `picture`. What it shows: describe_image with its id.',
      omittedHint: (n) => `[${n} more left out for length; narrow with \`owner\`, \`place\`, \`since\`/\`until\` or \`query\`, or page with \`offset\`.]`,
    }),
    data: { count: page.length },
  }
}
