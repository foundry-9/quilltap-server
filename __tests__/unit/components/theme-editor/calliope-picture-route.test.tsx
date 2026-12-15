/**
 * Calliope's composer and an attached picture her model cannot read (#657):
 * the line beside the attachment before Send, the failure line, a stale name,
 * a fast double click, removing the picture, and switching models after
 * attaching. Every name comes from the server (mocked here); the browser only
 * echoes what it showed.
 */

import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import React from 'react'
import { CalliopePanel } from '@/components/theme-editor/calliope/CalliopePanel'
import { DESCRIBED_LINE, NO_MODEL_LINE, pictureLine } from '@/components/theme-editor/calliope/picture-line'
import type { PictureRoute } from '@/lib/console-engine/picture-consent'
import { renderWithQuery } from '../../../helpers/renderWithQuery'

jest.mock('@/components/chat/MessageContent', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div>{content}</div>,
}))
jest.mock('@/lib/toast', () => ({
  showErrorToast: jest.fn(),
  showSuccessToast: jest.fn(),
  showWarningToast: jest.fn(),
  showInfoToast: jest.fn(),
}))

const quillEye = { profileId: 'cloud-1', name: 'Quill Eye (OpenAI)', sameProviderAsConversation: false }
const lamplighter = { profileId: 'cloud-2', name: 'Lamplighter (OpenAI)', sameProviderAsConversation: false }

