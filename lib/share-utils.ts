/**
 * The one door to the operating system's share sheet.
 *
 * Three routes, tried in this order:
 *
 *  1. **The Electron shell** — `window.quilltap.share`, which the shell exposes
 *     only where it can show a native share menu (macOS today). The page sends
 *     the URL the bytes are served from; the shell downloads and shares them.
 *     Contract: docs/developer/features/complete/native-share-shell-contract.md.
 *  2. **The browser's Web Share API** — `navigator.share`, in Safari and in
 *     Chrome on Windows and Android, and only over HTTPS or localhost. The page
 *     fetches the bytes and shares a `File`.
 *  3. **Nothing** — every Share control hides itself.
 *
 * Nothing else may call `navigator.share`, `navigator.canShare` or
 * `window.quilltap.share`; `__tests__/unit/lib/share-chokepoint.test.ts` holds
 * that. Components use the share service (`web/src/app/ui/share.ts`), which
 * adds the toasts and the menu anchor.
 *
 * @module lib/share-utils
 */

import { mimeTypeForName, previewKindOf } from '@/lib/folder-browser/preview-kind'

export type ShareSupport = 'shell' | 'web' | 'none'

/** Where the share menu should appear: CSS pixels from the viewport's top-left. */
export interface ShareAnchor {
  x: number
  y: number
}

interface ShareRequestBase {
  /** The name the file is shared under, extension included. */
  filename: string
  /** The file's MIME type when it is known; otherwise its extension decides. */
  mimeType?: string | null
  /** A subject line for share targets that take one. Defaults to the filename. */
  title?: string
  anchor?: ShareAnchor
}

export interface ShareFileRequest extends ShareRequestBase {
  /** The URL the app serves the bytes from. */
  url: string
}

export interface ShareBlobRequest extends ShareRequestBase {
  /** Bytes made in the page. A promise is awaited. */
  blob: Blob | Promise<Blob>
  /**
   * Identifies these exact bytes, so a second press can reuse them when the
   * browser refused the first because making them took too long. Leave it out
   * when the blob is made at once.
   */
  retryKey?: string
}

/**
 * - `shared`: the sheet was shown (shell) or the share completed (browser).
 * - `cancelled`: the user closed the browser's sheet.
 * - `retry`: the browser refused because preparing the file outlasted the
 *   click; the file is kept, and the next press shares it at once.
 */
export type ShareOutcome = 'shared' | 'cancelled' | 'retry'

/** Thrown when a share is asked for where no route exists. */
export class ShareUnavailableError extends Error {
  constructor(message = 'Sharing is not available here') {
    super(message)
    this.name = 'ShareUnavailableError'
  }
}

const OCTET_STREAM = 'application/octet-stream'

/** How long a file prepared for a second press is kept. */
const PREPARED_TTL_MS = 60_000

interface PreparedFile {
  key: string
  file: File
  timer: ReturnType<typeof setTimeout>
}

/** The one file waiting for a second press (see {@link ShareOutcome} `retry`). */
let prepared: PreparedFile | null = null

/** `canShare` answers by extension and type, remembered for the page's life. */
const fileSupportCache = new Map<string, boolean>()

function clearPrepared(): void {
  if (prepared) clearTimeout(prepared.timer)
  prepared = null
}

function keepPrepared(key: string, file: File): void {
  clearPrepared()
  const timer = setTimeout(() => {
    if (prepared?.key === key) prepared = null
  }, PREPARED_TTL_MS)
  prepared = { key, file, timer }
}

/** Which route can share from this page. `none` on the server. */
export function shareSupport(): ShareSupport {
  if (typeof window === 'undefined') return 'none'
  if (typeof window.quilltap?.share === 'function') return 'shell'
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') return 'web'
  return 'none'
}

function resolveMimeType(filename: string, mimeType?: string | null): string {
  const known = (mimeType ?? '').trim().toLowerCase()
  return known && known !== OCTET_STREAM ? known : mimeTypeForName(filename)
}

/** Text the browser can carry as the share's `text` when it refuses the file. */
function isTextual(filename: string, mimeType: string): boolean {
  const kind = previewKindOf({ name: filename, mimeType })
  return kind === 'markdown' || kind === 'text'
}

function browserSharesFile(file: File): boolean {
  try {
    return typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })
  } catch {
    return false
  }
}

/**
 * Whether a Share control should be offered for a file of this name and type.
 * The shell takes anything. A browser is asked about the type; a text file it
 * refuses can still go as plain text.
 */
