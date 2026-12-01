/**
 * ChoiceField — a Run Tool parameter chosen from a list: a select for a short
 * closed list, a filtered list of radios or checkboxes otherwise, and a typed
 * value where the field allows one.
 */

import React, { useState } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { ChoiceField } from '@/components/chat/run-tool/ChoiceField'
import type { ToolFieldChoices } from '@/lib/tools/operator-form/types'

function Harness(props: { choices: ToolFieldChoices; multiple?: boolean; clearable?: boolean; maxItems?: number; onValue: (v: unknown) => void }) {
  const [value, setValue] = useState<unknown>(undefined)
  return (
    <ChoiceField
      id="field"
      label="Object"
      choices={props.choices}
      multiple={props.multiple}
      clearable={props.clearable}
      maxItems={props.maxItems}
      value={value}
      onChange={(v) => {
        setValue(v)
        props.onValue(v)
      }}
    />
  )
}

const closedList = (n: number): ToolFieldChoices => ({
  options: Array.from({ length: n }, (_, i) => ({ value: `v${i}`, label: `Thing ${i}`, detail: i === 0 ? 'carried now' : undefined })),
  allowCustom: false,
})

describe('ChoiceField', () => {
  it('draws a short closed list as a select and sends the value, not the label', () => {
    const onValue = jest.fn()
    render(<Harness choices={closedList(3)} onValue={onValue} />)
    const select = screen.getByRole('combobox')
    expect(screen.getByRole('option', { name: 'Thing 0 — carried now' })).toBeInTheDocument()
    fireEvent.change(select, { target: { value: '1' } })
    expect(onValue).toHaveBeenLastCalledWith('v1')
    fireEvent.change(select, { target: { value: '' } })
    expect(onValue).toHaveBeenLastCalledWith(undefined)
  })

  it('keeps a numeric value a number', () => {
    const onValue = jest.fn()
    render(<Harness choices={{ options: [{ value: 3, label: 'Outfit 3' }], allowCustom: false }} onValue={onValue} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '0' } })
    expect(onValue).toHaveBeenLastCalledWith(3)
  })

  it('draws a long list as a filtered radio list', () => {
    const onValue = jest.fn()
    render(<Harness choices={closedList(20)} onValue={onValue} />)
    expect(screen.getAllByRole('radio')).toHaveLength(20)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'thing 17' } })
    expect(screen.getAllByRole('radio')).toHaveLength(1)
    fireEvent.click(screen.getByRole('radio'))
    expect(onValue).toHaveBeenLastCalledWith('v17')
  })

  it('chooses several with checkboxes, and stops at the most allowed', () => {
    const onValue = jest.fn()
    render(<Harness choices={closedList(3)} multiple maxItems={2} onValue={onValue} />)
    const boxes = screen.getAllByRole('checkbox')
    fireEvent.click(boxes[0])
    fireEvent.click(boxes[2])
    expect(onValue).toHaveBeenLastCalledWith(['v0', 'v2'])
    expect(screen.getAllByRole('checkbox')[1]).toBeDisabled()
    fireEvent.click(screen.getAllByRole('checkbox')[0])
    expect(onValue).toHaveBeenLastCalledWith(['v2'])
  })

  it('offers what was typed as a value of its own where the field allows it', () => {
    const onValue = jest.fn()
    render(<Harness choices={{ options: [{ value: 'Notes/a.md', label: 'Notes/a.md' }], allowCustom: true }} onValue={onValue} />)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Notes/new.md' } })
    fireEvent.click(screen.getByLabelText(/Use/))
    expect(onValue).toHaveBeenLastCalledWith('Notes/new.md')
    // It stays on show as the chosen value.
    expect(screen.getByText('(typed)')).toBeInTheDocument()
  })

  it('never offers a typed value on a closed list', () => {
    render(<Harness choices={closedList(20)} onValue={jest.fn()} />)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nonesuch' } })
    expect(screen.queryByLabelText(/Use/)).toBeNull()
    expect(screen.getByText('Nothing on the list matches.')).toBeInTheDocument()
  })

  it('says why an empty list is empty', () => {
    render(<Harness choices={{ options: [], allowCustom: false, emptyNote: 'The postbox is empty.' }} onValue={jest.fn()} />)
    expect(screen.getByText('The postbox is empty.')).toBeInTheDocument()
  })

  it('offers "none" for an optional single choice in a list', () => {
    const onValue = jest.fn()
    render(<Harness choices={closedList(20)} clearable onValue={onValue} />)
    fireEvent.click(screen.getAllByRole('radio')[3])
    fireEvent.click(screen.getByLabelText('— none —'))
    expect(onValue).toHaveBeenLastCalledWith(undefined)
  })
})
