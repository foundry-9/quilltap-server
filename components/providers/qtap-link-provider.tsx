'use client'

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import type { QtapUriParts } from '@/lib/doc-edit/qtap-uri'
import { resolveDocumentExistsForChat } from '@/components/chat/hooks/documentModeApi'
import { openDocumentInChat } from '@/lib/hooks/open-document-in-chat'
import ImageModal from '@/components/chat/ImageModal'
import { useWorkspaceOptional } from '@/components/providers/workspace-provider'
import { QtapLinkContext, type QtapLinkOrigin, type QtapTargetKind, type QtapTargetResolution } from '@/components/qtap/QtapLinkContext'
import { apiFetch } from '@/lib/query/fetcher'
import { showErrorToast, showWarningToast } from '@/lib/toast'
import { basename, buildQtapTargetUrl, chatIdForLink, extractChatIdFromPath, standaloneTarget } from '@/lib/ui/qtap-link'
import { standaloneDocKey, type DocumentStandaloneTabPayload } from '@/lib/workspace/types'
import { getErrorMessage } from '@/lib/error-utils'

// Shared with the Angular app (5.0 port, lane L24).
export { chatIdForLink }

interface QtapLinkProviderProps {
  children: ReactNode
}

interface ImageViewerState {
  src: string
  filename: string
}

export function QtapLinkProvider({ children }: QtapLinkProviderProps) {
  const router = useRouter()
  const pathname = usePathname()
  const ws = useWorkspaceOptional()
  const [imageViewer, setImageViewer] = useState<ImageViewerState | null>(null)

  const inWorkspace = ws !== null && pathname === '/workspace'
  const cacheRef = useRef<Map<string, Promise<QtapTargetResolution>>>(new Map())
  // Read at call time, so a workspace change does not hand every link a new
  // `resolve` (a tab's chat never changes under it).
  const stateRef = useRef(ws?.state)
  useLayoutEffect(() => {
    stateRef.current = ws?.state
  }, [ws?.state])

  const focusChat = useCallback((chatId: string) => {
    if (inWorkspace) {
      ws!.openTab('salon', { chatId }, { focus: true })
      return
    }
    if (extractChatIdFromPath(pathname) !== chatId) {
      router.push(`/salon/${encodeURIComponent(chatId)}`)
    }
  }, [inWorkspace, pathname, router, ws])

  const resolve = useCallback(async (parts: QtapUriParts, origin?: QtapLinkOrigin): Promise<QtapTargetResolution> => {
    const chatId = chatIdForLink(stateRef.current, pathname, origin?.tabId)
    const target = chatId ? null : standaloneTarget(parts)
    if (!chatId && !target) {
      return { exists: false, kind: 'other' }
    }

    const key = `${chatId ?? 'standalone'}|${parts.scope}|${parts.mountPoint ?? ''}|${parts.path}`
    const cached = cacheRef.current.get(key)
    if (cached) return cached

    const request = chatId
      ? resolveDocumentExistsForChat(chatId, { filePath: parts.path, scope: parts.scope, mountPoint: parts.mountPoint })
      : apiFetch<QtapTargetResolution>('/api/v1/documents?action=resolve-document', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(target),
        })
    const pending = request
      .then((result) => ({ exists: result.exists, kind: result.kind, mountPointId: result.mountPointId ?? null }))
      .catch(() => ({ exists: false, kind: 'other' as QtapTargetKind }))

    cacheRef.current.set(key, pending)
    return pending
  }, [pathname])

  const open = useCallback((parts: QtapUriParts, resolution: QtapTargetResolution, href: string, origin?: QtapLinkOrigin) => {
    if (resolution.kind === 'other') {
      showWarningToast(`We do not have a way to open ${href} yet.`)
      return
    }

    const chatId = chatIdForLink(stateRef.current, pathname, origin?.tabId)
    if (!chatId) {
      // Not in a chat: open it chat-less, so no conversation hears of it (#248).
      const target = standaloneTarget(parts)
      if (!target) {
        showWarningToast(`Open ${href} from its chat.`)
        return
      }
      const title = basename(target.filePath) || href
      // The store by id where the address resolved to one: the tab (and a
      // bookmark of it) then survives a rename of the store.
      const mountPoint = resolution.mountPointId ?? target.mountPoint ?? null
      if (inWorkspace) {
        const payload: DocumentStandaloneTabPayload = {
          docKey: standaloneDocKey(target.scope, mountPoint, target.filePath),
          scope: target.scope,
          mountPoint,
          filePath: target.filePath,
          displayTitle: title,
        }
        ws!.openTab('document-standalone', payload, { title, focus: true })
        return
      }
      const params = new URLSearchParams({ open: 'document-standalone', scope: target.scope, filePath: target.filePath })
      if (mountPoint) params.set('mountPoint', mountPoint)
      router.push(`/workspace?${params.toString()}`)
      return
    }

    if (resolution.kind === 'image') {
      setImageViewer({
        src: buildQtapTargetUrl(chatId, parts),
        filename: basename(parts.path) || href,
      })
      return
    }

    focusChat(chatId)
    void openDocumentInChat(
      chatId,
      { filePath: parts.path, scope: parts.scope, mountPoint: resolution.mountPointId ?? parts.mountPoint, mode: 'split' },
      { openTab: inWorkspace ? ws!.openTab : null },
    ).catch((error) => {
      showErrorToast(getErrorMessage(error, 'Failed to open document'))
    })
  }, [focusChat, inWorkspace, pathname, router, ws])

  const value = useMemo(() => ({ resolve, open }), [open, resolve])

  return (
    <QtapLinkContext.Provider value={value}>
      {children}
      <ImageModal
        isOpen={imageViewer !== null}
        onClose={() => setImageViewer(null)}
        src={imageViewer?.src ?? ''}
        filename={imageViewer?.filename ?? 'image'}
      />
    </QtapLinkContext.Provider>
  )
}