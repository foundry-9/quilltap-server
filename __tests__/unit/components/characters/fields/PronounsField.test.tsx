/**
 * Tests for PronounsField — the pronoun picker shared by a character's Facts
 * block and the disguise editor.
 *
 *  - Choosing *Custom* while a preset is selected opens the three free fields,
 *    seeded from the preset's parts, and the select stays on *Custom*.
 *  - Choosing a preset commits it at once and closes the free fields.
 *  - A value no preset matches shows as *Custom* on its own.
 */

import { describe, it, expect } from '@jest/globals'
import { render, screen, fireEvent } from '@testing-library/react'
import React, { useState } from 'react'
import { PronounsField } from '@/components/characters/fields/PronounsField'
import type { Pronouns } from '@/components/characters/fields/types'

function Harness({ initial, onCommit }: { initial: Pronouns | null; onCommit?: () => void }) {
  const [value, setValue] = useState<Pronouns | null>(initial)
  return (
    <PronounsField
      id="pronouns"
      description="How they are spoken of."
      pronouns={{ value, onChange: setValue, onCommit }}
    />
  )
}

const SHE = { subject: 'she', object: 'her', possessive: 'her' }

describe('PronounsField', () => {
  it('opens the custom fields over a preset, seeded from its parts', () => {
    render(<Harness initial={SHE} />)
    const select = screen.getByLabelText('Pronouns') as HTMLSelectElement
    expect(select.value).toBe('She/Her/Her')
    expect(screen.queryByLabelText('Subject')).toBeNull()

    fireEvent.change(select, { target: { value: 'Custom' } })

    expect(select.value).toBe('Custom')
    expect((screen.getByLabelText('Subject') as HTMLInputElement).value).toBe('she')
    expect((screen.getByLabelText('Object') as HTMLInputElement).value).toBe('her')
    expect((screen.getByLabelText('Possessive') as HTMLInputElement).value).toBe('her')

    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'xe' } })
    expect((screen.getByLabelText('Subject') as HTMLInputElement).value).toBe('xe')
    expect(select.value).toBe('Custom')
  })

  it('commits a preset at once and closes the custom fields', () => {
    const onCommit = jest.fn()
    render(<Harness initial={SHE} onCommit={onCommit} />)
    const select = screen.getByLabelText('Pronouns') as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'Custom' } })
    expect(onCommit).not.toHaveBeenCalled()

    fireEvent.change(select, { target: { value: 'He/Him/His' } })
    expect(select.value).toBe('He/Him/His')
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText('Subject')).toBeNull()
  })

  it('shows a value no preset matches as Custom', () => {
    render(<Harness initial={{ subject: 'ze', object: 'zir', possessive: 'zir' }} />)
    expect((screen.getByLabelText('Pronouns') as HTMLSelectElement).value).toBe('Custom')
    expect((screen.getByLabelText('Subject') as HTMLInputElement).value).toBe('ze')
  })

  it('opens empty custom fields from Not set', () => {
    render(<Harness initial={null} />)
    fireEvent.change(screen.getByLabelText('Pronouns'), { target: { value: 'Custom' } })
    expect((screen.getByLabelText('Subject') as HTMLInputElement).value).toBe('')
  })
})
