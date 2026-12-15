/**
 * SillyTavern lorebooks — reading a World Info file or a character card's
 * embedded `character_book`, mapping its entries onto Atlas entries, and
 * writing an Atlas tier back out as a World Info file.
 *
 * Two shapes come in:
 *
 *   - **World Info** (SillyTavern's `worlds/*.json`): `{ entries: { "0": {
 *     uid, key[], keysecondary[], comment, content, constant, selective,
 *     order, position, disable, … } } }` (older files hold `entries` as an
 *     array).
 *   - **Character book** (the V2/V3 card spec's `data.character_book`):
 *     `{ name?, entries: [{ keys[], secondary_keys[], content, name?,
 *     comment?, enabled, constant, selective, insertion_order, position,
 *     use_regex, extensions }] }`. A whole card (`{ spec, data }` or bare
 *     `data`) is accepted and its book read.
 *
 * The Atlas is looked up by name, alias and semantic recall, so the mapping
 * keeps what it can and records the rest ({@link planLorebookImport}):
 *
 *   - name ← `comment` / `name`, else the first plain key; aliases ← the
 *     plain keys; knowledge ← `content`; `constant` ← the Atlas's own
 *     `alwaysOn`; a disabled entry is filed archived.
 *   - regex keys, secondary keys and their selective logic, insertion order,
 *     position, depth, probability, groups, recursion and timed effects have
 *     no Atlas meaning: they are dropped as behaviour and kept verbatim under
 *     `metadata.sillyTavern`, so
 *     {@link buildWorldInfoFromAtlas} can write them back.
 *
 * Pure and client-safe: the import dialog previews with the same code the
 * server imports with.
 *
 * @module lib/sillytavern/lorebook
 */

import { foldName } from '@/lib/utils/fold-name'

/** The most aliases an Atlas entry may carry (mirrors `ATLAS_MAX_ALIASES`). */
const MAX_ALIASES = 50

/** The longest Atlas name or alias. */
const MAX_TERM_LENGTH = 200

/** The longest folder name an import proposes. */
const MAX_FOLDER_NAME = 100

/** The key under `metadata` an imported entry's SillyTavern fields ride in. */
export const SILLYTAVERN_METADATA_KEY = 'sillyTavern'

/** Which shape a lorebook was read from. */
export type LorebookFormat = 'world-info' | 'character-book'

/** One lorebook entry, read and normalised. */
export interface LorebookEntry {
  /** The entry's own id (`uid`, `id`) or its index, as a string. */
  sourceId: string
  /** `comment` (World Info) or `name` / `comment` (character book), first line, trimmed; null when empty. */
  title: string | null
  /** Primary keys that are plain words. */
  keys: string[]
  /** Primary keys written as regular expressions (`/…/flags`). */
  regexKeys: string[]
  /** Secondary keys (any form). */
  secondaryKeys: string[]
  content: string
  enabled: boolean
  constant: boolean
  /** The original entry, every field as it came, for `metadata.sillyTavern`. */
  original: Record<string, unknown>
}

/** A lorebook, read and normalised. */
export interface ParsedLorebook {
  format: LorebookFormat
  /** The book's own name, when it carries one (a World Info file does not: its file name is its name). */
  name: string | null
  entries: LorebookEntry[]
}

/** The file is not a lorebook this reader knows. */
export class LorebookFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LorebookFormatError'
  }
}

// ============================================================================
// Reading
// ============================================================================

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** SillyTavern treats a key as a regular expression when it is written `/pattern/flags`. */
const REGEX_KEY = /^\/([\s\S]+)\/([a-z]*)$/

/** True when SillyTavern would read `key` as a regular expression. */
export function isRegexLorebookKey(key: string): boolean {
  return REGEX_KEY.test(key.trim())
}

/** A key list: an array of strings, or (older files) one comma-separated string. */
function readKeys(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string' && typeof item !== 'number') continue
    const key = String(item).trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(key)
  }
  return out
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

