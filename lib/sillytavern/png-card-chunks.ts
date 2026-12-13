/**
 * PNG character-card chunks.
 *
 * A SillyTavern character card is a PNG whose `tEXt` chunks carry the card
 * JSON, **base64-encoded**, under the keyword `chara` (Character Card V2) and,
 * since V3, also `ccv3` (Character Card V3). Readers prefer `ccv3`; keywords
 * are matched case-insensitively. This mirrors SillyTavern's own
 * `src/character-card-parser.js`.
 *
 * Quilltap before 4.19 wrote the JSON unencoded and read it the same way, so
 * the reader also accepts a chunk whose text is raw JSON.
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

/** The `tEXt` keywords that hold card data, in reading preference order. */
export const CARD_CHUNK_KEYWORDS = ['ccv3', 'chara'] as const
export type CardChunkKeyword = (typeof CARD_CHUNK_KEYWORDS)[number]

interface RawChunk {
  type: string
  data: Buffer
}

export function isPng(buffer: Buffer): boolean {
  return buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)
}

/**
 * Split a PNG into its chunks. Throws on a buffer that is not a PNG or whose
 * chunk table runs past the end of the file.
 */
function readChunks(buffer: Buffer): RawChunk[] {
  if (!isPng(buffer)) {
    throw new Error('Not a PNG file')
  }
  const chunks: RawChunk[] = []
  let offset = 8
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > buffer.length) {
      throw new Error(`PNG chunk ${type} runs past the end of the file`)
    }
    chunks.push({ type, data: buffer.subarray(dataStart, dataEnd) })
    offset = dataEnd + 4 // skip CRC
    if (type === 'IEND') break
  }
  return chunks
}

function encodeChunk(chunk: RawChunk): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(chunk.data.length)
  const type = Buffer.from(chunk.type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([type, chunk.data])))
  return Buffer.concat([length, type, chunk.data, crc])
}

function encodeChunks(chunks: RawChunk[]): Buffer {
  return Buffer.concat([PNG_SIGNATURE, ...chunks.map(encodeChunk)])
}

/** Split a `tEXt` chunk into keyword and text (Latin-1, per the PNG spec). */
function decodeTextChunk(data: Buffer): { keyword: string; text: Buffer } | null {
  const nul = data.indexOf(0)
  if (nul <= 0) return null
  return {
    keyword: data.toString('latin1', 0, nul),
    text: data.subarray(nul + 1),
  }
}

function encodeTextChunk(keyword: string, text: string): RawChunk {
  return {
    type: 'tEXt',
    data: Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'latin1')]),
  }
}

function isCardKeyword(keyword: string): boolean {
  const lower = keyword.toLowerCase()
  return (CARD_CHUNK_KEYWORDS as readonly string[]).includes(lower)
}

/**
 * Turn a card chunk's text into JSON text. SillyTavern and every current tool
 * base64-encode it; Quilltap before 4.19 stored the JSON itself.
 */
function decodeCardText(text: Buffer): string {
  // Quilltap's old chunks held UTF-8 JSON bytes, so read them as UTF-8.
  const asUtf8 = text.toString('utf8').trim()
  if (asUtf8.startsWith('{')) {
    return asUtf8
  }
  return Buffer.from(text.toString('latin1').trim(), 'base64').toString('utf8')
}

/**
 * Read the card JSON embedded in a PNG. Returns the parsed object from the
 * `ccv3` chunk when there is one, otherwise from `chara`; null when the PNG
 * carries no card. Throws when the buffer is not a PNG.
 */
export function readCardFromPng(buffer: Buffer): { keyword: CardChunkKeyword; card: unknown } | null {
  const texts = readChunks(buffer)
    .filter((chunk) => chunk.type === 'tEXt')
    .map((chunk) => decodeTextChunk(chunk.data))
    .filter((t): t is { keyword: string; text: Buffer } => t !== null)

  for (const keyword of CARD_CHUNK_KEYWORDS) {
    const found = texts.find((t) => t.keyword.toLowerCase() === keyword)
    if (!found) continue
    try {
      const card = JSON.parse(decodeCardText(found.text))
      logger.debug('[SillyTavern] Read card chunk from PNG', { keyword, textLength: found.text.length })
      return { keyword, card }
    } catch (error) {
      // A broken ccv3 chunk should not hide a good chara chunk.
      logger.warn('[SillyTavern] Card chunk in PNG is not valid JSON; trying the next one', {
        keyword,
        error: getErrorMessage(error),
      })
    }
  }
  return null
}

/**
 * Write card chunks into a PNG. Every existing `chara` / `ccv3` chunk is
 * removed first (an avatar that came in as a card still carries its old one),
 * and the new chunks go just before `IEND`, as SillyTavern writes them.
 */
export function writeCardToPng(
  png: Buffer,
  cards: Partial<Record<CardChunkKeyword, unknown>>,
): Buffer {
  const chunks = readChunks(png).filter((chunk) => {
    if (chunk.type !== 'tEXt') return true
    const text = decodeTextChunk(chunk.data)
    return !(text && isCardKeyword(text.keyword))
  })

  const iendIndex = chunks.findIndex((chunk) => chunk.type === 'IEND')
  if (iendIndex === -1) {
    throw new Error('PNG has no IEND chunk')
  }

  // chara first, then ccv3, matching SillyTavern's order.
  const added: RawChunk[] = []
  for (const keyword of ['chara', 'ccv3'] as const) {
    const card = cards[keyword]
    if (card === undefined) continue
    const base64 = Buffer.from(JSON.stringify(card), 'utf8').toString('base64')
    added.push(encodeTextChunk(keyword, base64))
  }

  chunks.splice(iendIndex, 0, ...added)
  return encodeChunks(chunks)
}

/** Build a PNG from scratch out of an IHDR payload and raw IDAT data. */
export function assemblePng(ihdr: Buffer, idat: Buffer): Buffer {
  return encodeChunks([
    { type: 'IHDR', data: ihdr },
    { type: 'IDAT', data: idat },
    { type: 'IEND', data: Buffer.alloc(0) },
  ])
}

/** The CRC-32 lookup table, built once (immutable after load). */
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

/** CRC-32 as the PNG spec defines it. */
export function crc32(buffer: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}
