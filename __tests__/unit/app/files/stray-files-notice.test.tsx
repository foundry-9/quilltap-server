/**
 * StrayFilesNotice — the Files page's word about loose files in `files/`.
 * Silent when there are none; files them or discards them (after a
 * confirmation that names what would be lost for good) when there are.
 */
import React from 'react'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { StrayFilesNotice } from '@/app/files/StrayFilesNotice'

const mockApiFetch = jest.fn()
const mockConfirm = jest.fn()
const mockSuccess = jest.fn()
const mockError = jest.fn()

jest.mock('@/lib/query/fetcher', () => ({
  ...jest.requireActual('@/lib/query/fetcher'),
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}))
jest.mock('@/lib/alert', () => ({ showConfirmation: (...args: unknown[]) => mockConfirm(...args) }))
jest.mock('@/lib/toast', () => ({
  showSuccessToast: (...args: unknown[]) => mockSuccess(...args),
  showErrorToast: (...args: unknown[]) => mockError(...args),
}))

const survey = (over: Record<string, number | boolean> = {}) => ({
  strayCount: 3, duplicateCount: 1, uniqueCount: 2, totalSize: 3072, uniqueSize: 2048, waitingForStartupFiling: false, ...over,
})
const outcome = (over: Record<string, unknown> = {}) => ({
  ...survey(), mode: 'file', filed: 2, discarded: 1, errors: [], ...over,
})

function routeFetch(surveyValue: unknown, settleValue: unknown = outcome()) {
  mockApiFetch.mockImplementation(async (url: string) => (url.includes('settle-stray-files') ? settleValue : surveyValue))
}

beforeEach(() => jest.clearAllMocks())

describe('StrayFilesNotice', () => {
  it('renders nothing when there are no strays', async () => {
    routeFetch(survey({ strayCount: 0, duplicateCount: 0, uniqueCount: 0 }))
    const { container } = renderWithQuery(<StrayFilesNotice />)
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled())
    expect(container.querySelector('[data-testid="stray-files-notice"]')).toBeNull()
  })

  it('renders nothing while the start-up filing has not finished', async () => {
    routeFetch(survey({
      strayCount: 0, duplicateCount: 0, uniqueCount: 0, totalSize: 0, uniqueSize: 0, waitingForStartupFiling: true,
    }))
    const { container } = renderWithQuery(<StrayFilesNotice />)
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled())
    expect(container.querySelector('[data-testid="stray-files-notice"]')).toBeNull()
  })

  it('describes the strays, copies and unique files', async () => {
    routeFetch(survey())
    renderWithQuery(<StrayFilesNotice />)
    const notice = await screen.findByTestId('stray-files-notice')
    expect(notice).toHaveTextContent('3 stray files')
    expect(notice).toHaveTextContent('One is a copy')
    expect(notice).toHaveTextContent('2 exist nowhere else')
  })

  it('files them and reports what was settled', async () => {
    routeFetch(survey())
    renderWithQuery(<StrayFilesNotice />)
    fireEvent.click(await screen.findByRole('button', { name: 'File them' }))
    await waitFor(() => expect(mockSuccess).toHaveBeenCalledWith('Strays settled: 2 files filed under recovered/, 1 file discarded.'))
    const settleCall = mockApiFetch.mock.calls.find(([url]) => String(url).includes('settle-stray-files'))!
    expect(JSON.parse(settleCall[1].body)).toEqual({ mode: 'file' })
  })

  it('asks before discarding and names what would be lost for good', async () => {
    routeFetch(survey(), outcome({ mode: 'discard', filed: 0, discarded: 3 }))
    mockConfirm.mockResolvedValue(true)
    renderWithQuery(<StrayFilesNotice />)
    fireEvent.click(await screen.findByRole('button', { name: 'Discard them' }))
    await waitFor(() => expect(mockSuccess).toHaveBeenCalledWith('Strays settled: 3 files discarded.'))
    expect(mockConfirm.mock.calls[0][0]).toMatchObject({ confirmLabel: 'Discard files', tone: 'danger' })
    expect(mockConfirm.mock.calls[0][0].body).toMatch(/^Discard 3 stray files\? 2 files \(.+\) exist nowhere else/)
  })

  it('does nothing when the discard is declined', async () => {
    routeFetch(survey())
    mockConfirm.mockResolvedValue(false)
    renderWithQuery(<StrayFilesNotice />)
    fireEvent.click(await screen.findByRole('button', { name: 'Discard them' }))
    await waitFor(() => expect(mockConfirm).toHaveBeenCalled())
    expect(mockApiFetch.mock.calls.some(([url]) => String(url).includes('settle-stray-files'))).toBe(false)
  })

  it('reports files that would not settle as an error', async () => {
    routeFetch(survey(), outcome({ errors: ['a', 'b'] }))
    renderWithQuery(<StrayFilesNotice />)
    fireEvent.click(await screen.findByRole('button', { name: 'File them' }))
    await waitFor(() => expect(mockError).toHaveBeenCalledWith(expect.stringMatching(/^2 stray files would not be settled/)))
    expect(mockSuccess).not.toHaveBeenCalled()
  })
})