export function canShareFile(filename: string, mimeType?: string | null): boolean {
  const support = shareSupport()
  if (support === 'shell') return true
  if (support === 'none') return false

  const type = resolveMimeType(filename, mimeType)
  const dot = filename.lastIndexOf('.')
  const cacheKey = `${dot > 0 ? filename.slice(dot).toLowerCase() : ''}|${type}`
  const cached = fileSupportCache.get(cacheKey)
  if (cached !== undefined) return cached

  const answer = browserSharesFile(new File([], filename, { type })) || isTextual(filename, type)
  fileSupportCache.set(cacheKey, answer)
  return answer
}

function isSameOrigin(url: string): boolean {
  try {
    return new URL(url, window.location.href).origin === window.location.origin
  } catch {
    return false
  }
}

async function fetchBlob(url: string): Promise<Blob> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to fetch the file (${res.status})`)
  return res.blob()
}

async function shareThroughShell(payload: QuilltapSharePayload): Promise<ShareOutcome> {
  const result = await window.quilltap!.share!(payload)
  if (!result?.ok) throw new Error(result?.error || 'The shell could not show the share menu')
  return 'shared'
}

function errorName(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name
  return typeof name === 'string' ? name : ''
}

async function shareThroughBrowser(
  key: string | null,
  title: string,
  makeFile: () => Promise<File>,
): Promise<ShareOutcome> {
  const waiting = key !== null && prepared?.key === key ? prepared.file : null
  const file = waiting ?? (await makeFile())

  let data: ShareData
  if (browserSharesFile(file)) {
    data = { title, files: [file] }
  } else if (isTextual(file.name, file.type)) {
    data = { title, text: await file.text() }
  } else {
    clearPrepared()
    throw new ShareUnavailableError('This browser cannot share that kind of file')
  }

  try {
    await navigator.share(data)
    clearPrepared()
    return 'shared'
  } catch (error) {
    const name = errorName(error)
    if (name === 'AbortError') {
      clearPrepared()
      return 'cancelled'
    }
    // A browser shares only while the click is still fresh. If making the file
    // outlasted it, keep the file so the next press can share straight away. A
    // refusal of a file that was already waiting is a real refusal.
    if (name === 'NotAllowedError' && !waiting && key !== null) {
      keepPrepared(key, file)
      return 'retry'
    }
    clearPrepared()
    throw error
  }
}

function toFile(blob: Blob, filename: string, mimeType?: string | null): File {
  const type = resolveMimeType(filename, mimeType)
  return new File([blob], filename, { type: type === OCTET_STREAM && blob.type ? blob.type : type })
}

/**
 * Share a file the app serves, by its URL — the same URL Download uses.
 *
 * In the shell a same-origin URL is passed as it is and the shell downloads
 * it, so a large image never crosses into page memory. Anything else (a
 * `data:` URL, say) is fetched here and sent as bytes.
 *
 * @throws ShareUnavailableError when there is no route, or the browser cannot
 * share this kind of file; any other error when the fetch or the share fails.
 */
export async function shareFileFromUrl(request: ShareFileRequest): Promise<ShareOutcome> {
  const { url, filename, mimeType, anchor } = request
  const title = request.title ?? filename
  const support = shareSupport()

  if (support === 'shell') {
    const file: QuilltapShareFile = isSameOrigin(url)
      ? { filename, url }
      : { filename, data: await (await fetchBlob(url)).arrayBuffer() }
    return shareThroughShell({ title, files: [file], anchor })
  }

  if (support === 'web') {
    return shareThroughBrowser(`url:${url}`, title, async () => toFile(await fetchBlob(url), filename, mimeType))
  }

  throw new ShareUnavailableError()
}

/**
 * Share bytes made in the page: a rendered diagram, the text in an editor.
 *
 * @throws as {@link shareFileFromUrl}; a rejected `blob` rejects this with the
 * same error.
 */
export async function shareBlob(request: ShareBlobRequest): Promise<ShareOutcome> {
  const { filename, mimeType, anchor, retryKey } = request
  const title = request.title ?? filename
  const support = shareSupport()

  if (support === 'shell') {
    const data = await (await request.blob).arrayBuffer()
    return shareThroughShell({ title, files: [{ filename, data }], anchor })
  }

  if (support === 'web') {
    const key = retryKey ? `blob:${retryKey}` : null
    return shareThroughBrowser(key, title, async () => toFile(await request.blob, filename, mimeType))
  }

  throw new ShareUnavailableError()
}

/** Forget remembered answers and any waiting file. For tests. */
export function resetShareState(): void {
  clearPrepared()
  fileSupportCache.clear()
}
