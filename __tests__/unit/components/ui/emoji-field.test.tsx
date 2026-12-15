/**
 * `EmojiField` — the plain-input adapter over the character-insertion engine.
 *
 * Runs against the REAL committed emoji dataset, served through a fetch stub
 * exactly as the browser would fetch it. The `:name` match rules themselves
 * are pinned in `lib/char-insert/__tests__`; this suite is about the wiring:
 * the menu, the closing colon, the keys that must not leak, the commit and
 * its cap.
 */

import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { EmojiField } from '@/components/ui/emoji-field'
import { BaseModal } from '@/components/ui/BaseModal'
import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import { GLYPH_EMOJI_MAX } from '@/lib/schemas/glyph.types'

import datasetPayload from '../../../../public/emoji/emoji-index.v1.json'

/** The dataset's own characters, spelled by lookup so no invisible code point is transcribed. */
const charOf = (alias: string) =>
  (datasetPayload.emoji as { c: string; s: string[] }[]).find((entry) => entry.s.includes(alias))!.c
const SMILE = charOf('smile')
const THUMBSUP = charOf('thumbsup')

const realFetch = global.fetch

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

function stubFetch({ datasetFails = false } = {}) {
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    if (url.includes('emoji-index.v1.json')) {
      return datasetFails ? jsonResponse({ error: 'nope' }, 500) : jsonResponse(datasetPayload)
    }
    // A chat-settings read, should anything ask: the composer's emoji is off.
    return jsonResponse({ composerEmoji: false })
  }) as unknown as typeof fetch
}

function Harness({
  initial = '',
  onCommit = jest.fn(),
  onSubmit = jest.fn(),
}: {
  initial?: string
  onCommit?: jest.Mock
  onSubmit?: jest.Mock
}) {
  const [value, setValue] = React.useState(initial)
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <EmojiField
        aria-label="Emoji"
        value={value}
        onCommit={(next) => {
          onCommit(next)
          setValue(next ?? '')
        }}
      />
      <button type="button">elsewhere</button>
    </form>
  )
}

function field(): HTMLInputElement {
  return screen.getByRole('combobox', { name: 'Emoji' }) as HTMLInputElement
}

async function menu(): Promise<HTMLElement> {
  return screen.findByRole('listbox', undefined, { timeout: 4000 })
}

