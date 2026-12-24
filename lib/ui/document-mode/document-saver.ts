/**
 * The per-document save machine behind Document Mode
 * (`web/src/app/surfaces/document/chat-documents.ts`) and the workspace's
 * standalone document tab.
 *
 * It holds the pane's live text and the text last written to the store, the
 * "absorb Lexical's first re-serialization" flag, the 30-second autosave
 * timer and the save in flight, and runs the one save loop both surfaces
 * share: one save per document at a time (a second call joins it); text typed
 * while a write is out is written by the same run before it resolves (#174);
 * a 409 over a text that really changed stops all saving until the person
 * chooses between the two versions ({@link DocumentSaver.resolveConflict}); a
 * refusal resolves `false` so a close or rename can refuse to go over it
 * (#175). The transport (which route, which body) and what the screen shows
 * are the caller's, through {@link DocumentSaverOptions}.
 *
 * Every saver holding unwritten text is flushed when the page is hidden
 * (`visibilitychange` to `hidden`) or torn down (`pagehide`): closing a tab or
 * window does not reliably blur the editor first, and a phone may discard a
 * hidden page with no blur at all (#709). Those writes ask the transport for
 * `keepalive` so the request outlives the page.
 *
 * Plain TypeScript, no framework: a caller keeps one instance per open
 * document.
 *
 * @module lib/ui/document-mode/document-saver
 */

import { documentEditorKind } from './editor-kind'
import { errorSentence } from '@/lib/api/contract/errors'
import { conflictCopyPath, type ConflictChoice } from './document-conflict'

/** How long a pane waits after the last keystroke before writing. */
export const AUTOSAVE_DEBOUNCE_MS = 30000

/**
 * Whether the first change after loading `content` is Lexical's normalised
 * re-serialization (adopted as the baseline) rather than an edit. Only the
 * Markdown editor re-serializes, and empty content has nothing to
 * re-serialize — a flag left waiting would swallow the first real edit as the
 * "saved" baseline, showing Saved without ever writing.
 */
export function absorbsFirstChange(filePath: string, content: string): boolean {
  return documentEditorKind(filePath, 0) === 'markdown' && content !== ''
}

/**
 * The browser's cap on the bodies of `keepalive` requests in flight (64 KiB),
 * less some room for anything else the page has sent that way.
 */
export const KEEPALIVE_BODY_LIMIT = 60 * 1024

/**
 * Whether a request body is small enough to send with `keepalive`. A larger
 * one makes `fetch` reject outright, so it goes as an ordinary request, which
 * the browser still usually completes for a hidden page.
 */
export function keepaliveFits(body: string): boolean {
  return new TextEncoder().encode(body).length <= KEEPALIVE_BODY_LIMIT
}

/** What one write came back as. */
export type DocumentWriteOutcome<Saved> =
  | { kind: 'saved'; data: Saved }
  | { kind: 'conflict' }
  | { kind: 'refused'; status: number; body: string }

/** Read a `write-document` answer: 409 is a conflict, any other non-2xx a refusal. */
export async function documentWriteOutcome<Saved>(res: Response): Promise<DocumentWriteOutcome<Saved>> {
  if (res.status === 409) return { kind: 'conflict' }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    return { kind: 'refused', status: res.status, body }
  }
  return { kind: 'saved', data: (await res.json()) as Saved }
}

/**
 * The server's sentence for a refused write: the JSON body's `errorSentence`
 * (`message`, else `error`), else `fallback`. Never the raw body, which may be HTML or empty.
 */
export function refusalMessage(body: string, fallback: string): string {
  try {
    const sentence = errorSentence(JSON.parse(body))
    if (sentence) return sentence
  } catch {
    // not JSON; fall through
  }
  return fallback
}

/** The stored copy as re-read after a conflict. */
export interface ReloadedDocument {
  content?: string
  mtime?: number
}

