/**
 * @jest-environment jsdom
 *
 * `insertAtCursor` (`lib/ui/image-generation/requests`).
 */

import { insertAtCursor } from '@/lib/ui/image-generation/requests'

describe('insertAtCursor', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('replaces the selection with {{text}} and puts the caret after it', () => {
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    textarea.value = 'a portrait of X at dusk'
    textarea.setSelectionRange(14, 15)

    const next = insertAtCursor(textarea, 'me')
    expect(next).toBe('a portrait of {{me}} at dusk')

    textarea.value = next
    jest.runAllTimers()
    expect(textarea.selectionStart).toBe(20)
    expect(textarea.selectionEnd).toBe(20)
    textarea.remove()
  })
})
