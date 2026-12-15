'use client'

/**
 * `GlyphEditor` — the one control for editing a thing's glyph, on every
 * surface that has one (tags, groups, projects, Atlas entries, Inventory
 * objects):
 *
 *   - **Emoji** — an `EmojiField`, so `:shortcode:` entry works here as in
 *     the composer.
 *   - **SVG** — a monospace box to paste into, and a **Choose file…** button
 *     that reads a `.svg` in the browser into the box. Nothing is uploaded and
 *     no file record is made; a file over the cap is refused unread.
 *   - **Preview** — drawn by `<Glyph>` at the surface's size, with a line
 *     saying whether the SVG follows the text colour or keeps its own.
 *   - **Size meter**, **Clear**, and a hint that the emoji is still what a
 *     text-only place uses.
 *
 * Controlled: the surface holds both values. The emoji reaches `onChange` when
 * the field commits (blur, or Enter); the SVG on every edit, with `final` set
 * when the edit is a finished one (the box loses focus, a file is chosen, or
 * Clear) — a surface that saves each field as it goes waits for that, a form
 * with a Save button ignores it. The server sanitises on save; the surface
 * passes the cleaned markup back in as `svg`, and a refused one's message as
 * `svgError`.
 *
 * @module components/ui/glyph-editor
 */

import { useId, useRef, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'

import { EmojiField } from '@/components/ui/emoji-field'
import { Glyph, glyphDrawMode, type GlyphSize } from '@/components/ui/glyph'
import { glyphSvgBytes } from '@/lib/glyph/svg'
import { ApiFetchError } from '@/lib/query/fetcher'
import { errorSentence } from '@/lib/api/contract/errors'
import { GLYPH_SVG_MAX_BYTES } from '@/lib/schemas/glyph.types'

export interface GlyphEditorValue {
  emoji: string
  svg: string
}

export interface GlyphEditorProps {
  emoji: string
  svg: string
  /** A field changed. `final` is true for a finished edit (see the module note). */
  onChange: (patch: Partial<GlyphEditorValue>, info: { final: boolean }) => void
  disabled?: boolean
  /** A header action beside the Emoji label (the Inventory's Inherit toggle). */
  emojiHeader?: ReactNode
  /** A header action beside the SVG label. */
  svgHeader?: ReactNode
  /** Draw a field faded: it shows a value inherited from elsewhere. */
  emojiDimmed?: boolean
  svgDimmed?: boolean
  /** The server's refusal of the SVG, shown under the box. */
  svgError?: string | null
  /** The size the surface draws the glyph at, for the preview. */
  previewSize?: Exclude<GlyphSize, 'inherit'>
  emojiPlaceholder?: string
}

/**
 * The server's refusal of a glyph SVG (a 400 with `INVALID_SVG` in
 * `details.code`), as the sentence to show under the box; null for any other
 * error. Reads both an item family's request error (which carries `code`) and
 * a plain `apiFetch` failure.
 */
export function glyphSvgRefusal(error: unknown): string | null {
  if (error instanceof ApiFetchError) {
    const info = error.info as { details?: { code?: unknown } } | undefined
    return info?.details?.code === 'INVALID_SVG' ? errorSentence(error.info) ?? 'That SVG would not do.' : null
  }
  if (error instanceof Error && (error as Error & { code?: unknown }).code === 'INVALID_SVG') return error.message
  return null
}

/** True when the box holds something worth previewing (the server decides the rest). */
function looksLikeSvg(svg: string): boolean {
  return /^<svg[\s>/]/i.test(svg.trim())
}

/** A chosen file's text, read in the browser; nothing is uploaded. */
function readAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsText(file)
  })
}

const KB = (bytes: number) => (bytes / 1024).toFixed(1)

