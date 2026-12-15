/**
 * `GlyphEditor` — the shared emoji + SVG control: paste or choose a file,
 * preview through `<Glyph>`, a size meter, Clear, the per-field header slot,
 * and the server's refusal shown under the box.
 */

import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GlyphEditor, glyphSvgRefusal, type GlyphEditorValue } from '@/components/ui/glyph-editor'
import { ApiFetchError } from '@/lib/query/fetcher'
import { GLYPH_SVG_MAX_BYTES } from '@/lib/schemas/glyph.types'

const MONO = '<svg viewBox="0 0 24 24"><path d="M0 0L4 4" stroke="currentColor"/></svg>'
const COLOUR = '<svg viewBox="0 0 24 24"><circle r="4" fill="#c0ffee"/></svg>'

function Harness({
  initial = { emoji: '', svg: '' },
  onChange = jest.fn(),
  svgError,
  svgHeader,
}: {
  initial?: GlyphEditorValue
  onChange?: jest.Mock
  svgError?: string | null
  svgHeader?: React.ReactNode
}) {
  const [value, setValue] = React.useState(initial)
  return (
    <GlyphEditor
      emoji={value.emoji}
      svg={value.svg}
      svgError={svgError}
      svgHeader={svgHeader}
      onChange={(patch, info) => {
        onChange(patch, info)
        setValue((v) => ({ ...v, ...patch }))
      }}
    />
  )
}

const box = () => screen.getByLabelText('SVG') as HTMLTextAreaElement

describe('GlyphEditor', () => {
  it('a paste updates the preview, the meter and the colour note', () => {
    const onChange = jest.fn()
    render(<Harness onChange={onChange} />)
    fireEvent.change(box(), { target: { value: MONO } })
    expect(onChange).toHaveBeenLastCalledWith({ svg: MONO }, { final: false })
    expect(screen.getByTestId('glyph-editor-preview').querySelector('[data-glyph="mask"]')).not.toBeNull()
    expect(screen.getByTestId('glyph-editor-meter')).toHaveTextContent(`/ ${GLYPH_SVG_MAX_BYTES / 1024} KB`)
    expect(screen.getByTestId('glyph-editor-mode')).toHaveTextContent('text colour')

    fireEvent.change(box(), { target: { value: COLOUR } })
    expect(screen.getByTestId('glyph-editor-preview').querySelector('img')).not.toBeNull()
    expect(screen.getByTestId('glyph-editor-mode')).toHaveTextContent('its own colours')

    fireEvent.blur(box())
    expect(onChange).toHaveBeenLastCalledWith({ svg: COLOUR }, { final: true })
  })

  it('the meter turns destructive when over the cap', () => {
    render(<Harness initial={{ emoji: '', svg: `<svg>${'x'.repeat(GLYPH_SVG_MAX_BYTES)}</svg>` }} />)
    expect(screen.getByTestId('glyph-editor-meter').className).toContain('qt-text-destructive')
  })

  it('choosing a file fills the box', async () => {
    const onChange = jest.fn()
    render(<Harness onChange={onChange} />)
    const file = new File([MONO], 'lantern.svg', { type: 'image/svg+xml' })
    fireEvent.change(screen.getByTestId('glyph-editor-file'), { target: { files: [file] } })
    await waitFor(() => expect(box().value).toBe(MONO), { timeout: 4000 })
    expect(onChange).toHaveBeenLastCalledWith({ svg: MONO }, { final: true })
  })

  it('an oversize file is refused unread', async () => {
    const onChange = jest.fn()
    render(<Harness onChange={onChange} />)
    const file = new File(['x'.repeat(GLYPH_SVG_MAX_BYTES + 1)], 'huge.svg', { type: 'image/svg+xml' })
    const text = jest.spyOn(FileReader.prototype, 'readAsText')
    fireEvent.change(screen.getByTestId('glyph-editor-file'), { target: { files: [file] } })
    expect(await screen.findByRole('alert')).toHaveTextContent('at most 16 KB')
    expect(text).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
    text.mockRestore()
  })

  it('Clear empties the SVG', () => {
    const onChange = jest.fn()
    render(<Harness initial={{ emoji: '🗝️', svg: MONO }} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(onChange).toHaveBeenLastCalledWith({ svg: '' }, { final: true })
    expect(box().value).toBe('')
    // The emoji is kept under an SVG, and shows once the SVG is gone.
    expect(screen.getByTestId('glyph-editor-preview').querySelector('[data-glyph="emoji"]')?.textContent).toBe('🗝️')
  })

  it('renders the header slot', () => {
    render(<Harness svgHeader={<span data-testid="inherit-slot">Inherit</span>} />)
    expect(screen.getByTestId('inherit-slot')).toBeInTheDocument()
  })

  it("shows the server's refusal under the box", () => {
    render(<Harness svgError="An SVG glyph must start with an <svg> element" />)
    expect(screen.getByRole('alert')).toHaveTextContent('must start with an <svg> element')
  })
})

describe('glyphSvgRefusal', () => {
  it('reads an INVALID_SVG 400 from apiFetch and from an item request error', () => {
    const fetchError = new ApiFetchError('Request failed', 400, {
      error: 'An SVG glyph may be at most 16 KB',
      details: { code: 'INVALID_SVG' },
    })
    expect(glyphSvgRefusal(fetchError)).toBe('An SVG glyph may be at most 16 KB')
    const itemError = Object.assign(new Error('An SVG glyph must start with an <svg> element'), { code: 'INVALID_SVG' })
    expect(glyphSvgRefusal(itemError)).toBe('An SVG glyph must start with an <svg> element')
    expect(glyphSvgRefusal(new ApiFetchError('x', 400, { error: 'other' }))).toBeNull()
    expect(glyphSvgRefusal(new Error('nope'))).toBeNull()
  })
})
