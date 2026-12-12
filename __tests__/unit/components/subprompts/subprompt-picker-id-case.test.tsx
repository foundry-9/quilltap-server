/**
 * #589 — the Subprompt picker compares ids the way the server does: without
 * regard to letter case. A stored id that differs from the file's id only in
 * case still reaches the model, so the picker shows it ticked, not struck
 * through as missing.
 */

import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { SubpromptPicker } from '@/components/subprompts/SubpromptPicker'

jest.mock('@/components/subprompts/useCharacterSubprompts', () => ({
  useCharacterSubprompts: () => ({
    subprompts: [
      { id: 'Terse', path: 'Subprompts/Terse.md', title: 'Terse', content: 'Keep it short.', updatedAt: '2026-01-01T00:00:00Z' },
      { id: 'riddles', path: 'Subprompts/riddles.md', title: 'Riddles', content: 'Answer in riddles.', updatedAt: '2026-01-01T00:00:00Z' },
    ],
    isLoading: false,
  }),
}))

jest.mock('@/components/subprompts/SubpromptEditorModal', () => ({
  SubpromptEditorModal: () => null,
}))

describe('SubpromptPicker: ids match case-insensitively (#589)', () => {
  it('shows a case-differing stored id as ticked, not missing', () => {
    render(<SubpromptPicker characterId="c1" selectedIds={['terse']} onChange={jest.fn()} defaultOpen />)

    expect(screen.getByRole('checkbox', { name: 'Subprompt Terse' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Subprompt Riddles' })).not.toBeChecked()
    expect(screen.queryByRole('checkbox', { name: /Missing subprompt/ })).toBeNull()
    expect(screen.getByRole('button', { name: /1 of 2 in play/ })).toBeInTheDocument()
  })

  it('unticking removes the stored id whatever its case', () => {
    const onChange = jest.fn()
    render(<SubpromptPicker characterId="c1" selectedIds={['terse', 'riddles']} onChange={onChange} defaultOpen />)

    fireEvent.click(screen.getByRole('checkbox', { name: 'Subprompt Terse' }))
    expect(onChange).toHaveBeenCalledWith(['riddles'])
  })

  it('still lists an id that matches no file as missing', () => {
    render(<SubpromptPicker characterId="c1" selectedIds={['gone']} onChange={jest.fn()} defaultOpen />)
    expect(screen.getByRole('checkbox', { name: 'Missing subprompt gone' })).toBeChecked()
  })
})
