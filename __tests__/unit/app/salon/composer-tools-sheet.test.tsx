/**
 * The composer's Tools sheet (workspace-navigation spec §5.5, "Composer"): in
 * a narrow chat one Tools button opens the gutter tools, the "speaking as"
 * portrait and the toolbar in a sheet portalled to <body>. It closes on
 * Escape and when a tool is chosen, and stands down while its workspace tab
 * is hidden (the workspace keeps hidden tabs mounted), coming back with it.
 */
import ComposerToolsSheet from '@/app/salon/[id]/components/ComposerToolsSheet'
import { WorkspaceTabVisibilityProvider } from '@/components/workspace/workspace-tab-context'

import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

function Sheet({ onTool }: { onTool: () => void }) {
  return (
    <ComposerToolsSheet>
      {(close) => (
        <button
          type="button"
          onClick={() => {
            close()
            onTool()
          }}
        >
          Insert announcement
        </button>
      )}
    </ComposerToolsSheet>
  )
}

describe('ComposerToolsSheet', () => {
  it('opens the tools in a dialog on <body>, and closes as one is chosen', async () => {
    const onTool = jest.fn()
    const { container } = render(<div className="qt-chat-composer"><Sheet onTool={onTool} /></div>)
    const button = within(container).getByRole('button', { name: 'Tools' })
    expect(button).toHaveClass('qt-narrow-composer-tools-button')
    expect(button).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(button)

    const sheet = await screen.findByRole('dialog', { name: 'Tools' })
    expect(sheet).toHaveClass('qt-narrow-composer-tools-sheet')
    expect(container.contains(sheet)).toBe(false)
    expect(button).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(within(sheet).getByRole('button', { name: 'Insert announcement' }))

    expect(onTool).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull())
    expect(button).toHaveAttribute('aria-expanded', 'false')
  })

  it('closes on Escape', async () => {
    const { container } = render(<Sheet onTool={jest.fn()} />)
    fireEvent.click(within(container).getByRole('button', { name: 'Tools' }))
    const sheet = await screen.findByRole('dialog', { name: 'Tools' })

    fireEvent.keyDown(sheet, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull())
  })

  it('stands down while its tab is hidden and comes back with it', async () => {
    function InTab({ visible }: { visible: boolean }) {
      return (
        <WorkspaceTabVisibilityProvider visible={visible}>
          <Sheet onTool={jest.fn()} />
        </WorkspaceTabVisibilityProvider>
      )
    }
    const { container, rerender } = render(<InTab visible />)
    fireEvent.click(within(container).getByRole('button', { name: 'Tools' }))
    await screen.findByRole('dialog', { name: 'Tools' })

    act(() => rerender(<InTab visible={false} />))
    expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull()

    act(() => rerender(<InTab visible />))
    expect(await screen.findByRole('dialog', { name: 'Tools' }, { timeout: 4000 })).toBeInTheDocument()
  })
})
