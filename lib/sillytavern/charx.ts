/**
 * CharX character archives.
 *
 * A `.charx` file is a ZIP holding `card.json` (a Character Card V3, sometimes
 * V2) at its root and the card's assets under `assets/`. The card's
 * `data.assets` list names them by URI: `embeded://path/in/zip` (RisuAI's
 * spelling, kept by the spec), `embedded://…` or `__asset:…`. The portrait is
 * the `icon` asset named `main`, or the first icon. SillyTavern reads the
 * same way (`src/charx.js`).
 *
 * Only the card and its portrait come across; sprites, backgrounds and other
 * auxiliary assets have no home in Quilltap.
 */

import yauzl from 'yauzl'
import { logger } from '@/lib/logger'

const EMBEDDED_URI_PREFIXES = ['embeded://', 'embedded://', '__asset:']
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'])

/** Refuse entries that inflate past these sizes (guards against zip bombs). */
const MAX_CARD_BYTES = 32 * 1024 * 1024
const MAX_IMAGE_BYTES = 64 * 1024 * 1024

export interface CharXContents {
  card: Record<string, unknown>
  avatar: { bytes: Buffer; ext: string } | null
}

interface CardAsset {
  type?: unknown
  uri?: unknown
  name?: unknown
  ext?: unknown
}

function openZip(buffer: Buffer): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipFile) => {
      if (err || !zipFile) reject(err ?? new Error('Could not open the CharX archive'))
      else resolve(zipFile)
    })
  })
}

function readEntry(zipFile: yauzl.ZipFile, entry: yauzl.Entry, maxBytes: number): Promise<Buffer> {
  if (entry.uncompressedSize > maxBytes) {
    return Promise.reject(new Error(`CharX entry ${entry.fileName} is too large`))
  }
  return new Promise((resolve, reject) => {
    zipFile.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(err ?? new Error(`Could not read ${entry.fileName}`))
        return
      }
      const parts: Buffer[] = []
      let total = 0
      stream.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > maxBytes) {
          stream.destroy(new Error(`CharX entry ${entry.fileName} is too large`))
          return
        }
        parts.push(chunk)
      })
      stream.on('error', reject)
      stream.on('end', () => resolve(Buffer.concat(parts)))
    })
  })
}

/** Normalise a ZIP path: forward slashes, no leading `./` or `/`. */
function normalizeZipPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '')
}

function assetZipPath(uri: string): string | null {
  for (const prefix of EMBEDDED_URI_PREFIXES) {
    if (uri.startsWith(prefix)) return normalizeZipPath(uri.slice(prefix.length))
  }
  return null
}

function extensionOf(asset: CardAsset, zipPath: string): string {
  const declared = typeof asset.ext === 'string' ? asset.ext.trim().toLowerCase().replace(/^\./, '') : ''
  if (declared) return declared
  const match = /\.([a-z0-9]+)$/i.exec(zipPath)
  return match ? match[1].toLowerCase() : ''
}

/** Choose the portrait: the `main` icon, else the first embedded icon. */
function pickIconPath(card: Record<string, unknown>): { zipPath: string; ext: string } | null {
  const data = (card.data ?? card) as Record<string, unknown>
  const assets = Array.isArray(data.assets) ? (data.assets as CardAsset[]) : []
  const icons = assets
    .filter((a) => typeof a.type === 'string' && a.type.toLowerCase() === 'icon' && typeof a.uri === 'string')
    .map((a) => {
      const zipPath = assetZipPath(a.uri as string)
      return zipPath ? { asset: a, zipPath, ext: extensionOf(a, zipPath) } : null
    })
    .filter((a): a is { asset: CardAsset; zipPath: string; ext: string } => a !== null && IMAGE_EXTENSIONS.has(a.ext))

  const main = icons.find((i) => typeof i.asset.name === 'string' && i.asset.name.toLowerCase() === 'main')
  const chosen = main ?? icons[0]
  return chosen ? { zipPath: chosen.zipPath, ext: chosen.ext } : null
}

/** True when the buffer starts like a ZIP archive. */
export function isZip(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04
}

/**
 * Read a CharX archive: its `card.json` and the portrait it names. Throws when
 * the archive cannot be read or has no `card.json`.
 */
export async function readCharX(buffer: Buffer): Promise<CharXContents> {
  const zipFile = await openZip(buffer)
  const entries = new Map<string, yauzl.Entry>()

  await new Promise<void>((resolve, reject) => {
    zipFile.on('entry', (entry: yauzl.Entry) => {
      if (!entry.fileName.endsWith('/')) {
        entries.set(normalizeZipPath(entry.fileName), entry)
      }
      zipFile.readEntry()
    })
    zipFile.on('end', () => resolve())
    zipFile.on('error', reject)
    zipFile.readEntry()
  })

  try {
    const cardEntry = entries.get('card.json')
    if (!cardEntry) {
      throw new Error('The CharX archive has no card.json')
    }
    const card = JSON.parse((await readEntry(zipFile, cardEntry, MAX_CARD_BYTES)).toString('utf8')) as Record<string, unknown>

    let avatar: CharXContents['avatar'] = null
    const icon = pickIconPath(card)
    const iconEntry = icon ? entries.get(icon.zipPath) : undefined
    if (icon && iconEntry) {
      avatar = { bytes: await readEntry(zipFile, iconEntry, MAX_IMAGE_BYTES), ext: icon.ext }
    }

    logger.debug('[SillyTavern] Read CharX archive', {
      entryCount: entries.size,
      spec: card.spec,
      hasAvatar: avatar !== null,
      iconPath: icon?.zipPath,
    })

    return { card, avatar }
  } finally {
    zipFile.close()
  }
}
