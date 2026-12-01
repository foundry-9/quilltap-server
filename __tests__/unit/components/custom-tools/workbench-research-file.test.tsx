/**
 * Pascal's Workbench — the researched consult and the `file` effect.
 *
 * The research choice under the Consult toggle (and the instance reach's
 * plain warning), the filing's fields in the Side effects card, and the
 * proving bench's account of a filing, a researched answer, a consult nothing
 * read, and a live trial of a researched tool.
 */

import { screen, fireEvent, render, within } from '@testing-library/react'
import React from 'react'
import BuilderForm from '@/components/custom-tools/BuilderForm'
import SideEffectsSection from '@/components/custom-tools/SideEffectsSection'
import ProvingBench from '@/components/custom-tools/ProvingBench'
import { draftFromDefinition, validateDraft, type ToolDraft } from '@/lib/pascal/tool-draft'
import { renderWithQuery } from '../../../helpers/renderWithQuery'

const LLM = { prompt: 'Who signed the charter?', errorMessage: 'The archive is shut.' }

function load(document: Record<string, unknown>): ToolDraft {
  const draft = draftFromDefinition({
    name: 'archive_query',
    description: 'Ask the archive.',
    outcomes: [{ when: true, message: 'The archive says: {{llm}}', state: 'info' }],
    ...document,
  })
  if (!draft) throw new Error('fixture failed to load')
  return draft
}

const FILING = { store: 'project', folder: 'Archive Answers', title: 'The charter', content: '{{llm}}' }

describe('BuilderForm — research', () => {
  it('offers the three reaches only while the consult is on', () => {
    const { unmount } = render(<BuilderForm draft={load({ llm: LLM })} issues={[]} onChange={() => {}} />)
    const group = screen.getByRole('radiogroup', { name: 'Research' })
    expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual([
      'No research',
      'This chat’s stores',
      'The whole instance',
    ])
    expect(within(group).getByRole('radio', { name: 'No research' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText(/nothing but the prompt to go on/)).toBeInTheDocument()
    unmount()

    render(<BuilderForm draft={load({})} issues={[]} onChange={() => {}} />)
    expect(screen.queryByRole('radiogroup', { name: 'Research' })).toBeNull()
  })

  it('writes the chosen reach to the draft', () => {
    const onChange = jest.fn()
    render(<BuilderForm draft={load({ llm: LLM })} issues={[]} onChange={onChange} />)
    fireEvent.click(screen.getByRole('radio', { name: 'This chat’s stores' }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ llmResearch: 'chat' }))
  })

  it('warns plainly on the instance reach, and only there', () => {
    const { unmount } = render(
      <BuilderForm draft={load({ llm: { ...LLM, research: 'chat' } })} issues={[]} onChange={() => {}} />
    )
    expect(screen.getByText(/the character who ran the tool can already read/)).toBeInTheDocument()
    expect(screen.getByText(/Brahma inline model/)).toBeInTheDocument()
    expect(screen.queryByRole('note')).toBeNull()
    unmount()

    render(<BuilderForm draft={load({ llm: { ...LLM, research: 'instance' } })} issues={[]} onChange={() => {}} />)
    const warning = screen.getByRole('note')
    expect(warning.textContent).toMatch(/^Warning: the answer may draw on anything in this instance/)
    expect(warning.textContent).toMatch(/posted into the scene/)
  })
})

describe('SideEffectsSection — a filing', () => {
  it('offers the file kind and renders its fields', () => {
    const draft = load({ llm: LLM, effects: [{ file: FILING }] })
    renderWithQuery(<SideEffectsSection draft={draft} issues={[]} onChange={() => {}} />)
    const kind = screen.getByLabelText('Effect kind') as HTMLSelectElement
    expect(kind.value).toBe('file')
    expect(Array.from(kind.options).map((o) => o.value)).toContain('file')
    expect(screen.getByLabelText('Store')).toHaveValue('project')
    expect(screen.getByLabelText('Folder')).toHaveValue('Archive Answers')
    expect(screen.getByLabelText('Title')).toHaveValue('The charter')
    expect(screen.getByLabelText('Content')).toHaveValue('{{llm}}')
    expect(screen.getByText(/The folder is written literally/)).toBeInTheDocument()
  })

  it('edits each field into the draft', () => {
    const draft = load({ llm: LLM, effects: [{ file: FILING }] })
    const onChange = jest.fn()
    renderWithQuery(<SideEffectsSection draft={draft} issues={[]} onChange={onChange} />)

    fireEvent.change(screen.getByLabelText('Store'), { target: { value: 'general' } })
    expect(onChange.mock.calls.at(-1)?.[0].effects[0].file.store).toBe('general')
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: 'Records' } })
    expect(onChange.mock.calls.at(-1)?.[0].effects[0].file.folder).toBe('Records')
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'On {{params.q}}' } })
    expect(onChange.mock.calls.at(-1)?.[0].effects[0].file.title).toBe('On {{params.q}}')
    fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'Found: {{llm}}' } })
    expect(onChange.mock.calls.at(-1)?.[0].effects[0].file.content).toBe('Found: {{llm}}')
  })

  it('switches a new effect to a filing with the project store', () => {
    const draft = load({ llm: LLM, effects: [{ log: 'noted' }] })
    const onChange = jest.fn()
    renderWithQuery(<SideEffectsSection draft={draft} issues={[]} onChange={onChange} />)
    fireEvent.change(screen.getByLabelText('Effect kind'), { target: { value: 'file' } })
    const effect = onChange.mock.calls.at(-1)?.[0].effects[0]
    expect(effect.kind).toBe('file')
    expect(effect.file.store).toBe('project')
  })

  it('marks the folder and shows its issue', () => {
    const draft = load({ llm: LLM, effects: [{ file: FILING }] })
    draft.effects[0].file.folder = '../Archive'
    renderWithQuery(<SideEffectsSection draft={draft} issues={validateDraft(draft)} onChange={() => {}} />)
    expect(screen.getByLabelText('Folder').className).toContain('qt-input-error')
    expect(screen.getByLabelText('Title').className).not.toContain('qt-input-error')
    expect(screen.getByText('the folder may not contain a "." or ".." segment')).toBeInTheDocument()
  })
})