export interface DocumentSaverOptions<Doc extends { filePath: string; mtime?: number }, Saved extends { mtime?: number }> {
  /** Prefix for the save loop's log lines, e.g. `[DocumentMode]`. */
  logPrefix: string
  /** The document as it stands, or null when it is no longer open. Read once at the start of a save. */
  current: () => Doc | null
  /**
   * Write `content`; `saved` is the text last written, for a diff.
   * `keepalive`: the page is being hidden or closed, so send the request with
   * `keepalive` when its body fits ({@link keepaliveFits}).
   * `copyPath`: make a new file there, in the same store, instead of writing the
   * document (`createOnly`): a name anything holds must come back a conflict.
   */
  write: (doc: Doc, args: { content: string; saved: string; mtime: number | undefined; keepalive: boolean; copyPath?: string }) => Promise<DocumentWriteOutcome<Saved>>
  /** Re-read the stored copy after a conflict. Throw, or resolve null, when it cannot be read. */
  read: (doc: Doc) => Promise<ReloadedDocument | null>
  setSaving: (saving: boolean) => void
  /** A write landed. `stillDirty`: text typed since is still unwritten. */
  onSaved: (content: string, data: Saved, stillDirty: boolean) => void
  /**
   * The stored copy, re-read after a conflict. `hadLocalEdits` false: nothing
   * unwritten stands in its way, so adopt it (the caller resets this saver).
   * True: keep the pane's text and take only the new `mtime`.
   */
  onConflict: (doc: Doc, latest: ReloadedDocument, hadLocalEdits: boolean) => void
  /** Saving has stopped until the person chooses a version (true), or has been freed again (false). */
  setConflict: (inConflict: boolean) => void
  /** The person kept both versions: theirs is now filed at `copyPath`. */
  onCopied: (copyPath: string, data: Saved) => void
  /**
   * A write was refused (any non-409 error, `status` 0 when the request itself
   * failed). The edits are still only in the pane; show the user why.
   */
  onRefused?: (doc: Doc, refusal: { status: number; body: string }) => void
}

/** What a content change amounted to. */
export type DocumentChange = 'absorbed' | 'clean' | 'dirty'

/**
 * Where a pane's change came from. `'editor'` (the default) may be the rich
 * editor re-serializing what it was just given; `'source'` is text the user
 * typed into a raw surface (Markdown's Source view), which re-serializes
 * nothing and so is never absorbed (#307).
 */
export type DocumentChangeOrigin = 'editor' | 'source'

// ---- Page-hide flush -------------------------------------------------------

/** Savers holding unwritten text. */
const dirtySavers = new Set<{ flush(): void }>()
let pageHiding = false
let pageListenersInstalled = false

function flushDirtySavers(): void {
  if (dirtySavers.size === 0) return
  console.debug('[DocumentSaver] Page hidden; flushing unsaved documents', { count: dirtySavers.size })
  for (const saver of Array.from(dirtySavers)) saver.flush()
}

function installPageListeners(): void {
  if (pageListenersInstalled || typeof window === 'undefined' || typeof document === 'undefined') return
  pageListenersInstalled = true
  document.addEventListener('visibilitychange', () => {
    pageHiding = document.visibilityState === 'hidden'
    if (pageHiding) flushDirtySavers()
  })
  window.addEventListener('pagehide', () => {
    pageHiding = true
    flushDirtySavers()
  })
  window.addEventListener('pageshow', () => {
    pageHiding = document.visibilityState === 'hidden'
  })
}

export class DocumentSaver<Doc extends { filePath: string; mtime?: number }, Saved extends { mtime?: number }> {
  private content = ''
  private saved = ''
  /** The file's own bytes as last read or written here; `saved` may be the editor's respelling of them. */
  private stored = ''
  private conflicted = false
  /** The version the conflict was found over, or null when it could not be read. */
  private theirs: { content: string; mtime: number | undefined } | null = null
  private absorbNext = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlight: Promise<boolean> | null = null

  private options: () => DocumentSaverOptions<Doc, Saved>

  /**
   * `options` is read at the moment of use, so its callbacks may change
   * between renders; or hand them over later with {@link configure}.
   */
  constructor(options?: () => DocumentSaverOptions<Doc, Saved>) {
    this.options = options ?? (() => {
      throw new Error('DocumentSaver used before it was configured')
    })
  }

  /** Replace the options (a component's latest callbacks). */
  configure(options: DocumentSaverOptions<Doc, Saved>): void {
    this.options = () => options
  }

