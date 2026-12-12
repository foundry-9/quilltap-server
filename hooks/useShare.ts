'use client'

import { useCallback, useSyncExternalStore } from 'react'
import { showErrorToast, showInfoToast } from '@/lib/toast'
import {
  canShareFile as canShareFileNow,
  shareBlob as shareBlobNow,
  shareFileFromUrl,
  shareSupport,
  type ShareAnchor,
  type ShareBlobRequest,
  type ShareFileRequest,
  type ShareOutcome,
  type ShareSupport,
} from '@/lib/share-utils'
import { getErrorMessage } from '@/lib/error-utils'

/** The control that was pressed: the share menu opens beneath it. */
export type ShareSource = Element | null | undefined

export interface UseShare {
  /** `none` on the server and on first render; the real answer after mount. */
  support: ShareSupport
  /** Whether to show a Share control for a file of this name and type. */
  canShareFile: (filename: string, mimeType?: string | null) => boolean
  /** Share a file the app serves, by the URL its bytes come from. */
  shareFile: (request: Omit<ShareFileRequest, 'anchor'>, source?: ShareSource) => Promise<void>
  /** Share bytes made in the page. */
  shareBlob: (request: Omit<ShareBlobRequest, 'anchor'>, source?: ShareSource) => Promise<void>
}

const subscribeToNothing = () => () => {}
const serverSupport = (): ShareSupport => 'none'

function anchorOf(source: ShareSource): ShareAnchor | undefined {
  if (!source) return undefined
  const rect = source.getBoundingClientRect()
  return { x: rect.left, y: rect.bottom }
}

async function report(attempt: Promise<ShareOutcome>): Promise<void> {
  try {
    const outcome = await attempt
    if (outcome === 'retry') {
      showInfoToast('The parcel is wrapped and waiting. Press Share once more to send it on its way.')
    }
  } catch (error) {
    console.error('Failed to share', { error: getErrorMessage(error) })
    showErrorToast('Alas, the parcel would not be handed over.')
  }
}

/**
 * Share controls for a component: whether to show one, and what it does.
 *
 * The route (the Electron shell, the browser's Web Share API, or none) is
 * chosen by `lib/share-utils.ts`. A component hides its Share control unless
 * `canShareFile` says yes; it never disables one.
 *
 * @example
 *   const share = useShare()
 *   {share.canShareFile(filename) && (
 *     <button onClick={(e) => void share.shareFile({ url, filename }, e.currentTarget)}>Share…</button>
 *   )}
 */
export function useShare(): UseShare {
  const support = useSyncExternalStore(subscribeToNothing, shareSupport, serverSupport)

  const canShareFile = useCallback(
    (filename: string, mimeType?: string | null) => support !== 'none' && canShareFileNow(filename, mimeType),
    [support],
  )

  const shareFile = useCallback<UseShare['shareFile']>(
    (request, source) => report(shareFileFromUrl({ ...request, anchor: anchorOf(source) })),
    [],
  )

  const shareBlob = useCallback<UseShare['shareBlob']>(
    (request, source) => report(shareBlobNow({ ...request, anchor: anchorOf(source) })),
    [],
  )

  return { support, canShareFile, shareFile, shareBlob }
}
