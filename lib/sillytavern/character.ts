/**
 * SillyTavern Character Import/Export
 *
 * Reads every character file SillyTavern itself accepts as a card:
 *
 * - Character Card V3 (`chara_card_v3`) and V2 (`chara_card_v2`) JSON;
 * - V1 / TavernAI JSON (the fields at the top level, no `spec`);
 * - Pygmalion / Gradio JSON (`char_name`, `char_persona`, …);
 * - PNG cards (base64 JSON in `ccv3` / `chara` tEXt chunks; see
 *   `png-card-chunks.ts`);
 * - CharX archives (`.charx`; see `charx.ts`).
 *
 * Writes what SillyTavern writes: a V2 card for JSON (with the V1 fields
 * mirrored at the top level for older readers), and a PNG carrying both a V2
 * `chara` chunk and a V3 `ccv3` chunk.
 */

import zlib from 'zlib'
import sharp from 'sharp'
import { logger } from '@/lib/logger'
import { toError } from '@/lib/error-utils'
import { assemblePng, isPng, readCardFromPng, writeCardToPng } from './png-card-chunks'
import { isZip, readCharX } from './charx'
import { buildCharacterBookFromAtlas, type ExportableAtlasEntry } from './lorebook'
import { resolveDefaultSystemPrompt } from '@/lib/characters/default-system-prompt'

/** One entry in an embedded lorebook (`character_book.entries`). */
export interface STCharacterBookEntry {
  keys: string[]
  content: string
  extensions?: Record<string, unknown>
  enabled: boolean
  insertion_order: number
  case_sensitive?: boolean
  use_regex?: boolean
  constant?: boolean
  name?: string
  priority?: number
  id?: number | string
  comment?: string
  selective?: boolean
  secondary_keys?: string[]
  position?: 'before_char' | 'after_char'
  [key: string]: unknown
}

export interface STCharacterBook {
  name?: string
  description?: string
  scan_depth?: number
  token_budget?: number
  recursive_scanning?: boolean
  extensions?: Record<string, unknown>
  entries: STCharacterBookEntry[]
  [key: string]: unknown
}

/** An asset listed on a V3 card. */
export interface STCardAsset {
  type: string
  uri: string
  name: string
  ext: string
}

/**
 * The card's `data` object: every V2 field, plus the V3 additions as optional.
 * Unknown keys are kept so a card survives the round trip.
 */
export interface STCharacterV2 {
  name: string
  description: string
  personality: string
  scenario: string
  first_mes: string
  mes_example: string
  creator_notes?: string
  system_prompt?: string
  post_history_instructions?: string
  alternate_greetings?: string[]
  character_book?: STCharacterBook
  tags?: string[]
  creator?: string
  character_version?: string
  extensions?: Record<string, any>
  // V3 additions
  assets?: STCardAsset[]
  nickname?: string
  creator_notes_multilingual?: Record<string, string>
  source?: string[]
  group_only_greetings?: string[]
  creation_date?: number
  modification_date?: number
  // Quilltap's own addition, ignored by other readers
  title?: string
  [key: string]: any
}

/** V2 card as SillyTavern writes it: `data` plus the V1 fields mirrored on top. */
export interface STCharacterCard {
  spec: 'chara_card_v2'
  spec_version: '2.0'
  data: STCharacterV2
  name?: string
  description?: string
  personality?: string
  scenario?: string
  first_mes?: string
  mes_example?: string
  creatorcomment?: string
  tags?: string[]
  talkativeness?: number
  [key: string]: any
}

export interface STCharacterCardV3 {
  spec: 'chara_card_v3'
  spec_version: '3.0'
  data: STCharacterV2 & { group_only_greetings: string[] }
}

/** A character file read into card data, plus the portrait it carried. */
export interface ParsedSTCharacterFile {
  data: STCharacterV2
  /** Which format the file was. */
  format: 'png' | 'charx' | 'json'
  avatar: { bytes: Buffer; contentType: string; ext: string } | null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string')
  if (typeof value === 'string') {
    return value.split(',').map((v) => v.trim()).filter(Boolean)
  }
  return []
}

/**
 * Turn any SillyTavern-accepted card JSON into card `data`. Throws when the
 * object is not a card in any of the known shapes.
 */
