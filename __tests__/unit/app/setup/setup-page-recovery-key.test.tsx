/**
 * The first-run key screen: Save your recovery key (S13.P10).
 *
 * The key below is invented for the test; it is not from any instance.
 */

import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import SetupPage from '@/app/setup/page'
import { FIRST_RUN_STEP_COUNT } from '@/components/setup-wizard/FirstRunStep'
import { RECOVERY_KEY_FILE_NAME, recoveryKeyFileText } from '@/components/setup-wizard/recovery-key-file'

// A stable router, as Next's is: checkState depends on it.
jest.mock('next/navigation', () => {
  const router = { push: jest.fn() }
  return { useRouter: () => router }
})

const INVENTED_KEY = 'TESTKEY0nly+Invented/ForTheRecoveryScreen0000='

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}

/** /setup answers needs-setup, then the setup call returns the invented key. */
function mockSetupFetch(requiresRestart = false) {
  const fetchMock = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ state: 'needs-setup' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ pepper: INVENTED_KEY, requiresRestart }) })
  global.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

async function reachKeyScreen(requiresRestart = false) {
  const fetchMock = mockSetupFetch(requiresRestart)
  render(<SetupPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Set Up without Passphrase' }))
  await screen.findByRole('heading', { name: 'Save your recovery key' }, { timeout: 4000 })
  return fetchMock
}

describe('SetupPage recovery key screen', () => {
  const originalFetch = global.fetch
  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const originalExecCommand = document.execCommand

  afterEach(() => {
    global.fetch = originalFetch
    URL.createObjectURL = originalCreateObjectURL
    URL.revokeObjectURL = originalRevokeObjectURL
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
    else delete (navigator as unknown as { clipboard?: unknown }).clipboard
    document.execCommand = originalExecCommand
    jest.restoreAllMocks()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('heads the screen, counts step 1 of 3 and shows the key', async () => {
    await reachKeyScreen()
    expect(FIRST_RUN_STEP_COUNT).toBe(3)
    expect(screen.getByText('Step 1 of 3')).toBeTruthy()
    expect(screen.getByText(INVENTED_KEY)).toBeTruthy()
    expect(screen.queryByText('Setup Complete')).toBeNull()
  })

  it('keeps Continue to Quilltap disabled until I\'ve saved it is ticked', async () => {
    await reachKeyScreen()
    const cont = screen.getByRole('button', { name: 'Continue to Quilltap' }) as HTMLButtonElement
    expect(cont.disabled).toBe(true)
    const box = screen.getByRole('checkbox', { name: "I've saved it" }) as HTMLInputElement
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    expect(cont.disabled).toBe(false)
    fireEvent.click(box)
    expect(cont.disabled).toBe(true)
  })

  it('in the restart case offers Continue Anyway behind the same box', async () => {
    await reachKeyScreen(true)
    expect(screen.getByText('One last formality: please restart Quilltap.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Continue to Quilltap' })).toBeNull()
    const cont = screen.getByRole('button', { name: 'Continue Anyway' }) as HTMLButtonElement
    expect(cont.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: "I've saved it" }))
    expect(cont.disabled).toBe(false)
  })

  it('downloads a text file built in the browser, with no request and nothing stored', async () => {
    const fetchMock = await reachKeyScreen()
    const fetchesBefore = fetchMock.mock.calls.length
    const blobs: Blob[] = []
    URL.createObjectURL = jest.fn((blob: Blob) => {
      blobs.push(blob)
      return 'blob:invented'
    }) as unknown as typeof URL.createObjectURL
    URL.revokeObjectURL = jest.fn()
    const names: string[] = []
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Download as file' }))

    await waitFor(() => expect(names).toEqual([RECOVERY_KEY_FILE_NAME]), { timeout: 4000 })
    expect(RECOVERY_KEY_FILE_NAME).toBe('quilltap-recovery-key.txt')
    expect(blobs).toHaveLength(1)
    expect(blobs[0].type).toMatch(/^text\/plain/)
    const text = await readBlob(blobs[0])
    expect(text.split('\n')).toContain(INVENTED_KEY)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:invented')
    expect(fetchMock.mock.calls.length).toBe(fetchesBefore)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('puts the key in no attribute', async () => {
    await reachKeyScreen()
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.value).not.toContain(INVENTED_KEY)
      }
    }
    expect(document.title).not.toContain(INVENTED_KEY)
  })

  it('keeps the environment variable behind a closed Details disclosure', async () => {
    await reachKeyScreen()
    const details = screen.getByRole('button', { name: 'Details' })
    expect(details.getAttribute('aria-expanded')).toBe('false')
    const region = document.getElementById(details.getAttribute('aria-controls') ?? '')
    expect(region).not.toBeNull()
    expect(region!.hidden).toBe(true)
    expect(within(region!).getByText('ENCRYPTION_MASTER_PEPPER')).toBeTruthy()
    fireEvent.click(details)
    expect(details.getAttribute('aria-expanded')).toBe('true')
    expect(region!.hidden).toBe(false)
  })

  it('copies through the clipboard', async () => {
    await reachKeyScreen()
    const writeText = jest.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await screen.findByRole('button', { name: 'Copied!' }, { timeout: 4000 })
    expect(writeText).toHaveBeenCalledWith(INVENTED_KEY)
  })

  it('says to select by hand or download when no clipboard will take it', async () => {
    await reachKeyScreen()
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    document.execCommand = jest.fn().mockReturnValue(false)
    jest.spyOn(console, 'error').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await screen.findByText(/Select the key above by hand, or download it as a file/, {}, { timeout: 4000 })).toBeTruthy()
    // The key is still on screen, and Download is still there.
    expect(screen.getByText(INVENTED_KEY)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Download as file' })).toBeTruthy()
  })
})

describe('recoveryKeyFileText', () => {
  it('names the file, the date, what it recovers and the key, and nothing else', () => {
    const text = recoveryKeyFileText(INVENTED_KEY, new Date('2026-03-04T12:00:00Z'))
    const lines = text.split('\n')
    expect(lines[0]).toBe('Quilltap recovery key, created 2026-03-04.')
    expect(lines[1]).toContain('quilltap.dbkey')
    expect(lines[2]).toBe('')
    expect(lines[3]).toBe(INVENTED_KEY)
    expect(text.endsWith('\n')).toBe(true)
    expect(lines).toHaveLength(5)
  })
})