export function GlyphEditor({
  emoji,
  svg,
  onChange,
  disabled = false,
  emojiHeader,
  svgHeader,
  emojiDimmed = false,
  svgDimmed = false,
  svgError,
  previewSize = 'md',
  emojiPlaceholder,
}: Readonly<GlyphEditorProps>) {
  const id = useId()
  const fileRef = useRef<HTMLInputElement>(null)
  const [fileError, setFileError] = useState<string | null>(null)

  const bytes = glyphSvgBytes(svg)
  const over = bytes > GLYPH_SVG_MAX_BYTES
  const previewSvg = looksLikeSvg(svg) && !over ? svg : null
  const mode = glyphDrawMode(previewSvg, emoji)
  const error = fileError ?? svgError ?? null

  const chooseFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (file.size > GLYPH_SVG_MAX_BYTES) {
      setFileError(`That file is ${KB(file.size)} KB; an SVG glyph may be at most ${GLYPH_SVG_MAX_BYTES / 1024} KB.`)
      return
    }
    setFileError(null)
    let text: string
    try {
      text = await readAsText(file)
    } catch {
      setFileError('That file could not be read.')
      return
    }
    onChange({ svg: text }, { final: true })
  }

  return (
    <div className="space-y-3" data-testid="glyph-editor">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label className="text-sm qt-text" htmlFor={`${id}-emoji`}>Emoji</label>
          {emojiHeader}
        </div>
        <EmojiField
          id={`${id}-emoji`}
          value={emoji}
          placeholder={emojiPlaceholder}
          disabled={disabled}
          className={`qt-input qt-input-sm w-full ${emojiDimmed ? 'opacity-60' : ''}`}
          onCommit={(next) => onChange({ emoji: next ?? '' }, { final: true })}
        />
        <p className="qt-text-xs qt-text-secondary">
          Type <code>:</code> and a name — <code>:lantern</code> — to summon one from the catalogue.
        </p>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label className="text-sm qt-text" htmlFor={`${id}-svg`}>SVG</label>
          {svgHeader}
        </div>
        <textarea
          id={`${id}-svg`}
          rows={4}
          className={`qt-textarea w-full font-mono text-xs ${svgDimmed ? 'opacity-60' : ''}`}
          value={svg}
          placeholder="<svg viewBox='0 0 24 24'>…</svg>"
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-svg-error` : undefined}
          onChange={(e) => {
            setFileError(null)
            onChange({ svg: e.target.value }, { final: false })
          }}
          onBlur={(e) => onChange({ svg: e.target.value }, { final: true })}
        />
        {error && (
          <p id={`${id}-svg-error`} className="qt-text-xs qt-text-destructive" role="alert">
            {error}
          </p>
        )}
        {previewSvg && (
          <p className="qt-text-xs qt-text-secondary" data-testid="glyph-editor-mode">
            {mode === 'mask'
              ? 'Drawn in the text colour, like a well-mannered line of ink.'
              : 'Drawn in its own colours.'}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center justify-center w-12 h-12 rounded border qt-border-default qt-bg-muted qt-text"
            data-testid="glyph-editor-preview"
          >
            <Glyph svg={previewSvg} emoji={emoji} size={previewSize} />
          </span>
          <span
            className={`qt-text-xs ${over ? 'qt-text-destructive' : 'qt-text-secondary'}`}
            data-testid="glyph-editor-meter"
          >
            {KB(bytes)} / {GLYPH_SVG_MAX_BYTES / 1024} KB
          </span>
          <input
            ref={fileRef}
            type="file"
            accept=".svg,image/svg+xml"
            className="hidden"
            onChange={(e) => void chooseFile(e)}
            data-testid="glyph-editor-file"
            tabIndex={-1}
            aria-hidden="true"
          />
          <button
            type="button"
            className="qt-button-secondary qt-button-sm"
            onClick={() => fileRef.current?.click()}
            disabled={disabled}
          >
            Choose file…
          </button>
          <button
            type="button"
            className="qt-button-secondary qt-button-sm"
            onClick={() => {
              setFileError(null)
              onChange({ svg: '' }, { final: true })
            }}
            disabled={disabled || svg.length === 0}
          >
            Clear
          </button>
        </div>
        <p className="qt-text-xs qt-text-secondary">
          The SVG is shown wherever a picture can be drawn; the emoji stands in wherever only a line of text will do.
          Up to {GLYPH_SVG_MAX_BYTES / 1024} KB; scripts, styles and outside links are struck off on saving.
        </p>
      </div>
    </div>
  )
}

export default GlyphEditor
