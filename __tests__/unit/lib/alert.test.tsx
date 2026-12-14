/**
 * Unit tests for alert dialog utility
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { showAlert, showConfirmation } from '@/lib/alert'
import { createRoot } from 'react-dom/client'

// Mock react-dom/client
jest.mock('react-dom/client', () => ({
  createRoot: jest.fn(),
}))

// Create a mock for AlertDialog that we can inspect
const mockAlertDialog = jest.fn()
// When set, the mock draws this component (the real dialog) as well.
const mockAlertDialogRender: { current: React.ComponentType<any> | null } = { current: null }

// Mock the AlertDialog component
jest.mock('@/components/alert-dialog', () => ({
  AlertDialog: (props: any) => {
    mockAlertDialog(props)
    const Real = mockAlertDialogRender.current
    return Real ? require('react').createElement(Real, props) : null
  },
}))

describe('Alert Dialog Utility', () => {
  let mockRoot: any
  let mockContainer: HTMLElement
  let rootCallCount: number

  beforeEach(() => {
    rootCallCount = 0
    // Create mock root with immediate rendering
    mockRoot = {
      render: jest.fn((element) => {
        // The dialog is wrapped in the provider that says where it portals
        // (#645); extract the dialog element's props and call the mock.
        const dialog = element?.props?.value !== undefined ? element.props.children : element
        if (dialog && dialog.props) {
          mockAlertDialog(dialog.props)
        }
      }),
      unmount: jest.fn(),
    }

    // Mock createRoot to return our mock root
    ;(createRoot as jest.Mock).mockImplementation(() => {
      rootCallCount++
      return mockRoot
    })

    // Clear any previous containers
    document.body.innerHTML = ''

    // Clear mocks
    mockAlertDialog.mockClear()
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  // Helper function to extract buttons from dialog render call
  describe('showAlert', () => {
    // The dialog is a BaseModal, which draws its own backdrop, so one
    // container and one root carry the whole thing.
    it('mounts one container on the body and renders the dialog into it', () => {
      showAlert('Test message')

      expect(document.body.children.length).toBe(1)
      expect((document.body.children[0] as HTMLElement).getAttribute('role')).toBe('alert-dialog-content')
      expect(createRoot).toHaveBeenCalledTimes(1)
      expect(mockRoot.render).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['empty', ''],
      ['long', 'A'.repeat(1000)],
      ['special-character', '<script>alert("xss")</script>\n\t"quotes"'],
    ])('passes %s messages through to the dialog', (_label, message) => {
      showAlert(message)

      expect(mockRoot.render).toHaveBeenCalledTimes(1)
      expect(mockAlertDialog).toHaveBeenCalledWith(expect.objectContaining({ message }))
    })

    it('unmounts and removes its container when the dialog closes', async () => {
      const result = showAlert('Bye', ['OK'])
      const { onClose } = mockAlertDialog.mock.calls[0][0]
      onClose('OK')

      await expect(result).resolves.toBe('OK')
      expect(mockRoot.unmount).toHaveBeenCalledTimes(1)
      expect(document.body.children.length).toBe(0)
    })
  })
})

describe('showConfirmation with options', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    mockAlertDialog.mockClear()
    const actualClient = jest.requireActual('react-dom/client')
    ;(createRoot as jest.Mock).mockImplementation(actualClient.createRoot)
    mockAlertDialogRender.current = jest.requireActual('@/components/alert-dialog').AlertDialog
  })

  afterEach(() => {
    mockAlertDialogRender.current = null
    jest.clearAllMocks()
  })

  async function ask(tone?: 'danger' | 'default') {
    let result!: Promise<boolean>
    await act(async () => {
      result = showConfirmation({
        body: 'This chat and its messages go for good.',
        confirmLabel: 'Delete chat',
        tone,
      })
    })
    const dialog = await screen.findByRole('alertdialog', {}, { timeout: 4000 })
    return { result, dialog }
  }

  it('danger tone draws the verb red, Cancel beside it, and focuses Cancel', async () => {
    const { result, dialog } = await ask('danger')
    expect(dialog).toHaveAccessibleName('This chat and its messages go for good.')
    const verb = within(dialog).getByRole('button', { name: 'Delete chat' })
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' })
    expect(verb).toHaveClass('qt-button-destructive')
    expect(cancel).toHaveClass('qt-button-secondary')
    await waitFor(() => expect(cancel).toHaveFocus(), { timeout: 4000 })
    expect(within(dialog).queryByRole('button', { name: 'Confirm' })).toBeNull()

    await act(async () => {
      fireEvent.click(cancel)
    })
    await expect(result).resolves.toBe(false)
  })

  it('danger tone resolves false on Escape', async () => {
    const { result } = await ask('danger')
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' })
    })
    await expect(result).resolves.toBe(false)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('resolves true only on the verb', async () => {
    const { result, dialog } = await ask('danger')
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete chat' }))
    })
    await expect(result).resolves.toBe(true)
  })

  it('default tone names the verb but keeps it the primary colour', async () => {
    const { result, dialog } = await ask()
    const verb = within(dialog).getByRole('button', { name: 'Delete chat' })
    expect(verb).toHaveClass('qt-button-primary')
    expect(verb).not.toHaveClass('qt-button-destructive')
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    })
    await expect(result).resolves.toBe(false)
  })

  it('the string form is unchanged: Cancel and Confirm', async () => {
    let result!: Promise<boolean>
    await act(async () => {
      result = showConfirmation('Carry on?')
    })
    const dialog = await screen.findByRole('alertdialog', {}, { timeout: 4000 })
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }))
    })
    await expect(result).resolves.toBe(true)
  })
})