/** A title: the first non-empty line, trimmed. */
function readTitle(...values: unknown[]): string | null {
  for (const value of values) {
    const line = readText(value)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0)
    if (line) return line
  }
  return null
}

function readEntry(raw: Json, index: number, format: LorebookFormat): LorebookEntry {
  const primary = readKeys(format === 'world-info' ? raw.key ?? raw.keys : raw.keys ?? raw.key)
  const secondary = readKeys(format === 'world-info' ? raw.keysecondary ?? raw.secondary_keys : raw.secondary_keys ?? raw.keysecondary)
  const idValue = raw.uid ?? raw.id
  const sourceId = typeof idValue === 'number' || (typeof idValue === 'string' && idValue.trim()) ? String(idValue) : String(index)
  const enabled = format === 'world-info'
    ? raw.disable !== true && raw.enabled !== false
    : raw.enabled !== false && raw.disable !== true
  return {
    sourceId,
    title: format === 'world-info' ? readTitle(raw.comment, raw.name) : readTitle(raw.name, raw.comment),
    keys: primary.filter((k) => !isRegexLorebookKey(k)),
    regexKeys: primary.filter((k) => isRegexLorebookKey(k)),
    secondaryKeys: secondary,
    content: readText(raw.content).trim(),
    enabled,
    constant: raw.constant === true,
    original: { ...raw },
  }
}

function entriesOf(value: unknown): Json[] {
  if (Array.isArray(value)) return value.filter(isObject)
  if (isObject(value)) {
    return Object.entries(value)
      .filter(([, entry]) => isObject(entry))
      .sort(([a], [b]) => {
        const na = Number(a)
        const nb = Number(b)
        return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a.localeCompare(b)
      })
      .map(([, entry]) => entry as Json)
  }
  return []
}

function readBook(book: Json, format: LorebookFormat, fallbackName: string | null): ParsedLorebook {
  const entries = entriesOf(book.entries).map((entry, index) => readEntry(entry, index, format))
  return { format, name: readTitle(book.name) ?? fallbackName, entries }
}

/** True when an entry list reads like a character book (`keys`) rather than World Info (`key`). */
function looksLikeCharacterBook(entries: Json[]): boolean {
  if (entries.length === 0) return false
  const withKeys = entries.filter((e) => 'keys' in e || 'insertion_order' in e || 'enabled' in e).length
  const withKey = entries.filter((e) => 'key' in e || 'uid' in e || 'disable' in e || 'keysecondary' in e).length
  return withKeys > withKey
}

/**
 * Read a lorebook from parsed JSON: a World Info file, a character book, or
 * a whole character card that carries one. Throws {@link LorebookFormatError}
 * for anything else.
 */
export function parseLorebook(raw: unknown): ParsedLorebook {
  if (!isObject(raw)) throw new LorebookFormatError('A lorebook is a JSON object')

  // A whole card: { spec, data: { character_book } } or a bare card data object.
  const cardData = isObject(raw.data) ? raw.data : raw
  if (isObject(cardData.character_book)) {
    const cardName = readTitle(cardData.name)
    return readBook(cardData.character_book, 'character-book', cardName)
  }
  if ('character_book' in cardData || typeof raw.spec === 'string') {
    throw new LorebookFormatError('This character card carries no lorebook')
  }

  if (!('entries' in raw)) throw new LorebookFormatError('This file has no lorebook entries')
  const entries = entriesOf(raw.entries)
  if (entries.length === 0 && !Array.isArray(raw.entries) && !isObject(raw.entries)) {
    throw new LorebookFormatError('This file has no lorebook entries')
  }
  const format: LorebookFormat = Array.isArray(raw.entries) && looksLikeCharacterBook(entries) ? 'character-book' : 'world-info'
  return readBook(raw, format, null)
}

// ============================================================================
// Mapping onto the Atlas
// ============================================================================