describe('ProvingBench — filings and researched consults', () => {
  function previewReply(extra: Record<string, unknown>) {
    return jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        tool: 'archive_query',
        params: {},
        rollForm: 'range',
        raw: 0.5,
        value: 0.5,
        state: 'info',
        outcomeIndex: 0,
        message: 'The archive says: Meridian.',
        diceBreakdown: '',
        visibility: 'public',
        ...extra,
      }),
    } as unknown as Response)
  }

  it('shows a filing it would make, and a researched answer’s reach and calls', async () => {
    const fetchSpy = previewReply({
      llm: { ok: true, output: 'Meridian', prompt: LLM.prompt, research: { reach: 'instance', toolsExecuted: 3 } },
      effects: [{ index: 0, file: { store: 'project', folder: 'Archive Answers', title: 'The charter', content: 'Meridian' } }],
    })
    try {
      renderWithQuery(<ProvingBench draft={load({ llm: { ...LLM, research: 'instance' }, effects: [{ file: FILING }] })} valid />)
      fireEvent.click(screen.getByRole('button', { name: /Roll/ }))
      const filed = await screen.findByText(/file into the project \/ Archive Answers/, undefined, { timeout: 4000 })
      expect(filed.textContent).toContain('"The charter"')
      expect(filed.textContent).toContain('(would file)')
      expect(screen.getByText(/consult answered · researched across the instance, 3 tool calls/)).toBeInTheDocument()
      expect(screen.getByText('The bench computes effects; it never applies them.')).toBeInTheDocument()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('says when the consult was not posed', async () => {
    const fetchSpy = previewReply({ llmSkipped: true })
    try {
      renderWithQuery(<ProvingBench draft={load({ llm: LLM })} valid />)
      fireEvent.click(screen.getByRole('button', { name: /Roll/ }))
      expect(
        await screen.findByText(/consult not posed: nothing in this outcome reads its answer/, undefined, { timeout: 4000 })
      ).toBeInTheDocument()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('notes what a live trial of a researched tool cannot read', () => {
    const { unmount } = renderWithQuery(<ProvingBench draft={load({ llm: { ...LLM, research: 'chat' } })} valid />)
    fireEvent.click(screen.getByRole('radio', { name: 'Ask it live' }))
    expect(screen.getByText(/has no conversation for the researcher to read/).textContent).toMatch(
      /character in the chair/
    )
    // A researched trial is paid for on the Brahma inline model, not the cheap one.
    expect(screen.getByText(/one real consult on the Brahma inline model/)).toBeInTheDocument()
    expect(screen.queryByText(/cheap-model machinery/)).toBeNull()
    unmount()

    renderWithQuery(<ProvingBench draft={load({ llm: LLM })} valid />)
    fireEvent.click(screen.getByRole('radio', { name: 'Ask it live' }))
    expect(screen.queryByText(/has no conversation for the researcher to read/)).toBeNull()
    expect(screen.getByText(/one real consult through the cheap-model machinery/)).toBeInTheDocument()
  })
})