describe('EmojiField', () => {
  beforeEach(() => {
    EMOJI_PROFILE.loader.resetForTests()
    window.localStorage.clear()
    stubFetch()
  })

  afterAll(() => {
    global.fetch = realFetch
  })

  it(':smi opens the menu; Enter picks the highlighted row', async () => {
    const user = userEvent.setup()
    const onCommit = jest.fn()
    render(<Harness onCommit={onCommit} />)
    await user.type(field(), ':smi')
    const list = await menu()
    expect(within(list).getAllByRole('option').length).toBeGreaterThan(0)
    expect(field()).toHaveAttribute('aria-expanded', 'true')
    const first = within(list).getAllByRole('option')[0]
    const chosen = first.querySelector('.qt-typeahead-option-glyph')!.textContent
    await user.keyboard('{Enter}')
    expect(field().value).toBe(chosen)
    expect(screen.queryByRole('listbox')).toBeNull()
    // Picking is not committing: the value is saved on blur.
    expect(onCommit).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'elsewhere' }))
    expect(onCommit).toHaveBeenCalledWith(chosen)
  })

  it('Tab picks too, and the pick is remembered in the shared recents', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.type(field(), ':thumbsu')
    await menu()
    await user.keyboard('{Tab}')
    expect(field().value).toBe(THUMBSUP)
    expect(window.localStorage.getItem(EMOJI_PROFILE.recentsStorageKey)).toContain(THUMBSUP)
  })

  it('Escape closes the menu and keeps the text', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.type(field(), ':smi')
    await menu()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(field().value).toBe(':smi')
  })

  it('a pointer pick replaces the trigger', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.type(field(), ':smile')
    const list = await menu()
    const row = within(list).getAllByRole('option').find((o) => o.textContent?.includes(':smile:'))!
    fireEvent.mouseDown(row)
    expect(field().value).toBe(SMILE)
  })

  it(':smile: converts at once with no menu interaction', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.type(field(), ':smile:')
    await waitFor(() => expect(field().value).toBe(SMILE), { timeout: 4000 })
  })

  it.each([':a', '10:30', 'http://', ':)'])('%s opens nothing', async (text) => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.type(field(), text.replace(/[{[]/g, '$&$&'))
    // Give a lazy load every chance to land before asserting nothing opened.
    await act(async () => {
      await EMOJI_PROFILE.loader.load()
    })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(field().value).toBe(text)
  })

  it('Enter with the menu open does not submit the form; with it closed, it commits', async () => {
    const user = userEvent.setup()
    const onSubmit = jest.fn()
    const onCommit = jest.fn()
    render(<Harness onSubmit={onSubmit} onCommit={onCommit} />)
    await user.type(field(), ':smi')
    await menu()
    await user.keyboard('{Enter}')
    expect(onSubmit).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('Escape with the menu open does not close a surrounding BaseModal', async () => {
    const user = userEvent.setup()
    const onClose = jest.fn()
    render(
      <BaseModal isOpen onClose={onClose} title="Glyph" dirty={false}>
        <EmojiField aria-label="Emoji" value="" onCommit={jest.fn()} />
      </BaseModal>,
    )
    await user.type(field(), ':smi')
    await menu()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalled()
  })

  it(':thumbsup: can be typed in full though it is longer than the cap', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.type(field(), ':thumbsup:')
    await waitFor(() => expect(field().value).toBe(THUMBSUP), { timeout: 4000 })
  })

  it('a committed value over the cap is refused with an inline message', async () => {
    const user = userEvent.setup()
    const onCommit = jest.fn()
    render(<Harness onCommit={onCommit} />)
    await user.type(field(), 'x'.repeat(GLYPH_EMOJI_MAX + 1))
    await user.click(screen.getByRole('button', { name: 'elsewhere' }))
    expect(onCommit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(String(GLYPH_EMOJI_MAX))
  })

  it('an open exact shortcode is converted on commit; an unknown one is kept', async () => {
    const user = userEvent.setup()
    const onCommit = jest.fn()
    render(<Harness onCommit={onCommit} />)
    await user.type(field(), ':smile')
    await menu()
    await user.click(screen.getByRole('button', { name: 'elsewhere' }))
    expect(onCommit).toHaveBeenLastCalledWith(SMILE)

    await user.clear(field())
    await user.type(field(), ':nosuchthing')
    await user.click(screen.getByRole('button', { name: 'elsewhere' }))
    expect(onCommit).toHaveBeenLastCalledWith(':nosuchthing')
  })

  it('a flag and a joined family emoji survive a round trip', async () => {
    const onCommit = jest.fn()
    const flag = '\u{1F1EF}\u{1F1F5}'
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}'
    render(<Harness onCommit={onCommit} />)
    for (const glyph of [flag, family]) {
      fireEvent.change(field(), { target: { value: glyph } })
      fireEvent.blur(field())
      expect(onCommit).toHaveBeenLastCalledWith(glyph)
      expect(field().value).toBe(glyph)
    }
  })

  it('composerEmoji: false does not turn the field menu off', async () => {
    const user = userEvent.setup()
    const client = new QueryClient()
    client.setQueryData(['chat-settings'], { composerEmoji: false })
    render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    )
    await user.type(field(), ':smi')
    expect(await menu()).toBeInTheDocument()
  })

  it('an index that will not load leaves a working text input', async () => {
    stubFetch({ datasetFails: true })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const user = userEvent.setup()
    const onCommit = jest.fn()
    render(<Harness onCommit={onCommit} />)
    await user.type(field(), ':smile: ok')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(field().value).toBe(':smile: ok')
    await user.click(screen.getByRole('button', { name: 'elsewhere' }))
    expect(onCommit).toHaveBeenCalledWith(':smile: ok')
    warn.mockRestore()
  })
})
