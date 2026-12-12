/**
 * CollapsibleCard open state across re-renders (#462): a card forced open by a
 * deep link must still collapse, and a body that refreshes (a poll, a loading
 * flip, new data) must never reset what the reader chose.
 *
 * S13.P6: `helpSlug` draws a help button beside the toggle, never inside it,
 * that opens the card's help page and leaves the card as it was.
 */

import React, { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { CollapsibleCard } from '@/components/ui/CollapsibleCard'
import { useHelpChatOptional } from '@/components/providers/help-chat-provider'

jest.mock('@/components/ui/icon', () => ({
  Icon: ({ name }: { name: string }) => <span data-icon={name} />,
}))
jest.mock('@/components/providers/help-chat-provider', () => ({ useHelpChatOptional: jest.fn() }))

const mockOpenHelpTopic = jest.fn()

/** A body that flips through loading → data, as a polled TanStack query does. */
function PolledBody({ loading, rooms }: { loading: boolean; rooms: string[] }) {
  if (loading) return <div>Loading autonomous rooms…</div>
  return (
    <ul>
      {rooms.map((r) => (
        <li key={r}>{r}</li>
      ))}
    </ul>
  )
}

/** The settings page's shape: open state held above the card, keyed by card id. */
function ControlledHost({ forceOpen, loading, rooms }: { forceOpen: boolean; loading: boolean; rooms: string[] }) {
  const [open, setOpen] = useState(forceOpen)
  return (
    <CollapsibleCard
      title="Autonomous Rooms"
      sectionId="autonomous-rooms"
      forceOpen={forceOpen}
      isOpen={open}
      onOpenChange={setOpen}
    >
      <PolledBody loading={loading} rooms={rooms} />
    </CollapsibleCard>
  )
}

function headerButton(): HTMLElement {
  return screen.getByRole('button', { name: /Autonomous Rooms/ })
}

describe('CollapsibleCard', () => {
  let rafSpy: jest.SpyInstance

  beforeEach(() => {
    mockOpenHelpTopic.mockReset()
    jest.mocked(useHelpChatOptional).mockReturnValue({
      openHelpTopic: mockOpenHelpTopic,
    } as unknown as ReturnType<typeof useHelpChatOptional>)
    Element.prototype.scrollIntoView = jest.fn()
    rafSpy = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      cb(0)
      return 0
    })
  })

  afterEach(() => {
    rafSpy.mockRestore()
  })

  describe.each([
    ['controlled, forced open by a deep link', true],
    ['controlled, opened by the reader', false],
  ])('%s', (_label, forceOpen) => {
    it('collapses and stays in the chosen state while the body refreshes', () => {
      const { rerender } = render(<ControlledHost forceOpen={forceOpen} loading={false} rooms={['A']} />)
      if (!forceOpen) fireEvent.click(headerButton())
      expect(headerButton()).toHaveAttribute('aria-expanded', 'true')

      // A refresh while open: loading flip, then new data.
      rerender(<ControlledHost forceOpen={forceOpen} loading={true} rooms={['A']} />)
      rerender(<ControlledHost forceOpen={forceOpen} loading={false} rooms={['A', 'B']} />)
      expect(headerButton()).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByText('B')).toBeInTheDocument()

      fireEvent.click(headerButton())
      expect(headerButton()).toHaveAttribute('aria-expanded', 'false')

      // Refreshes while collapsed must not re-open it.
      rerender(<ControlledHost forceOpen={forceOpen} loading={true} rooms={['A', 'B']} />)
      rerender(<ControlledHost forceOpen={forceOpen} loading={false} rooms={['A', 'B', 'C']} />)
      expect(headerButton()).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText('C')).toBeNull()

      fireEvent.click(headerButton())
      expect(headerButton()).toHaveAttribute('aria-expanded', 'true')
      fireEvent.click(headerButton())
      expect(headerButton()).toHaveAttribute('aria-expanded', 'false')
    })
  })

  it('uncontrolled: a forced-open card collapses and survives body refreshes', () => {
    const view = (loading: boolean, rooms: string[]) => (
      <CollapsibleCard title="Scheduled Autonomous Rooms" forceOpen>
        <PolledBody loading={loading} rooms={rooms} />
      </CollapsibleCard>
    )
    const { rerender } = render(view(false, ['A']))
    const btn = () => screen.getByRole('button', { name: /Scheduled Autonomous Rooms/ })
    expect(btn()).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(btn())
    expect(btn()).toHaveAttribute('aria-expanded', 'false')
    rerender(view(true, ['A']))
    rerender(view(false, ['A', 'B']))
    expect(btn()).toHaveAttribute('aria-expanded', 'false')
  })

  it('re-opens and scrolls again when forceOpen turns off and back on', () => {
    const scroll = jest.fn()
    Element.prototype.scrollIntoView = scroll
    const { rerender } = render(<ControlledHost forceOpen loading={false} rooms={[]} />)
    expect(scroll).toHaveBeenCalledTimes(1)
    fireEvent.click(headerButton())
    expect(headerButton()).toHaveAttribute('aria-expanded', 'false')
    rerender(<ControlledHost forceOpen={false} loading={false} rooms={[]} />)
    act(() => {
      rerender(<ControlledHost forceOpen loading={false} rooms={[]} />)
    })
    expect(headerButton()).toHaveAttribute('aria-expanded', 'true')
    expect(scroll).toHaveBeenCalledTimes(2)
  })

  describe('help button', () => {
    it('sits beside the toggle and opens the card\'s help page without toggling it', () => {
      render(
        <CollapsibleCard title="API Keys" helpSlug="api-keys-settings">
          <p>Key list</p>
        </CollapsibleCard>,
      )
      const toggle = screen.getByRole('button', { name: /^API Keys/ })
      const help = screen.getByRole('button', { name: 'Help: API Keys' })
      expect(toggle).not.toContainElement(help)
      expect(help).toHaveClass('qt-button-icon', 'qt-button-ghost')
      expect(help.querySelector('[data-icon="help"]')).not.toBeNull()

      fireEvent.click(help)
      expect(mockOpenHelpTopic).toHaveBeenCalledWith('api-keys-settings')
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText('Key list')).toBeNull()
    })

    it('does not toggle a controlled card either', () => {
      const onOpenChange = jest.fn()
      render(
        <CollapsibleCard title="Themes" helpSlug="themes" isOpen onOpenChange={onOpenChange}>
          <p>Theme list</p>
        </CollapsibleCard>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Help: Themes' }))
      expect(mockOpenHelpTopic).toHaveBeenCalledWith('themes')
      expect(onOpenChange).not.toHaveBeenCalled()
    })

    it('is not drawn without a help page', () => {
      render(<CollapsibleCard title="Plain"><p>Body</p></CollapsibleCard>)
      expect(screen.getAllByRole('button')).toHaveLength(1)
    })
  })
})