  /** Adopt `content` as both the pane's text and the stored copy. */
  reset(content: string, absorbNext: boolean): void {
    this.content = content
    this.saved = content
    this.stored = content
    this.absorbNext = absorbNext
    this.theirs = null
    dirtySavers.delete(this)
    this.markConflict(false)
  }

  /** Whether the file was changed elsewhere and the person has yet to choose a version. Nothing is written meanwhile. */
  get inConflict(): boolean {
    return this.conflicted
  }

  private markConflict(conflicted: boolean): void {
    if (conflicted === this.conflicted) return
    this.conflicted = conflicted
    this.options().setConflict(conflicted)
  }

  /** The text last written to the store (the diff and changed-line baseline). */
  get savedContent(): string {
    return this.saved
  }

  /** Whether the pane holds text that has not been written to the store. */
  hasUnsavedEdits(): boolean {
    return this.content !== this.saved
  }

  /** The pane's text changed. A real edit (re)starts the autosave. */
  change(content: string, origin: DocumentChangeOrigin = 'editor'): DocumentChange {
    this.content = content
    // Only the rich editor re-serializes on load; a raw-text change is always
    // the user's own, so the waiting flag is dropped rather than spent on it.
    if (origin === 'source') this.absorbNext = false
    if (this.absorbNext) {
      this.absorbNext = false
      this.saved = content
      return 'absorbed'
    }
    if (content === this.saved) {
      dirtySavers.delete(this)
      return 'clean'
    }
    installPageListeners()
    dirtySavers.add(this)
    this.cancelAutosave()
    if (this.conflicted) return 'dirty'
    this.timer = setTimeout(() => {
      void this.save()
    }, AUTOSAVE_DEBOUNCE_MS)
    return 'dirty'
  }