export function normalizeSTCardData(raw: unknown): STCharacterV2 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Character data must be a JSON object')
  }
  const obj = raw as Record<string, any>

  // V2 / V3: the card lives in `data`. Some tools omit `spec` but keep `data`.
  if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data) && (obj.spec || obj.data.name !== undefined)) {
    const data = obj.data as Record<string, any>
    if (typeof data.name !== 'string') {
      throw new Error(`The ${obj.spec ?? 'character'} card has no name`)
    }
    return {
      ...data,
      name: data.name,
      description: asString(data.description),
      personality: asString(data.personality),
      scenario: asString(data.scenario),
      first_mes: asString(data.first_mes),
      mes_example: Array.isArray(data.mes_example) ? JSON.stringify(data.mes_example) : asString(data.mes_example),
      tags: asStringArray(data.tags),
    } as STCharacterV2
  }

  // V1 / TavernAI: the fields sit at the top level.
  if (typeof obj.name === 'string' && obj.name.trim()) {
    const extensions: Record<string, unknown> = {}
    if (typeof obj.talkativeness === 'number' || typeof obj.talkativeness === 'string') {
      extensions.talkativeness = Number(obj.talkativeness)
    }
    // Keep every other key: a flat object may also carry V2 fields such as
    // system_prompt or alternate_greetings.
    const { creatorcomment, talkativeness: _talkativeness, ...rest } = obj
    return {
      ...rest,
      name: obj.name,
      description: asString(obj.description),
      personality: asString(obj.personality),
      scenario: asString(obj.scenario),
      first_mes: asString(obj.first_mes),
      mes_example: Array.isArray(obj.mes_example) ? JSON.stringify(obj.mes_example) : asString(obj.mes_example),
      creator_notes: asString(creatorcomment ?? obj.creator_notes).replace("Creator's notes go here.", ''),
      creator: asString(obj.creator),
      tags: asStringArray(obj.tags),
      extensions: { ...(obj.extensions && typeof obj.extensions === 'object' ? obj.extensions : {}), ...extensions },
    } as STCharacterV2
  }

  // Pygmalion / Gradio notepad format.
  if (typeof obj.char_name === 'string' && obj.char_name.trim()) {
    return {
      name: obj.char_name,
      description: asString(obj.char_persona),
      personality: '',
      scenario: asString(obj.world_scenario),
      first_mes: asString(obj.char_greeting),
      mes_example: asString(obj.example_dialogue),
      creator_notes: asString(obj.creatorcomment ?? obj.creator_notes),
      tags: asStringArray(obj.tags),
      extensions: {},
    }
  }

  throw new Error('Not a recognised character card: no name found')
}

/** Tag names carried by the card, de-duplicated case-insensitively. */
export function stCardTagNames(data: STCharacterV2): string[] {
  const seen = new Set<string>()
  const names: string[] = []
  for (const tag of asStringArray(data.tags)) {
    const trimmed = tag.trim()
    if (!trimmed || seen.has(trimmed.toLowerCase())) continue
    seen.add(trimmed.toLowerCase())
    names.push(trimmed)
  }
  return names
}

/** SillyTavern's talkativeness (0–1) clamped to Quilltap's range, or undefined. */
function readTalkativeness(data: STCharacterV2): number | undefined {
  const raw = data.extensions?.talkativeness
  const value = typeof raw === 'string' ? Number(raw) : raw
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(1, Math.max(0.1, value))
}

/**
 * Import SillyTavern character data (any shape `normalizeSTCardData` reads) to
 * Quilltap's character fields. Tags are not included: resolve
 * `stCardTagNames` to tag ids separately.
 */
export function importSTCharacter(stData: unknown) {
  const data = normalizeSTCardData(stData)

  const now = new Date().toISOString()
  const systemPrompts = data.system_prompt
    ? [{
        id: crypto.randomUUID(),
        name: 'Default',
        content: data.system_prompt,
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      }]
    : []

  const scenarios = data.scenario ? [{
    id: crypto.randomUUID(),
    title: 'Default',
    content: data.scenario,
    createdAt: now,
    updatedAt: now,
  }] : []

  const nickname = typeof data.nickname === 'string' ? data.nickname.trim() : ''
  const talkativeness = readTalkativeness(data)

  return {
    name: data.name,
    title: data.title || null,
    description: data.description,
    personality: data.personality,
    scenarios,
    firstMessage: data.first_mes,
    exampleDialogues: data.mes_example,
    systemPrompts,
    ...(nickname && nickname !== data.name ? { aliases: [nickname] } : {}),
    ...(talkativeness !== undefined ? { talkativeness } : {}),
    sillyTavernData: data, // Store original for full fidelity
  }
}