/** Why an entry was left out. */
export type LorebookSkipReason = 'no-name' | 'no-content' | 'name-taken'

/** One entry the import will create. */
export interface LorebookImportItem {
  sourceId: string
  name: string
  aliases: string[]
  knowledge: string
  /** Always on: the entry was `constant` in the book. */
  alwaysOn: boolean
  /** Filed archived: the entry was disabled in the book. */
  archived: boolean
  /** `{ sillyTavern: {...} }`: the original entry, less its content. */
  metadata: Record<string, unknown>
}

/** One entry left out, and why. */
export interface LorebookSkip {
  sourceId: string
  /** The best label the entry had (title, first key, or its id). */
  label: string
  reason: LorebookSkipReason
}

/** What the mapping dropped as behaviour, counted over the entries it keeps. */
export interface LorebookImportLosses {
  /** Entries with secondary keys, which no longer gate them. */
  secondaryKeys: number
  /** Regular-expression keys dropped. */
  regexKeys: number
  /** Plain keys past the alias cap or too long to be one. */
  droppedKeys: number
  /** Entries renamed with a ` (2)` because the book used the name twice. */
  renamed: number
}

export interface LorebookImportPlan {
  items: LorebookImportItem[]
  skipped: LorebookSkip[]
  losses: LorebookImportLosses
}

/** What an import filed, and what it left out (the import route's answer). */
export interface LorebookImportResult {
  /** The folder the entries were filed in (`''`: the top level). */
  folder: string
  /** How many entries were created, archived ones included. */
  created: number
  /** How many of those were filed archived (disabled in the book). */
  archived: number
  /** How many of those are always on (`constant` in the book). */
  alwaysOn: number
  /** The created entries' names, in book order. */
  names: string[]
  skipped: LorebookSkip[]
  losses: LorebookImportLosses
}

/** A character's imported card's lorebook, as `?action=card-lorebook` describes it. */
export interface CardLorebookSummary {
  name: string | null
  entryCount: number
  /** Entries whose names are not yet in the character's tier. */
  toFile: number
}

export interface PlanLorebookImportOptions {
  /** Names already in the tier (live or archived): an entry with one is skipped, so a second import adds nothing twice. */
  existingNames?: Iterable<string>
}

function clampTerm(term: string): string | null {
  const trimmed = term.trim()
  return trimmed && trimmed.length <= MAX_TERM_LENGTH ? trimmed : null
}

/** The name a book uses twice, made unique: `Name (2)`, `Name (3)`, … */
function uniqueName(name: string, taken: Set<string>): string {
  for (let n = 2; ; n++) {
    const base = name.length > MAX_TERM_LENGTH - 6 ? name.slice(0, MAX_TERM_LENGTH - 6).trimEnd() : name
    const candidate = `${base} (${n})`
    if (!taken.has(foldName(candidate))) return candidate
  }
}

function metadataFor(entry: LorebookEntry, format: LorebookFormat): Record<string, unknown> {
  const { content: _content, ...rest } = entry.original
  return { [SILLYTAVERN_METADATA_KEY]: { format, entry: rest } }
}

