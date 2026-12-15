/**
 * The composer's place in an autonomous room (#670): the room's run controls,
 * Inform, an announcement, a standalone image, Edit Enclave, and taking over
 * a character.
 */

import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  AutonomousRoomComposerNotice,
  describeRunStateMessage,
  type AutonomousRoomComposerNoticeProps,
} from '@/app/salon/[id]/components/AutonomousRoomComposerNotice'

const seats = [
  { id: 'p1', name: 'Captain Ostrander' },
  { id: 'p2', name: 'Mrs. Pennyfeather' },
]

function renderNotice(overrides: Partial<AutonomousRoomComposerNoticeProps> = {}) {
  const props: AutonomousRoomComposerNoticeProps = {
    runState: 'idle',
    onRunAction: jest.fn(),
    llmSeats: seats,
    onTakeOver: jest.fn(),
    onInform: jest.fn(),
    onInsertAnnouncement: jest.fn(),
    onGenerateImage: jest.fn(),
    onEditRoom: jest.fn(),
    ...overrides,
  }
  render(<AutonomousRoomComposerNotice {...props} />)
  return props
}

describe('AutonomousRoomComposerNotice', () => {
  it.each([
    ['idle', 'Start', 'start'],
    ['running', 'Pause', 'pause'],
    ['paused', 'Resume', 'resume'],
    ['stopped', 'Start', 'start'],
    ['budgetExhausted', 'Start', 'start'],
  ] as const)('in the %s state the first run button is %s', (runState, label, verb) => {
    const props = renderNotice({ runState })
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(props.onRunAction).toHaveBeenCalledWith(verb)
  })

  it('offers no start in the error state, and shows the reason', () => {
    renderNotice({ runState: 'error', runStateMessage: 'turn_error:the provider timed out' })
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    expect(screen.getByText('A turn went awry: the provider timed out')).toBeInTheDocument()
  })

  it('stops a running room', () => {
    const props = renderNotice({ runState: 'running' })
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(props.onRunAction).toHaveBeenCalledWith('stop')
  })

  it('disables Stop in a stopped room', () => {
    renderNotice({ runState: 'stopped' })
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled()
  })

  it('waits on a run action in flight', () => {
    renderNotice({ runState: 'running', runBusy: true })
    expect(screen.getByRole('button', { name: 'Pause' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled()
  })

  it('opens Inform, an announcement, an image and Edit Enclave', () => {
    const props = renderNotice()
    fireEvent.click(screen.getByRole('button', { name: 'Inform the cast' }))
    fireEvent.click(screen.getByRole('button', { name: 'Insert announcement' }))
    fireEvent.click(screen.getByRole('button', { name: 'Generate image' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit Enclave' }))
    expect(props.onInform).toHaveBeenCalledTimes(1)
    expect(props.onInsertAnnouncement).toHaveBeenCalledTimes(1)
    expect(props.onGenerateImage).toHaveBeenCalledTimes(1)
    expect(props.onEditRoom).toHaveBeenCalledTimes(1)
  })

  it('takes over the character chosen, the first by default', () => {
    const props = renderNotice()
    fireEvent.click(screen.getByRole('button', { name: 'Take over a character' }))
    expect(props.onTakeOver).toHaveBeenLastCalledWith('p1')
    fireEvent.change(screen.getByLabelText('Character to take over'), { target: { value: 'p2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Take over a character' }))
    expect(props.onTakeOver).toHaveBeenLastCalledWith('p2')
  })

  it('holds the posting actions while something generates, but not the run controls', () => {
    renderNotice({ runState: 'running', disabled: true })
    expect(screen.getByRole('button', { name: 'Inform the cast' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Take over a character' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled()
  })

  it('has no message box', () => {
    renderNotice()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})

describe('describeRunStateMessage', () => {
  it.each([
    [null, null],
    ['budget:turns', 'The run has spoken its allotted number of turns.'],
    ['budget:tokens_user_daily', 'Your daily token budget is spent; the room waits for tomorrow.'],
    ['manual:stopped', 'Stopped by your hand.'],
    ['restart:interrupted', 'Quilltap was shut down mid-run; the room was paused where it stood.'],
    ['no_eligible_speaker:all_absent', 'Nobody was fit to take the next turn (all_absent).'],
    ['turn_failed:boom', 'A turn went awry: boom'],
    ['something:new', 'something:new'],
    ['budget:unheard_of', 'budget:unheard_of'],
  ])('puts %p in words', (code, words) => {
    expect(describeRunStateMessage(code)).toBe(words)
  })
})
