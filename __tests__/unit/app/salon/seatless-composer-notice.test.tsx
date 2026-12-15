/**
 * The composer's place in an ordinary chat where the operator plays nobody
 * (#671): a notice offering to take over one of the AI's characters or to add
 * a character the operator plays.
 */

import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { SeatlessComposerNotice } from '@/app/salon/[id]/components/SeatlessComposerNotice'

const seats = [
  { id: 'p1', name: 'Captain Ostrander' },
  { id: 'p2', name: 'Mrs. Pennyfeather' },
]

describe('SeatlessComposerNotice', () => {
  it('takes over the character chosen, the first by default', () => {
    const onTakeOver = jest.fn()
    render(<SeatlessComposerNotice llmSeats={seats} onTakeOver={onTakeOver} onAddCharacter={jest.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Take over a character' }))
    expect(onTakeOver).toHaveBeenLastCalledWith('p1')
    fireEvent.change(screen.getByLabelText('Character to take over'), { target: { value: 'p2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Take over a character' }))
    expect(onTakeOver).toHaveBeenLastCalledWith('p2')
  })

  it('opens Add Character for a character the operator plays', () => {
    const onAddCharacter = jest.fn()
    render(<SeatlessComposerNotice llmSeats={seats} onTakeOver={jest.fn()} onAddCharacter={onAddCharacter} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a character you play' }))
    expect(onAddCharacter).toHaveBeenCalledTimes(1)
  })

  it('offers only Add when there is nobody to take over', () => {
    render(<SeatlessComposerNotice llmSeats={[]} onTakeOver={jest.fn()} onAddCharacter={jest.fn()} />)
    expect(screen.queryByRole('button', { name: 'Take over a character' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add a character you play' })).toBeInTheDocument()
  })
})