/** Map a parsed lorebook onto Atlas entries. Pure. */
export function planLorebookImport(book: ParsedLorebook, opts: PlanLorebookImportOptions = {}): LorebookImportPlan {
  const existing = new Set(Array.from(opts.existingNames ?? [], (name) => foldName(name)))
  const usedInBook = new Set<string>()
  const items: LorebookImportItem[] = []
  const skipped: LorebookSkip[] = []
  const losses: LorebookImportLosses = { secondaryKeys: 0, regexKeys: 0, droppedKeys: 0, renamed: 0 }

  for (const entry of book.entries) {
    const label = entry.title ?? entry.keys[0] ?? entry.regexKeys[0] ?? `#${entry.sourceId}`
    const baseName = clampTerm(entry.title ?? '') ?? entry.keys.map(clampTerm).find((k): k is string => !!k) ?? null
    if (!baseName) {
      skipped.push({ sourceId: entry.sourceId, label, reason: 'no-name' })
      continue
    }
    if (!entry.content) {
      skipped.push({ sourceId: entry.sourceId, label, reason: 'no-content' })
      continue
    }
    if (existing.has(foldName(baseName))) {
      skipped.push({ sourceId: entry.sourceId, label: baseName, reason: 'name-taken' })
      continue
    }
    let name = baseName
    if (usedInBook.has(foldName(name))) {
      name = uniqueName(baseName, new Set([...usedInBook, ...existing]))
      losses.renamed++
    }
    usedInBook.add(foldName(name))

    const aliases: string[] = []
    const seen = new Set<string>([foldName(name)])
    let dropped = 0
    for (const key of entry.keys) {
      const term = clampTerm(key)
      if (!term) {
        dropped++
        continue
      }
      const folded = foldName(term)
      if (seen.has(folded)) continue
      if (aliases.length >= MAX_ALIASES) {
        dropped++
        continue
      }
      seen.add(folded)
      aliases.push(term)
    }

    if (entry.secondaryKeys.length > 0) losses.secondaryKeys++
    losses.regexKeys += entry.regexKeys.length
    losses.droppedKeys += dropped

    items.push({
      sourceId: entry.sourceId,
      name,
      aliases,
      knowledge: entry.content,
      alwaysOn: entry.constant,
      archived: !entry.enabled,
      metadata: metadataFor(entry, book.format),
    })
  }
  return { items, skipped, losses }
}

/**
 * The folder an import proposes for a book: its name made a single clean
 * folder segment, or `''` (the top level) when there is none.
 */