export interface ExportSTOptions {
  /** The character's tag names (Quilltap stores tag ids). */
  tagNames?: string[]
  /**
   * The character's own Atlas entries (their vault tier, archived included).
   * When given and not empty, the card's `character_book` is rebuilt from them
   * over the stored one (`buildCharacterBookFromAtlas`).
   */
  atlasEntries?: readonly ExportableAtlasEntry[]
}

/** Build the card `data` from a Quilltap character. */
function buildCardData(character: any, options: ExportSTOptions = {}): STCharacterV2 {
  // The card's one system prompt is the character's default, in the order every
  // other reader uses (column, then flag, then first) — #676.
  const defaultPrompt = resolveDefaultSystemPrompt<{ id: string; isDefault?: boolean; content?: string }>(character)
  const systemPromptContent = defaultPrompt?.content || ''
  logger.debug('[SillyTavern] Card system prompt resolved', {
    characterId: character.id,
    defaultSystemPromptId: defaultPrompt?.id ?? null,
  })

  // Concatenate all scenarios into a single string for ST format
  const scenarioContent = character.scenarios?.length
    ? character.scenarios.length === 1
      ? character.scenarios[0].content
      : character.scenarios.map((s: { title: string; content: string }) => `## ${s.title}\n${s.content}`).join('\n\n')
    : ''

  // If we have original ST data, use it as base to preserve all fields
  const original: Partial<STCharacterV2> = character.sillyTavernData && typeof character.sillyTavernData === 'object'
    ? character.sillyTavernData
    : {}

  const extensions: Record<string, unknown> = { ...(original.extensions ?? {}) }
  if (typeof character.talkativeness === 'number') {
    extensions.talkativeness = character.talkativeness
  }

  const aliases: string[] = Array.isArray(character.aliases) ? character.aliases : []
  const nickname = aliases[0] ?? (typeof original.nickname === 'string' ? original.nickname : undefined)

  const data: STCharacterV2 = {
    creator_notes: '',
    post_history_instructions: '',
    alternate_greetings: [],
    creator: 'Quilltap',
    character_version: '1.0',
    ...original,
    name: character.name,
    description: character.description || '',
    personality: character.personality || '',
    scenario: scenarioContent || '',
    first_mes: character.firstMessage || '',
    mes_example: character.exampleDialogues || '',
    system_prompt: systemPromptContent,
    tags: options.tagNames ?? original.tags ?? [],
    extensions,
  }
  if (nickname) data.nickname = nickname
  const book = options.atlasEntries
    ? buildCharacterBookFromAtlas(original.character_book, options.atlasEntries, character.name)
    : original.character_book
  if (book) data.character_book = book as STCharacterBook
  else delete data.character_book
  if (character.title) data.title = character.title
  else delete data.title
  return data
}

/**
 * Export a Quilltap character as a SillyTavern V2 card, the shape SillyTavern
 * itself exports: the card in `data`, the V1 fields mirrored at the top level.
 */
export function exportSTCharacter(character: any, options: ExportSTOptions = {}): STCharacterCard {
  const data = buildCardData(character, options)
  return {
    name: data.name,
    description: data.description,
    personality: data.personality,
    scenario: data.scenario,
    first_mes: data.first_mes,
    mes_example: data.mes_example,
    creatorcomment: data.creator_notes ?? '',
    tags: data.tags ?? [],
    talkativeness: typeof data.extensions?.talkativeness === 'number' ? data.extensions.talkativeness : 0.5,
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data,
  }
}

/** Export a Quilltap character as a Character Card V3. */
export function exportSTCharacterV3(character: any, options: ExportSTOptions = {}): STCharacterCardV3 {
  const data = buildCardData(character, options)
  const toUnixSeconds = (value: unknown): number | undefined => {
    const ms = value ? new Date(value as string).getTime() : NaN
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined
  }
  const creation = toUnixSeconds(character.createdAt)
  const modification = toUnixSeconds(character.updatedAt)
  return {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      ...data,
      group_only_greetings: Array.isArray(data.group_only_greetings) ? data.group_only_greetings : [],
      ...(creation !== undefined ? { creation_date: creation } : {}),
      ...(modification !== undefined ? { modification_date: modification } : {}),
    },
  }
}

/**
 * Read the character card embedded in a PNG. Returns the card data, or null
 * when the file is not a PNG or carries no readable card.
 */
export async function parseSTCharacterPNG(buffer: Buffer): Promise<STCharacterV2 | null> {
  try {
    const found = readCardFromPng(buffer)
    if (!found) return null
    return normalizeSTCardData(found.card)
  } catch (error) {
    logger.error('Error parsing ST character PNG', { context: {} }, toError(error))
    return null
  }
}

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
}