describe('pictureLine', () => {
  it('says nothing when the model can see, or before the route is known', () => {
    expect(pictureLine({ kind: 'sees' }, null)).toBeNull()
    expect(pictureLine(undefined, null)).toBeNull()
  })

  it('says the model gets a description, naming a describer on another provider', () => {
    expect(pictureLine({ kind: 'described', describer: quillEye }, null)).toBe(`${DESCRIBED_LINE} Described by Quill Eye (OpenAI).`)
    expect(pictureLine({ kind: 'described', describer: { ...quillEye, sameProviderAsConversation: true } }, null)).toBe(DESCRIBED_LINE)
  })

  it('says no model can read pictures', () => {
    expect(pictureLine({ kind: 'none' }, null)).toBe(NO_MODEL_LINE)
    expect(NO_MODEL_LINE).toBe('No model here can read pictures. Describe what you see.')
  })

  it('names who failed and who is next, and drops the offer when no one is left', () => {
    expect(pictureLine({ kind: 'described', describer: lamplighter }, 'Quill Eye (OpenAI)')).toBe(
      "Quill Eye (OpenAI) couldn't describe your picture. We won't send your picture to Lamplighter (OpenAI) unless you choose Send again. You can also remove the picture.",
    )
    const exhausted = pictureLine({ kind: 'none' }, 'Lamplighter (OpenAI)')
    expect(exhausted).toMatch(/^Lamplighter \(OpenAI\) couldn't describe your picture/)
    expect(exhausted).toMatch(/could not be described/)
    expect(exhausted).not.toMatch(/unless you choose Send again/)
  })
})

describe('Calliope\'s composer with a picture', () => {
  type Call = { path: string; action: string | null; method: string; body?: string; tried?: string | null }
  let calls: Call[]
  /** The server's answer to the picture-route question, by tried list. */
  let routeFor: (tried: string) => PictureRoute
  /** The server's answers to message Sends, in order. */
  let sendAnswers: Array<{ status: number; body: unknown }>
  let resolveSend: ((r: Response) => void) | null

  beforeAll(() => {
    Element.prototype.scrollIntoView = jest.fn()
    URL.createObjectURL = jest.fn(() => 'blob:preview')
    URL.revokeObjectURL = jest.fn()
  })

  beforeEach(() => {
    calls = []
    routeFor = () => ({ kind: 'described', describer: quillEye })
    sendAnswers = []
    resolveSend = null
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      const action = url.searchParams.get('action')
      calls.push({ path: url.pathname, action, method, body: typeof init?.body === 'string' ? init.body : undefined, tried: url.searchParams.get('tried') })
      const answer = (status: number, payload: unknown) =>
        ({ ok: status < 400, status, statusText: '', json: async () => payload }) as Response
      if (url.pathname === '/api/v1/calliope' && action === 'picture-route') return answer(200, { route: routeFor(url.searchParams.get('tried') ?? '') })
      if (url.pathname === '/api/v1/calliope' && action === 'upload') {
        return answer(201, { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', filename: 'screen.webp', mimeType: 'image/webp', size: 10, path: 'Calliope/screen.webp', isImage: true })
      }
      if (url.pathname === '/api/v1/calliope' && action === 'discard-upload') return answer(200, { outcome: 'deleted' })
      if (url.pathname === '/api/v1/calliope' && method === 'GET') {
        return answer(200, {
          chats: [{ id: 'c1', title: 'Inkier', themeDraftId: 'my-theme', createdAt: '', updatedAt: '', lastMessageAt: null, messageCount: 0, consoleConnectionProfileId: 'local-1', attachmentCount: 0 }],
        })
      }
      if (url.pathname === '/api/v1/calliope/c1/messages' && method === 'GET') return answer(200, { messages: [], proposals: [], draftMissing: false })
      if (url.pathname === '/api/v1/calliope/c1/messages' && method === 'POST') {
        const next = sendAnswers.shift()
        if (next) return answer(next.status, next.body)
        return new Promise<Response>((resolve) => { resolveSend = resolve })
      }
      if (url.pathname === '/api/v1/calliope/c1' && action === 'set-model') return answer(200, { chat: { id: 'c1' } })
      if (url.pathname === '/api/v1/connection-profiles') {
        return answer(200, {
          profiles: [
            { id: 'vision-1', name: 'Seeing Glass', provider: 'OPENAI', modelName: 'sees', allowToolUse: true },
            { id: 'local-1', name: 'Parlour Lamp', provider: 'OLLAMA', modelName: 'blind', allowToolUse: true },
          ],
        })
      }
      return answer(404, { error: 'not mocked' })
    }) as unknown as typeof fetch
  })

  const sends = () => calls.filter((c) => c.path === '/api/v1/calliope/c1/messages' && c.method === 'POST')
  const composer = () => screen.getByPlaceholderText('Describe the look you are after…') as HTMLTextAreaElement

  async function openWithPicture(text = 'Why is this so grey?') {
    renderWithQuery(<CalliopePanel draftId="my-theme" draftName="My Theme" seed={null} actions={{ tryingId: null, onTry: jest.fn(), onStopTrying: jest.fn(), onKeep: jest.fn() }} onClose={jest.fn()} />)
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/calliope/c1/messages')).toBe(true))
    fireEvent.change(composer(), { target: { value: text } })
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'screen.png', { type: 'image/png' })] } })
    })
    await screen.findByText('screen.webp')
  }

  const refusal = (reason: 'not-described' | 'route-changed', route: PictureRoute, tried: string[], failed?: { profileId: string; name: string }) => ({
    status: 409,
    body: { error: 'nothing was sent', code: reason === 'not-described' ? 'PICTURE_NOT_DESCRIBED' : 'PICTURE_ROUTE_CHANGED', details: { reason, route, tried, ...(failed ? { failed } : {}) } },
  })

  it('names the cloud describer beside the picture before Send, and describes nothing', async () => {
    await openWithPicture()
    expect(await screen.findByText(`${DESCRIBED_LINE} Described by Quill Eye (OpenAI).`)).toBeInTheDocument()
    expect(sends()).toHaveLength(0)
  })

  it('removing the picture sends nothing anywhere', async () => {
    await openWithPicture()
    await screen.findByText(/Described by Quill Eye/)
    fireEvent.click(screen.getByRole('button', { name: 'Remove screen.webp' }))
    await waitFor(() => expect(calls.some((c) => c.action === 'discard-upload')).toBe(true))
    expect(screen.queryByText(/Described by Quill Eye/)).toBeNull()
    expect(sends()).toHaveLength(0)
  })

  it('keeps the draft and picture when the describer fails, names the next one, and the second Send goes there only', async () => {
    routeFor = (tried) => (tried === 'cloud-1' ? { kind: 'described', describer: lamplighter } : { kind: 'described', describer: quillEye })
    sendAnswers = [refusal('not-described', { kind: 'described', describer: lamplighter }, ['cloud-1'], { profileId: 'cloud-1', name: 'Quill Eye (OpenAI)' })]
    await openWithPicture()
    await screen.findByText(/Described by Quill Eye/)

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(/Quill Eye \(OpenAI\) couldn't describe your picture\. We won't send your picture to Lamplighter \(OpenAI\) unless you choose Send again\./)).toBeInTheDocument()
    expect(composer().value).toBe('Why is this so grey?')
    expect(screen.getByText('screen.webp')).toBeInTheDocument()
    expect(JSON.parse(sends()[0].body ?? '{}').pictureRoute).toEqual({ tried: [], expected: { kind: 'described', profileId: 'cloud-1' } })

    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(sends()).toHaveLength(2))
    expect(JSON.parse(sends()[1].body ?? '{}').pictureRoute).toEqual({ tried: ['cloud-1'], expected: { kind: 'described', profileId: 'cloud-2' } })
  })

  it('shows the new name and waits when the named describer has changed at Send', async () => {
    sendAnswers = [refusal('route-changed', { kind: 'described', describer: lamplighter }, [])]
    await openWithPicture()
    await screen.findByText(/Described by Quill Eye/)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(/Described by Lamplighter \(OpenAI\)\./)).toBeInTheDocument()
    expect(composer().value).toBe('Why is this so grey?')
    expect(screen.getByText('screen.webp')).toBeInTheDocument()
    expect(sends()).toHaveLength(1)
  })

  it('a fast second click sends nothing more', async () => {
    await openWithPicture()
    await screen.findByText(/Described by Quill Eye/)
    const send = screen.getByRole('button', { name: 'Send' })
    fireEvent.click(send)
    fireEvent.click(send)
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()).toHaveLength(1)
    resolveSend?.({ ok: false, status: 500, statusText: '', json: async () => ({ error: 'stop' }) } as Response)
  })

  it('says no model can read pictures, and sends without the picture when asked', async () => {
    routeFor = () => ({ kind: 'none' })
    await openWithPicture()
    expect(await screen.findByText(NO_MODEL_LINE)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(JSON.parse(sends()[0].body ?? '{}').pictureRoute).toEqual({ tried: [], expected: { kind: 'none' } })
    resolveSend?.({ ok: false, status: 500, statusText: '', json: async () => ({ error: 'stop' }) } as Response)
  })

  it('shows the line when the model is switched to one that cannot see after attaching, leaving the text alone', async () => {
    let blind = false
    routeFor = () => (blind ? { kind: 'described', describer: quillEye } : { kind: 'sees' })
    await openWithPicture('Half a thought')
    await waitFor(() => expect(calls.some((c) => c.action === 'picture-route')).toBe(true))
    expect(screen.queryByText(/written description/)).toBeNull()

    blind = true
    fireEvent.click(screen.getByRole('button', { name: /Parlour Lamp|Choose a model/ }))
    fireEvent.click(await screen.findByRole('option', { name: /Parlour Lamp/ }))
    expect(await screen.findByText(`${DESCRIBED_LINE} Described by Quill Eye (OpenAI).`)).toBeInTheDocument()
    expect(composer().value).toBe('Half a thought')
  })
})