  cancelAutosave(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** Write now if anything is unwritten (the pane lost focus). */
  flush(): void {
    this.cancelAutosave()
    if (this.hasUnsavedEdits()) void this.save()
  }

  /** Stop the autosave; the document is closing. */
  dispose(): void {
    this.cancelAutosave()
    dirtySavers.delete(this)
  }

  /**
   * Write the unsaved text. Resolves `true` when nothing unsaved remains,
   * `false` when a write was refused (a 409 or any error) and the edits are
   * still only in the pane. In a conflict it writes nothing.
   */
  save(): Promise<boolean> {
    if (this.inFlight) return this.inFlight
    if (this.conflicted) return Promise.resolve(!this.hasUnsavedEdits())
    return this.track(this.runSave())
  }

  /**
   * Settle a conflict as the person chose. `mine` writes the pane's text over
   * the version they were told of, whatever that text is, the one the pane
   * opened with included (a version newer still is a new conflict);
   * `theirs` adopts the stored text; `both` files the pane's text as a new
   * copy beside the document, then adopts the stored text. Resolves `false`
   * when that did not come off, with the pane's text and the question both
   * still standing.
   */
  resolveConflict(choice: ConflictChoice): Promise<boolean> {
    if (!this.conflicted || this.inFlight) return Promise.resolve(false)
    return this.track(choice === 'mine' ? this.replaceTheirs() : this.takeStored(choice === 'both'))
  }

  private track(run: Promise<boolean>): Promise<boolean> {
    this.inFlight = run
    void run.finally(() => {
      if (this.inFlight === run) this.inFlight = null
    })
    return run
  }

  private async replaceTheirs(): Promise<boolean> {
    const options = this.options()
    const doc = options.current()
    if (!doc) return false
    const before = { saved: this.saved, stored: this.stored }
    if (!this.theirs) {
      const latest = await options.read(doc).catch(() => null)
      if (!latest) {
        options.onRefused?.(doc, { status: 0, body: '' })
        return false
      }
      this.theirs = { content: latest.content ?? '', mtime: latest.mtime }
    }
    const theirs = this.theirs
    // Their text is what the file holds, so it is what this write is measured
    // against: whether there is anything to write, and the diff the Librarian
    // announces.
    this.saved = this.stored = theirs.content
    this.markConflict(false)
    if (!this.hasUnsavedEdits()) {
      options.onSaved(this.content, { mtime: theirs.mtime } as Saved, false)
      return true
    }
    const settled = await this.runSave(theirs.mtime)
    if (!settled && this.saved === theirs.content) {
      // Nothing landed: the question stands, over the pane as it was.
      this.saved = before.saved
      this.stored = before.stored
      this.markConflict(true)
    }
    return settled
  }

  private async takeStored(keepCopy: boolean): Promise<boolean> {
    const options = this.options()
    const doc = options.current()
    if (!doc) return false
    options.setSaving(true)
    try {
      const content = this.content
      if (keepCopy && !(await this.writeCopy(options, doc, content))) return false
      const latest = await options.read(doc)
      // Typed since the copy was filed: that is in neither version yet.
      if (!latest || (keepCopy && this.content !== content)) return false
      // The pane's text is given up here, so the host finds nothing unwritten in the way.
      this.reset(latest.content ?? '', false)
      options.onConflict(doc, latest, false)
      return true
    } catch (error) {
      console.error(`${options.logPrefix} Failed to settle a conflict`, error)
      return false
    } finally {
      options.setSaving(false)
    }
  }

  /** File `content` beside the document, under a name nothing has. */
  private async writeCopy(options: DocumentSaverOptions<Doc, Saved>, doc: Doc, content: string): Promise<boolean> {
    for (let attempt = 1; attempt <= 50; attempt++) {
      const copyPath = conflictCopyPath(doc.filePath, attempt)
      const outcome = await options.write(doc, { content, saved: this.saved, mtime: undefined, keepalive: false, copyPath })
      if (outcome.kind === 'conflict') continue
      if (outcome.kind === 'refused') {
        console.warn(`${options.logPrefix} Failed to file a copy`, { status: outcome.status, body: outcome.body })
        return false
      }
      options.onCopied(copyPath, outcome.data)
      return true
    }
    return false
  }

  /** `overMtime`: the version to write over, when it is not the document's own. */
  private async runSave(overMtime?: number): Promise<boolean> {
    const options = this.options()
    const doc = options.current()
    if (!doc || !this.hasUnsavedEdits()) return true
    let mtime = overMtime ?? doc.mtime

    options.setSaving(true)
    try {
      while (this.hasUnsavedEdits()) {
        const content = this.content
        const outcome = await options.write(doc, { content, saved: this.saved, mtime, keepalive: pageHiding })

        if (outcome.kind === 'conflict') {
          const latest = await options.read(doc).catch((reloadError: unknown) => {
            console.warn(`${options.logPrefix} Failed to reload document after save conflict`, reloadError)
            return null
          })
          if (latest?.content === content) {
            // Already there: this very write, whose answer was lost.
            this.saved = this.stored = content
            mtime = latest.mtime
            options.onSaved(content, { mtime } as Saved, this.hasUnsavedEdits())
            continue
          }
          if (latest?.content === this.stored && latest.mtime !== undefined && latest.mtime !== mtime) {
            // Only its time moved (a rename, a move): there is nobody's text to lose.
            mtime = latest.mtime
            continue
          }
          const hadLocalEdits = this.hasUnsavedEdits()
          if (latest) options.onConflict(doc, latest, hadLocalEdits)
          // Another hand (likely the LLM's) wrote the file while it was open
          // here. Neither text gives way to the other unasked.
          if (hadLocalEdits) {
            this.theirs = latest && { content: latest.content ?? '', mtime: latest.mtime }
            this.markConflict(true)
          }
          console.warn(`${options.logPrefix} Document changed on disk during save`, { filePath: doc.filePath, hadLocalEdits })
          return !hadLocalEdits
        }

        if (outcome.kind === 'refused') {
          console.warn(`${options.logPrefix} Failed to save document`, { status: outcome.status, body: outcome.body })
          options.onRefused?.(doc, { status: outcome.status, body: outcome.body })
          return false
        }

        // Record what was sent as saved — not whatever the pane holds now.
        this.saved = this.stored = content
        mtime = outcome.data.mtime
        options.onSaved(content, outcome.data, this.hasUnsavedEdits())
      }
      dirtySavers.delete(this)
      return true
    } catch (error) {
      console.error(`${options.logPrefix} Failed to save document`, error)
      options.onRefused?.(doc, { status: 0, body: '' })
      return false
    } finally {
      options.setSaving(false)
    }
  }
}
