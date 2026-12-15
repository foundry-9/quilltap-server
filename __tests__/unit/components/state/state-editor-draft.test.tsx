/**
 * #279: a background change to a chat's state must not discard JSON the user is
 * typing, nor leave edit mode.
 */
import React from 'react'
import { screen, act, fireEvent } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import StateEditorModal from '@/components/state/StateEditorModal'
import { queryKeys } from '@/lib/query/keys'

jest.mock('@/components/ui/BaseModal', () => ({
  BaseModal: ({ children, footer }: any) => (
    <div>
      {children}
      {footer}
    </div>
  ),
}))

describe('StateEditorModal draft', () => {
  it('keeps typed text and edit mode when state changes on the server', async () => {
    (global as any).fetch = jest.fn(async () => ({ ok: true, status: 200, statusText: 'OK', json: async () => ({ state: { a: 1 } }) }))
    const { queryClient } = renderWithQuery(
      <StateEditorModal isOpen onClose={jest.fn()} entityType="chat" entityId="c1" />,
    )
    const textarea = (await screen.findByLabelText(/State \(JSON\)/)) as HTMLTextAreaElement
    await screen.findByDisplayValue(/"a": 1/)

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(textarea, { target: { value: '{"typed": true}' } })

    act(() => {
      queryClient.setQueryData(queryKeys.chats.state('c1'), { state: { a: 2 } })
    })

    const after = screen.getByLabelText(/State \(JSON\)/) as HTMLTextAreaElement
    expect(after.value).toBe('{"typed": true}')
    expect(after.readOnly).toBe(false)
  })
})

describe('StateEditorModal unreadable state.json (#700)', () => {
  const RAW = '{\n   lanternOil: 12\n}'

  function serve(body: unknown) {
    const fetchMock = jest.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true, status: 200, statusText: 'OK', json: async () => body,
    }))
    ;(global as any).fetch = fetchMock
    return fetchMock
  }

  it('says the file cannot be read and shows its raw text, not {}', async () => {
    serve({ state: {}, unreadable: { raw: RAW, error: 'Unexpected token l' } })
    renderWithQuery(<StateEditorModal isOpen onClose={jest.fn()} entityType="group" entityId="g1" />)

    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot be read/)
    const textarea = screen.getByLabelText(/State \(JSON\)/) as HTMLTextAreaElement
    expect(textarea.value).toBe(RAW)
    expect(screen.queryByText('No state data')).toBeNull()
  })

  it('refuses to save the unedited text, and saves once it is mended', async () => {
    const fetchMock = serve({ state: {}, unreadable: { raw: RAW, error: 'Unexpected token l' } })
    renderWithQuery(<StateEditorModal isOpen onClose={jest.fn()} entityType="project" entityId="p1" />)
    await screen.findByRole('alert')

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)

    const textarea = screen.getByLabelText(/State \(JSON\)/) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '{"lanternOil": 12}' } })
    expect(save.disabled).toBe(false)

    await act(async () => { fireEvent.click(save) })
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(put?.[0]).toBe('/api/v1/projects/p1?action=set-state')
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({ state: { lanternOil: 12 } })
  })
})
