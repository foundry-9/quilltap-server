import { render, screen, fireEvent } from '@testing-library/react'
import React, { useState } from 'react'
import JsonSchemaForm from '@/components/chat/JsonSchemaForm'
import type { ToolFormChoices } from '@/lib/tools/operator-form/types'

function Harness({
  schema,
  onState,
  choices,
  pendingChoices,
  labels,
}: {
  schema: any
  onState: (s: { values: Record<string, unknown>; valid: boolean }) => void
  choices?: ToolFormChoices
  pendingChoices?: ReadonlySet<string>
  labels?: Record<string, string>
}) {
  const [values, setValues] = useState<Record<string, unknown>>({})
  const [valid, setValid] = useState(false)
  onState({ values, valid })
  return (
    <JsonSchemaForm
      schema={schema}
      values={values}
      onChange={setValues}
      onValidChange={setValid}
      choices={choices}
      pendingChoices={pendingChoices}
      labels={labels}
    />
  )
}

describe('JsonSchemaForm', () => {
  it('treats a required boolean with no default as false, not missing (#289)', () => {
    let state: any
    render(
      <Harness
        schema={{ type: 'object', properties: { flag: { type: 'boolean' } }, required: ['flag'] }}
        onState={s => { state = s }}
      />,
    )
    expect(state.valid).toBe(true)
    expect(state.values).toEqual({ flag: false })
  })

  it('reports invalid while an object field holds unparseable JSON (#289)', () => {
    let state: any
    render(
      <Harness
        schema={{ type: 'object', properties: { data: { type: 'object' } }, required: ['data'] }}
        onState={s => { state = s }}
      />,
    )
    const box = screen.getByPlaceholderText('Enter valid JSON...')
    fireEvent.change(box, { target: { value: '{' } })
    expect(state.valid).toBe(false)
    fireEvent.change(box, { target: { value: '{"a":1}' } })
    expect(state.valid).toBe(true)
    expect(state.values.data).toEqual({ a: 1 })
  })

  it('draws a field the server sent choices for as a list to pick from, under its plainer name', () => {
    let state: any
    render(
      <Harness
        schema={{
          type: 'object',
          properties: { ref: { type: 'string', minLength: 1 }, to: { type: 'string', minLength: 1 } },
          required: ['ref', 'to'],
        }}
        choices={{
          ref: { options: [{ value: 'lantern', label: 'lantern', detail: 'not carried' }], allowCustom: false },
          to: { options: [{ value: 'Marcus', label: 'Marcus' }, { value: 'Oldwyn', label: 'Oldwyn' }], allowCustom: false },
        }}
        labels={{ ref: 'Object', to: 'Give to' }}
        onState={s => { state = s }}
      />,
    )
    expect(state.valid).toBe(false)
    fireEvent.change(screen.getByLabelText(/^Object/), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText(/^Give to/), { target: { value: '1' } })
    expect(state.values).toEqual({ ref: 'lantern', to: 'Oldwyn' })
    expect(state.valid).toBe(true)
    // The parameter's own name stays on show beside the plainer one.
    expect(screen.getByText('ref')).toBeInTheDocument()
  })

  it('says a list is on its way rather than posing as a text box', () => {
    render(
      <Harness
        schema={{ type: 'object', properties: { ref: { type: 'string' } }, required: ['ref'] }}
        pendingChoices={new Set(['ref'])}
        onState={() => {}}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Gathering the choices…')
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('fills the rest of the form from a choice that carries it', () => {
    let state: any
    render(
      <Harness
        schema={{
          type: 'object',
          properties: { id: { type: 'string' }, content: { type: 'string' }, keywords: { type: 'array', items: { type: 'string' } } },
          required: ['id', 'content', 'keywords'],
        }}
        choices={{
          id: {
            options: [{ value: 'm1', label: 'A memory', fill: { content: 'What happened.', keywords: ['archive'] } }],
            allowCustom: true,
          },
        }}
        onState={s => { state = s }}
      />,
    )
    fireEvent.click(screen.getByRole('radio', { name: /A memory/ }))
    expect(state.values).toEqual({ id: 'm1', content: 'What happened.', keywords: ['archive'] })
    expect(state.valid).toBe(true)
  })

  it('takes a list of plain values as chips, not JSON', () => {
    let state: any
    render(
      <Harness
        schema={{ type: 'object', properties: { tags: { type: 'array', items: { type: 'string' } } } }}
        onState={s => { state = s }}
      />,
    )
    const box = screen.getByLabelText(/^Tags/)
    fireEvent.change(box, { target: { value: 'night' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.change(box, { target: { value: 'rain' } })
    fireEvent.keyDown(box, { key: ',' })
    expect(state.values.tags).toEqual(['night', 'rain'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove night' }))
    expect(state.values.tags).toEqual(['rain'])
  })

  it('takes a list of objects as rows, each field picking from its own list', () => {
    let state: any
    render(
      <Harness
        schema={{
          type: 'object',
          properties: {
            operations: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                properties: { item_id: { type: 'string' }, mode: { type: 'string', enum: ['wear', 'replace'] } },
              },
            },
          },
          required: ['operations'],
        }}
        choices={{ 'operations[].item_id': { options: [{ value: 'coat-1', label: 'Greatcoat' }], allowCustom: false } }}
        labels={{ 'operations[].item_id': 'Wardrobe item' }}
        onState={s => { state = s }}
      />,
    )
    // One row to begin with; an empty row is not yet an operation.
    expect(state.values.operations).toEqual([{}])
    expect(state.valid).toBe(false)
    fireEvent.change(screen.getByRole('combobox', { name: 'Wardrobe item' }), { target: { value: '0' } })
    expect(state.values.operations).toEqual([{ item_id: 'coat-1' }])
    expect(state.valid).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '+ Add another' }))
    expect(state.values.operations).toHaveLength(2)
  })

  it('keeps "not set" as an answer for an optional yes/no', () => {
    let state: any
    render(
      <Harness
        schema={{ type: 'object', properties: { equipped: { type: 'boolean' } } }}
        onState={s => { state = s }}
      />,
    )
    const select = screen.getByLabelText(/^Equipped/)
    expect(state.values).toEqual({})
    fireEvent.change(select, { target: { value: 'false' } })
    expect(state.values).toEqual({ equipped: false })
    fireEvent.change(select, { target: { value: '' } })
    expect(state.values).toEqual({})
  })

  it('reads an anyOf of a number or a named kind as a choice of shape', () => {
    let state: any
    render(
      <Harness
        schema={{
          type: 'object',
          properties: { type: { anyOf: [{ type: 'integer', minimum: 2 }, { type: 'string', enum: ['flip_coin', 'spin_the_bottle'] }] } },
          required: ['type'],
        }}
        onState={s => { state = s }}
      />,
    )
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '20' } })
    expect(state.values).toEqual({ type: 20 })
    fireEvent.click(screen.getByRole('radio', { name: 'flip_coin / spin_the_bottle' }))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'flip_coin' } })
    expect(state.values).toEqual({ type: 'flip_coin' })
  })
})
