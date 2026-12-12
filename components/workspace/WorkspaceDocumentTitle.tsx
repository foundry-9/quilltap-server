'use client'

/**
 * WorkspaceDocumentTitle — the browser's title follows the tab in front.
 *
 * The one writer of `document.title`. Every workspace tab stays mounted
 * (hidden tabs are only `display: none`), so a view must never set the
 * browser's title itself: a hidden chat would keep it. This component, rendered
 * once by `WorkspaceHost`, writes {@link browserTitle} of the focused pane's
 * active tab whenever that tab or its title changes, and puts back the title
 * it found when the workspace unmounts.
 *
 * @module components/workspace/WorkspaceDocumentTitle
 */

import { useEffect, useRef } from 'react'
import { useWorkspace } from '@/components/providers/workspace-provider'
import { focusedActiveTab } from '@/lib/workspace/workspace-reducer'
import { browserTitle } from '@/lib/workspace/tab-meta'

export function WorkspaceDocumentTitle(): null {
  const { state } = useWorkspace()
  const title = browserTitle(focusedActiveTab(state))

  // The layout's own title, restored when the workspace goes away.
  const layoutTitleRef = useRef<string | null>(null)
  useEffect(() => {
    layoutTitleRef.current = document.title
    return () => {
      if (layoutTitleRef.current !== null) document.title = layoutTitleRef.current
    }
  }, [])

  useEffect(() => {
    document.title = title
    // Next writes the page metadata's <title> again on every navigation,
    // including a pushed `/workspace?open=…` link and the address writes that
    // follow it, which would leave the layout's title until the next tab change.
    // Watch the head and put the tab's title back whenever anything else
    // changes it.
    const observer = new MutationObserver(() => {
      if (document.title !== title) document.title = title
    })
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [title])

  return null
}