/**
 * Read any character file SillyTavern accepts as a card, choosing the format
 * by its bytes (a PNG, a ZIP, or JSON text) rather than its name. Throws with
 * a readable message when the file is none of them or holds no card.
 */
export async function parseSTCharacterFile(buffer: Buffer, filename = ''): Promise<ParsedSTCharacterFile> {
  if (isPng(buffer)) {
    const found = readCardFromPng(buffer)
    if (!found) {
      throw new Error('This PNG has no character card inside it')
    }
    logger.debug('[SillyTavern] Parsed PNG card', { filename, keyword: found.keyword })
    return {
      data: normalizeSTCardData(found.card),
      format: 'png',
      avatar: { bytes: buffer, contentType: 'image/png', ext: 'png' },
    }
  }

  if (isZip(buffer)) {
    const { card, avatar } = await readCharX(buffer)
    logger.debug('[SillyTavern] Parsed CharX card', { filename, hasAvatar: avatar !== null })
    return {
      data: normalizeSTCardData(card),
      format: 'charx',
      avatar: avatar
        ? { bytes: avatar.bytes, contentType: IMAGE_CONTENT_TYPES[avatar.ext] ?? 'application/octet-stream', ext: avatar.ext }
        : null,
    }
  }

  const text = buffer.toString('utf8').replace(/^﻿/, '')
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('Unsupported file. Choose a PNG card, a .charx archive or a .json card')
  }
  logger.debug('[SillyTavern] Parsed JSON card', { filename })
  return { data: normalizeSTCardData(json), format: 'json', avatar: null }
}

/**
 * Generate a simple colored PNG placeholder with the character's initial
 * Creates a 256x256 PNG with a colored background
 */
function generatePlaceholderPNG(characterName: string): Buffer {
  const colors = [
    [74, 144, 226],   // Blue
    [80, 200, 120],   // Green
    [255, 149, 0],    // Orange
    [175, 82, 222],   // Purple
    [255, 59, 48],    // Red
    [90, 200, 250],   // Teal
    [255, 204, 0],    // Yellow
    [88, 86, 214],    // Indigo
  ]

  let hash = 0
  for (let i = 0; i < characterName.length; i++) {
    hash = ((hash << 5) - hash) + characterName.charCodeAt(i)
    hash = hash & hash
  }
  const [r, g, b] = colors[Math.abs(hash) % colors.length]

  const width = 256
  const height = 256

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.writeUInt8(8, 8)   // Bit depth
  ihdr.writeUInt8(2, 9)   // Color type (RGB)
  ihdr.writeUInt8(0, 10)  // Compression
  ihdr.writeUInt8(0, 11)  // Filter
  ihdr.writeUInt8(0, 12)  // Interlace

  const rowLength = 1 + width * 3
  const raw = Buffer.alloc(height * rowLength)
  for (let y = 0; y < height; y++) {
    const rowOffset = y * rowLength
    raw[rowOffset] = 0 // No filter
    for (let x = 0; x < width; x++) {
      const p = rowOffset + 1 + x * 3
      raw[p] = r
      raw[p + 1] = g
      raw[p + 2] = b
    }
  }

  return assemblePng(ihdr, zlib.deflateSync(raw))
}

/**
 * Create a SillyTavern character PNG: the avatar (converted to PNG when it is
 * another format, or a placeholder when there is none) carrying a V2 `chara`
 * chunk and a V3 `ccv3` chunk.
 */
export async function createSTCharacterPNG(
  character: any,
  avatarBuffer?: Buffer,
  options: ExportSTOptions = {},
): Promise<Buffer> {
  let png: Buffer | null = null
  if (avatarBuffer && isPng(avatarBuffer)) {
    png = avatarBuffer
  } else if (avatarBuffer) {
    try {
      png = await sharp(avatarBuffer).png().toBuffer()
      logger.debug('[SillyTavern] Converted avatar to PNG for card export', {
        inputBytes: avatarBuffer.length,
        outputBytes: png.length,
      })
    } catch (error) {
      logger.warn('[SillyTavern] Could not convert avatar to PNG; using a placeholder', {
        error: toError(error).message,
      })
    }
  }
  if (!png) {
    png = generatePlaceholderPNG(character.name || 'Character')
  }

  return writeCardToPng(png, {
    chara: exportSTCharacter(character, options),
    ccv3: exportSTCharacterV3(character, options),
  })
}
