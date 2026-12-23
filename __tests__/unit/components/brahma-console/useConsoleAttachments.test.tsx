/**
 * The composer's thumbnails (#844): a data URL, which the content security
 * policy admits, for a picture under the cap only.
 */

import React from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useConsoleAttachments } from '@/components/brahma-console/hooks/useConsoleAttachments'
import { MAX_PICTURE_PREVIEW_BYTES } from '@/lib/console-engine/picture-preview'

function mountHook() {
  global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch
  const client = new QueryClient()
  return renderHook(() => useConsoleAttachments(), {
    wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
}

afterEach(() => jest.restoreAllMocks())

it('shows a picture as a data URL, and neither another file nor a picture over the cap', async () => {
  const read = jest.spyOn(FileReader.prototype, 'readAsDataURL')
  const { result } = mountHook()
  const large = new File(['x'], 'large.png', { type: 'image/png' })
  Object.defineProperty(large, 'size', { value: MAX_PICTURE_PREVIEW_BYTES + 1 })
  act(() => result.current.addFiles([new File(['a'], 'a.png', { type: 'image/png' }), new File(['b'], 'b.txt', { type: 'text/plain' }), large]))
  await waitFor(() => expect(result.current.pending.map(p => p.previewUrl)).toEqual(['data:image/png;base64,YQ==', null, null]))
  expect(read).toHaveBeenCalledTimes(1)
})

it('stops reading a picture that is taken away', () => {
  const abort = jest.spyOn(FileReader.prototype, 'abort')
  const { result } = mountHook()
  act(() => result.current.addFiles([new File(['a'], 'a.png', { type: 'image/png' })]))
  act(() => result.current.remove(result.current.pending[0].key))
  expect(abort).toHaveBeenCalledTimes(1)
  expect(result.current.pending).toEqual([])
})
