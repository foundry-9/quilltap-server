/**
 * 4.16 bug hunt (character Rename/Replace through the shared doors): the
 * rename response gained `errors[]` (a memory whose new text could not be
 * embedded, a write that failed). Execute must say so instead of announcing
 * a clean success.
 */
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { RenameReplaceTab } from '@/components/characters/RenameReplaceTab'
import { showErrorToast, showSuccessToast } from '@/lib/toast'

jest.mock('@/lib/alert', () => ({ showAlert: jest.fn().mockResolvedValue('Execute') }))
jest.mock('@/lib/toast', () => ({ showErrorToast: jest.fn(), showSuccessToast: jest.fn() }))

const summary = { characterFields: 1, physicalDescriptions: 0, memories: 2, chatTitles: 0, chatMessages: 0, total: 3 }
const previewBody = { characterId: 'c1', characterName: 'Old', dryRun: true, replacements: [], summary }

function mockFetch(executeBody: Record<string, unknown>) {
  ;(global as any).fetch = jest.fn(async (_url: string, init?: { body?: string }) => {
    const dryRun = init?.body ? JSON.parse(init.body).dryRun : true
    const body = dryRun ? previewBody : executeBody
    return { ok: true, status: 200, statusText: 'OK', json: async () => body }
  })
}

async function previewAndExecute() {
  render(<RenameReplaceTab characterId="c1" characterName="Old" />)
  fireEvent.change(screen.getByPlaceholderText('Enter new name'), { target: { value: 'New' } })
  fireEvent.click(screen.getByText('Preview Changes'))
  fireEvent.click(await screen.findByText('Execute 3 Replacements'))
}

describe('RenameReplaceTab execute result', () => {
  beforeEach(() => {
    jest.mocked(showErrorToast).mockClear()
    jest.mocked(showSuccessToast).mockClear()
  })

  it('reports the errors a partly failed rename returned, not a success', async () => {
    mockFetch({ ...previewBody, dryRun: false, errors: ['One memory could not be re-embedded.'] })

    await previewAndExecute()

    await waitFor(() => expect(showErrorToast).toHaveBeenCalledTimes(1), { timeout: 4000 })
    expect(jest.mocked(showErrorToast).mock.calls[0][0]).toContain('One memory could not be re-embedded.')
    expect(showSuccessToast).not.toHaveBeenCalled()
  })

  it('announces success when the rename returned no errors', async () => {
    mockFetch({ ...previewBody, dryRun: false, errors: [] })

    await previewAndExecute()

    await waitFor(() => expect(showSuccessToast).toHaveBeenCalledWith('Successfully updated 3 occurrences!'), { timeout: 4000 })
    expect(showErrorToast).not.toHaveBeenCalled()
  })
})