export function lorebookFolderName(name: string | null | undefined): string {
  const cleaned = (name ?? '')
    .replace(/\.json$/i, '')
    .replace(/[\\/]+/g, '-')
    .replace(/[\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_FOLDER_NAME)
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return ''
  return foldName(cleaned) === 'images' ? `${cleaned} lore` : cleaned
}

// ============================================================================
// Writing a World Info file
// ============================================================================

/** What export needs of an Atlas entry. */
export interface ExportableAtlasEntry {
  name: string
  aliases?: readonly string[] | null
  knowledge?: string | null
  alwaysOn?: boolean | null
  archivedAt?: string | null
  metadata?: Record<string, unknown> | null
}

/** One World Info entry as SillyTavern writes it. */
export type WorldInfoEntry = Record<string, unknown> & {
  uid: number
  key: string[]
  keysecondary: string[]
  comment: string
  content: string
  constant: boolean
  selective: boolean
  order: number
  position: number
  disable: boolean
}

/** A World Info file as SillyTavern reads it. */
export interface WorldInfoFile {
  entries: Record<string, WorldInfoEntry>
}

/** The fields a World Info entry needs, at SillyTavern's defaults. */
const WORLD_INFO_DEFAULTS = {
  keysecondary: [] as string[],
  constant: false,
  vectorized: false,
  selective: true,
  selectiveLogic: 0,
  addMemo: true,
  order: 100,
  position: 0,
  disable: false,
  excludeRecursion: false,
  preventRecursion: false,
  delayUntilRecursion: false,
  probability: 100,
  useProbability: true,
  depth: 4,
  group: '',
  groupOverride: false,
  groupWeight: 100,
  scanDepth: null,
  caseSensitive: null,
  matchWholeWords: null,
  useGroupScoring: null,
  automationId: '',
  role: null,
  sticky: 0,
  cooldown: 0,
  delay: 0,
}

/** A character book entry's fields under their World Info names. */
function worldInfoFieldsOfBookEntry(entry: Json): Json {
  const ext = isObject(entry.extensions) ? entry.extensions : {}
  const out: Json = { ...ext }
  if (Array.isArray(entry.secondary_keys)) out.keysecondary = readKeys(entry.secondary_keys)
  if (typeof entry.constant === 'boolean') out.constant = entry.constant
  if (typeof entry.selective === 'boolean') out.selective = entry.selective
  if (typeof entry.insertion_order === 'number') out.order = entry.insertion_order
  if (typeof ext.position !== 'number' && typeof entry.position === 'string') out.position = entry.position === 'after_char' ? 1 : 0
  if (typeof ext.selectiveLogic === 'number') out.selectiveLogic = ext.selectiveLogic
  if (typeof entry.case_sensitive === 'boolean') out.caseSensitive = entry.case_sensitive
  if (typeof ext.display_index === 'number') out.displayIndex = ext.display_index
  if (typeof ext.exclude_recursion === 'boolean') out.excludeRecursion = ext.exclude_recursion
  if (typeof ext.prevent_recursion === 'boolean') out.preventRecursion = ext.prevent_recursion
  if (typeof ext.delay_until_recursion === 'boolean') out.delayUntilRecursion = ext.delay_until_recursion
  if (typeof ext.group_override === 'boolean') out.groupOverride = ext.group_override
  if (typeof ext.group_weight === 'number') out.groupWeight = ext.group_weight
  if ('scan_depth' in ext) out.scanDepth = ext.scan_depth
  if ('match_whole_words' in ext) out.matchWholeWords = ext.match_whole_words
  if ('use_group_scoring' in ext) out.useGroupScoring = ext.use_group_scoring
  if ('case_sensitive' in ext) out.caseSensitive = ext.case_sensitive
  if (typeof ext.automation_id === 'string') out.automationId = ext.automation_id
  for (const key of ['display_index', 'exclude_recursion', 'prevent_recursion', 'delay_until_recursion', 'group_override',
    'group_weight', 'scan_depth', 'match_whole_words', 'use_group_scoring', 'case_sensitive', 'automation_id']) {
    delete out[key]
  }
  return out
}

/** The SillyTavern fields an imported entry carried, under World Info names; `{}` for a native entry. */
function storedWorldInfoFields(metadata: Record<string, unknown> | null | undefined): { fields: Json; keys: string[] } {
  const stash = metadata?.[SILLYTAVERN_METADATA_KEY]
  if (!isObject(stash) || !isObject(stash.entry)) return { fields: {}, keys: [] }
  const entry = stash.entry
  if (stash.format === 'character-book') {
    return { fields: worldInfoFieldsOfBookEntry(entry), keys: readKeys(entry.keys ?? entry.key) }
  }
  const { uid: _uid, key, comment: _comment, content: _content, disable: _disable, ...rest } = entry
  return { fields: rest, keys: readKeys(key) }
}

/**
 * Write Atlas entries as a SillyTavern World Info file. `key` is the entry's
 * aliases, led by its name when the name was one of its keys (or the entry
 * was never imported), plus any regex keys it came with; `comment` is the
 * name; `constant` is `alwaysOn`; `disable` is the archive flag; every other field an imported entry
 * carried is written back as it came. Pure.
 */
export function buildWorldInfoFromAtlas(entries: readonly ExportableAtlasEntry[]): WorldInfoFile {
  const out: Record<string, WorldInfoEntry> = {}
  entries.forEach((entry, uid) => {
    const { fields, keys: originalKeys } = storedWorldInfoFields(entry.metadata)
    const imported = originalKeys.length > 0 || Object.keys(fields).length > 0
    const nameWasKey = originalKeys.some((k) => foldName(k) === foldName(entry.name))
    const aliases = (entry.aliases ?? []).filter((a) => foldName(a) !== foldName(entry.name))
    const key = [
      ...(!imported || nameWasKey ? [entry.name] : []),
      ...aliases,
      ...originalKeys.filter(isRegexLorebookKey),
    ]
    out[String(uid)] = {
      ...WORLD_INFO_DEFAULTS,
      ...fields,
      uid,
      key,
      keysecondary: readKeys(fields.keysecondary),
      comment: entry.name,
      content: entry.knowledge ?? '',
      constant: entry.alwaysOn === true,
      selective: fields.selective !== false,
      order: typeof fields.order === 'number' ? fields.order : WORLD_INFO_DEFAULTS.order,
      position: typeof fields.position === 'number' ? fields.position : WORLD_INFO_DEFAULTS.position,
      disable: !!entry.archivedAt,
      displayIndex: uid,
    }
  })
  return { entries: out }
}

// ============================================================================
// Writing a card's character book
// ============================================================================

/** World Info field → the name a card book entry's `extensions` carries it under (SillyTavern's own card export). */
const BOOK_EXTENSION_NAMES: Record<string, string> = {
  position: 'position',
  excludeRecursion: 'exclude_recursion',
  displayIndex: 'display_index',
  probability: 'probability',
  useProbability: 'useProbability',
  depth: 'depth',
  selectiveLogic: 'selectiveLogic',
  outletName: 'outlet_name',
  group: 'group',
  groupOverride: 'group_override',
  groupWeight: 'group_weight',
  preventRecursion: 'prevent_recursion',
  delayUntilRecursion: 'delay_until_recursion',
  scanDepth: 'scan_depth',
  matchWholeWords: 'match_whole_words',
  useGroupScoring: 'use_group_scoring',
  caseSensitive: 'case_sensitive',
  automationId: 'automation_id',
  role: 'role',
  vectorized: 'vectorized',
  sticky: 'sticky',
  cooldown: 'cooldown',
  delay: 'delay',
  ignoreBudget: 'ignore_budget',
  matchPersonaDescription: 'match_persona_description',
  matchCharacterDescription: 'match_character_description',
  matchCharacterPersonality: 'match_character_personality',
  matchCharacterDepthPrompt: 'match_character_depth_prompt',
  matchScenario: 'match_scenario',
  matchCreatorNotes: 'match_creator_notes',
  triggers: 'triggers',
}

/** A World Info entry as a card book entry, the way SillyTavern writes one into a card. */
function bookEntryOfWorldInfo(entry: WorldInfoEntry, id: number): Json {
  const extensions: Json = {}
  for (const [field, name] of Object.entries(BOOK_EXTENSION_NAMES)) {
    if (field in entry) extensions[name] = entry[field]
  }
  return {
    id,
    keys: entry.key,
    secondary_keys: entry.keysecondary,
    comment: entry.comment,
    content: entry.content,
    constant: entry.constant,
    selective: entry.selective,
    insertion_order: entry.order,
    enabled: !entry.disable,
    position: entry.position === 0 ? 'before_char' : 'after_char',
    use_regex: true,
    extensions,
  }
}

/** An Atlas entry as a card book entry: one that came from a card book keeps every field it came with. */
function bookEntryOfAtlas(entry: ExportableAtlasEntry, id: number): Json {
  const worldInfo = buildWorldInfoFromAtlas([entry]).entries['0']
  const stash = entry.metadata?.[SILLYTAVERN_METADATA_KEY]
  if (isObject(stash) && stash.format === 'character-book' && isObject(stash.entry)) {
    const original = stash.entry
    const { name: _name, ...rest } = original
    return {
      ...rest,
      id,
      keys: worldInfo.key,
      comment: entry.name,
      content: worldInfo.content,
      constant: worldInfo.constant,
      enabled: !worldInfo.disable,
    }
  }
  return bookEntryOfWorldInfo(worldInfo, id)
}

/**
 * Was this Atlas entry imported from this stored card-book entry? Its
 * `metadata.sillyTavern` stash is the book entry as it came (less its
 * content), so the pair share the entry's `id` / `uid`, keys and title. An
 * entry with no id of its own is matched on keys and title alone.
 */
function sameBookEntry(atlas: ExportableAtlasEntry, raw: Json): boolean {
  const stash = atlas.metadata?.[SILLYTAVERN_METADATA_KEY]
  if (!isObject(stash) || stash.format !== 'character-book' || !isObject(stash.entry)) return false
  const original = stash.entry
  const idOf = (entry: Json): string | null => {
    const value = entry.uid ?? entry.id
    return typeof value === 'number' || (typeof value === 'string' && value.trim()) ? String(value) : null
  }
  if (idOf(original) !== idOf(raw)) return false
  const sameKeys = (a: unknown, b: unknown) => JSON.stringify(readKeys(a)) === JSON.stringify(readKeys(b))
  return sameKeys(original.keys ?? original.key, raw.keys ?? raw.key)
    && sameKeys(original.secondary_keys, raw.secondary_keys)
    && readTitle(original.name, original.comment) === readTitle(raw.name, raw.comment)
}

/**
 * A card's `character_book` with a character's own Atlas entries written in.
 *
 *   - No Atlas entries: the stored book unchanged (undefined when there is none).
 *   - Otherwise the Atlas wins: a stored entry is written from the Atlas
 *     entry that was imported from it (its `metadata.sillyTavern` stash names
 *     the same book entry — {@link sameBookEntry}), so a rename in the Atlas
 *     replaces the entry rather than adding a second one (#684); failing
 *     that, from the Atlas entry, live or archived, whose name is the stored
 *     entry's imported name (the name `planLorebookImport` gives it). A
 *     stored entry the Atlas does not hold is kept as it was; then the Atlas
 *     entries the stored book never had. An archived entry is written disabled, an always-on one
 *     `constant`. Entries are numbered afresh. The book's own fields (name,
 *     description, scan depth, budget, extensions) are kept; a new book is
 *     named after the character.
 *
 * Pure.
 */
export function buildCharacterBookFromAtlas(
  stored: unknown,
  entries: readonly ExportableAtlasEntry[],
  fallbackName: string,
): Json | undefined {
  const storedBook = isObject(stored) ? stored : null
  if (entries.length === 0) return storedBook ?? undefined

  const atlasByName = new Map(entries.map((entry) => [foldName(entry.name), entry]))
  const storedEntries = storedBook ? entriesOf(storedBook.entries) : []
  const plannedName = new Map<string, string>()
  if (storedEntries.length > 0) {
    const parsed = readBook({ entries: storedEntries }, 'character-book', null)
    for (const item of planLorebookImport(parsed).items) plannedName.set(item.sourceId, item.name)
  }

  // Pair each stored entry with the Atlas entry imported from it, before any
  // name is consulted: a renamed entry no longer answers to its old name.
  const importedFrom = new Map<number, ExportableAtlasEntry>()
  const claimed = new Set<ExportableAtlasEntry>()
  storedEntries.forEach((raw, index) => {
    const atlas = entries.find((entry) => !claimed.has(entry) && sameBookEntry(entry, raw))
    if (atlas) {
      importedFrom.set(index, atlas)
      claimed.add(atlas)
    }
  })

  const out: Json[] = []
  const written = new Set<string>()
  storedEntries.forEach((raw, index) => {
    const parsed = readEntry(raw, index, 'character-book')
    const name = plannedName.get(parsed.sourceId)
    const byName = name ? atlasByName.get(foldName(name)) : undefined
    const atlas = importedFrom.get(index) ?? (byName && !claimed.has(byName) ? byName : undefined)
    if (atlas && !written.has(foldName(atlas.name))) {
      written.add(foldName(atlas.name))
      out.push(bookEntryOfAtlas(atlas, out.length))
    } else if (!atlas) {
      out.push({ ...raw, id: out.length })
    }
  })
  for (const entry of entries) {
    if (written.has(foldName(entry.name))) continue
    written.add(foldName(entry.name))
    out.push(bookEntryOfAtlas(entry, out.length))
  }

  return {
    ...(storedBook ?? { name: fallbackName, extensions: {} }),
    entries: out,
  }
}
