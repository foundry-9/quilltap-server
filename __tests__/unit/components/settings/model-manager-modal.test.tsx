/**
 * ModelManagerModal — the profile editor's window onto a llama.cpp router's
 * model cache. Asserted: a server that cannot manage models says why and
 * offers no levers; each model offers the actions its status allows; an action
 * posts to the right `?action=`; a download shows its meter; and a refusal
 * from the server is shown in its own words.
 */

import React from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { ModelManagerModal } from '@/components/settings/connection-profiles/ModelManagerModal'
import { renderWithQuery } from '../../../helpers/renderWithQuery'

const mockShowConfirmation = jest.fn()
jest.mock('@/lib/alert', () => ({
  showConfirmation: (...args: unknown[]) => mockShowConfirmation(...args),
}))

type Model = Record<string, unknown>
let serverState: Record<string, unknown>
let actionResponse: { status: number; body: unknown }
const posted: Array<{ action: string | null; body: any }> = []

function setModels(models: Model[], extra: Record<string, unknown> = {}) {
  serverState = { provider: 'LLAMA_CPP', manageable: true, maxLoaded: 4, autoload: true, models, ...extra }
}

beforeEach(() => {
  posted.length = 0
  mockShowConfirmation.mockReset().mockResolvedValue(true)
  actionResponse = { status: 200, body: { success: true } }
  setModels([])
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const action = new URL(url, 'http://localhost').searchParams.get('action')
    const body = init?.body ? JSON.parse(String(init.body)) : null
    posted.push({ action, body })
    const { status, payload } =
      action === 'server-state'
        ? { status: 200, payload: serverState }
        : { status: actionResponse.status, payload: actionResponse.body }
    return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
})

function open(props: Partial<React.ComponentProps<typeof ModelManagerModal>> = {}) {
  const onUseModel = jest.fn()
  renderWithQuery(
    <ModelManagerModal
      isOpen
      onClose={jest.fn()}
      provider="LLAMA_CPP"
      providerName="llama.cpp"
      baseUrl="http://localhost:9931"
      apiKeyId={null}
      onUseModel={onUseModel}
      {...props}
    />
  )
  return { onUseModel }
}

const actions = () => posted.filter((p) => p.action !== 'server-state')

describe('ModelManagerModal', () => {
  it('asks for the state of the server the profile names', async () => {
    open({ apiKeyId: 'k1' })
    await screen.findByText(/The shelves are bare/)
    expect(posted[0]).toEqual({
      action: 'server-state',
      body: { provider: 'LLAMA_CPP', baseUrl: 'http://localhost:9931', apiKeyId: 'k1' },
    })
  })

  it('says why a single-model server has nothing to manage, and offers no levers', async () => {
    serverState = { provider: 'LLAMA_CPP', manageable: false, reason: 'This llama-server was started with one model.', models: [] }
    open()
    await screen.findByText('This llama-server was started with one model.')
    expect(screen.queryByLabelText('Send for a model')).toBeNull()
  })

  it('offers each model the actions its status allows', async () => {
    setModels([
      { id: 'a/shelf', status: 'unloaded', canRemove: true, contextLength: 32768 },
      { id: 'a/memory', status: 'loaded', canRemove: true, sizeBytes: 285018624 },
      { id: 'a/paused', status: 'incomplete', canRemove: true },
      { id: 'a/preset', status: 'unloaded', canRemove: false },
    ])
    open({ currentModel: 'a/memory' })
    await screen.findByText('a/shelf')
    expect(screen.getAllByRole('button', { name: 'Load' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Unload' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Resume' })).toHaveLength(1)
    // The preset model cannot be deleted.
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(3)
    expect(screen.getByText('This profile')).toBeInTheDocument()
    expect(screen.getByText(/32,768 tokens of context/)).toBeInTheDocument()
    expect(screen.getByText(/1 in memory of the 4/)).toBeInTheDocument()
  })

  it('loads a model on request', async () => {
    setModels([{ id: 'a/shelf', status: 'unloaded', canRemove: true }])
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Load' }))
    await waitFor(() => expect(actions()).toHaveLength(1))
    expect(actions()[0]).toEqual({
      action: 'load',
      body: { provider: 'LLAMA_CPP', baseUrl: 'http://localhost:9931', apiKeyId: null, model: 'a/shelf' },
    })
  })

  it('sends for a model by name and clears the field', async () => {
    open()
    const field = (await screen.findByLabelText('Send for a model')) as HTMLInputElement
    fireEvent.change(field, { target: { value: ' ggml-org/gemma-3-270m-GGUF ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Fetch It' }))
    await waitFor(() => expect(actions()).toHaveLength(1))
    expect(actions()[0].action).toBe('download')
    expect(actions()[0].body.model).toBe('ggml-org/gemma-3-270m-GGUF')
    await waitFor(() => expect(field.value).toBe(''))
  })

  it('shows a meter for a model that is arriving, and lets it be paused', async () => {
    setModels([
      { id: 'a/arriving', status: 'downloading', canRemove: true, download: { doneBytes: 73 * 1024 * 1024, totalBytes: 292 * 1024 * 1024 } },
    ])
    open()
    const meter = await screen.findByRole('progressbar', { name: 'Download of a/arriving' })
    expect(meter).toHaveAttribute('aria-valuenow', '25')
    expect(screen.getByText(/\(25%\)/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    await waitFor(() => expect(actions()[0]?.action).toBe('unload'))
  })

  it('deletes only after the user confirms', async () => {
    setModels([{ id: 'a/shelf', status: 'unloaded', canRemove: true }])
    mockShowConfirmation.mockResolvedValueOnce(false)
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(mockShowConfirmation).toHaveBeenCalledTimes(1))
    expect(actions()).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(actions()).toHaveLength(1))
    expect(actions()[0]).toMatchObject({ action: 'remove', body: { model: 'a/shelf' } })
  })

  it('shows the server’s own words when it refuses', async () => {
    setModels([{ id: 'a/shelf', status: 'unloaded', canRemove: true }])
    actionResponse = { status: 400, body: { error: 'llama.cpp API error: 400 model is already running' } }
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Load' }))
    expect(await screen.findByText('llama.cpp API error: 400 model is already running')).toBeInTheDocument()
  })

  it('hands a chosen model back to the profile', async () => {
    setModels([{ id: 'a/shelf', status: 'unloaded', canRemove: true }])
    const { onUseModel } = open()
    fireEvent.click(await screen.findByRole('button', { name: 'Use in Profile' }))
    expect(onUseModel).toHaveBeenCalledWith('a/shelf')
  })
})
