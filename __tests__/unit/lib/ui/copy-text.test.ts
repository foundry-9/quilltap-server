/**
 * @jest-environment jsdom
 */

/** Copying text: the clipboard, else a hidden text box, else a plain no. */

import { copyText } from '@/lib/ui/copy-text'

const writeText = jest.fn()
const execCommand = jest.fn()

beforeEach(() => {
  writeText.mockReset()
  execCommand.mockReset()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })
})

it('writes to the clipboard', async () => {
  writeText.mockResolvedValue(undefined)
  await expect(copyText('a kettle')).resolves.toBe(true)
  expect(writeText).toHaveBeenCalledWith('a kettle')
  expect(execCommand).not.toHaveBeenCalled()
})

it('copies from a text box when the clipboard is refused, and takes the box away', async () => {
  writeText.mockRejectedValue(new Error('denied'))
  let copied = ''
  execCommand.mockImplementation(() => {
    copied = document.querySelector('textarea')!.value
    return true
  })
  await expect(copyText('a kettle')).resolves.toBe(true)
  expect(execCommand).toHaveBeenCalledWith('copy')
  expect(copied).toBe('a kettle')
  expect(document.querySelector('textarea')).toBeNull()
})

it('says no when neither way copies', async () => {
  writeText.mockRejectedValue(new Error('denied'))
  execCommand.mockReturnValue(false)
  await expect(copyText('a kettle')).resolves.toBe(false)

  const logged = jest.spyOn(console, 'error').mockImplementation(() => {})
  execCommand.mockImplementation(() => {
    throw new Error('no such command')
  })
  await expect(copyText('a kettle')).resolves.toBe(false)
  expect(logged).toHaveBeenCalledWith('Failed to copy to clipboard', { error: 'no such command' })
  logged.mockRestore()
})
