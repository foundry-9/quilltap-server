'use client'

/**
 * WorkspaceAddress — the one reader and writer of the workspace's address.
 *
 * The address bar names the tab in front: `/workspace?open=<kind>&…`
 * ({@link workspaceAddressFor}). This component:
 *
 * 1. **Reads** a query it did not write and has not applied as an intent
 *    (an old route's redirect, a pasted address, a reload, a pushed
 *    `/workspace?open=…` link) and applies it: open or focus the tab, reveal a
 *    message, open the New Chat modal. It then schedules one canonicalising
 *    pass, so the one-shot extras (`msg`, `action`) leave the address.
 * 2. **Writes** the address of `focusedActiveTab(state)` with
 *    `window.history.replaceState` whenever it changes. No history entry, no
 *    fetch: the pathname stays `/workspace`, and Next keeps the page mounted
 *    on a query change, so a streaming Salon is never torn down.
 * 3. **Leaves Back and Forward alone.** A traversal is canonicalised, never
 *    applied: it changes no tab. It is recognised by the Navigation API's
 *    `navigate` event (traverse), which fires before the router commits the
 *    URL, or by `popstate` where that API is missing; a document itself
 *    loaded by Back or Forward is treated the same way.
 *
 * `history.replaceState` and `history.pushState` appear nowhere else
 * (`address-chokepoint.test.ts`).
 *
 * @module components/workspace/WorkspaceAddress
 */

import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useWorkspace } from '@/components/providers/workspace-provider'
import { useNewChatModalOptional } from '@/components/providers/new-chat-provider'
import { focusedActiveTab } from '@/lib/workspace/workspace-reducer'
import {
  TRAVERSAL_MARK_MAX_AGE_MS,
  WORKSPACE_PATH,
  currentWorkspaceAddress as currentAddress,
  documentLoadedByTraversal,
  parseWorkspaceIntent,
  workspaceAddressFor,
} from '@/lib/navigation/workspace-address'
import { applyWorkspaceIntent } from '@/lib/ui/workspace-navigation'

export function WorkspaceAddress() {
  const { state, hydrated, openTab } = useWorkspace()
  const openNewChat = useNewChatModalOptional()?.open
  // The trigger for a URL the router changed (a push, a redirect, a
  // traversal). The address itself is read from `window.location`.
  const searchParams = useSearchParams()

  /** The address this component last wrote (or found already right). */
  const lastWrittenRef = useRef<string | null>(null)
  /**
   * The address the read effect last settled (applied as an intent, or
   * marked as a traversal), until the writer canonicalises it. Cleared on
   * every write, so the same link arriving again later is applied again (#467).
   */
  const seenRef = useRef<string | null>(null)
  /**
   * The address a Back/Forward is landing on, and when it was seen:
   * canonicalised, not applied. Consumed by the read effect; a flag the router
   * never commits (a cancelled traversal) lapses after {@link TRAVERSAL_MARK_MAX_AGE_MS},
   * so it can never swallow a later link.
   */
  const traversedRef = useRef<{ address: string; at: number } | null>(null)
  /** The canonicalising tick the writer waits for while an intent's tab changes land. */
  const awaitTickRef = useRef<number | null>(null)
  const tickRef = useRef(0)
  const [canonTick, setCanonTick] = useState(0)

  // Latest state for the read effect, which must not re-run on every change.
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  }, [state])

  // A Back or Forward press: whatever query it lands on is not an intent.
  // Where the Navigation API exists, its `navigate` event (traverse) fires
  // before the router commits the URL; `popstate` can arrive only after the
  // read effect has run, so it is the fallback for browsers without the API.
  // Neither marks an address already written or already settled: a late
  // `popstate` must not leave a flag that swallows a later link to it.
  useEffect(() => {
    const markTraversed = (address: string) => {
      if (address === lastWrittenRef.current || address === seenRef.current) return
      traversedRef.current = { address, at: Date.now() }
    }
    const onPopState = () => markTraversed(currentAddress())
    const navigation = (window as unknown as { navigation?: EventTarget }).navigation
    const onNavigate = (event: Event) => {
      const { navigationType, destination } = event as Event & {
        navigationType?: string
        destination?: { url?: string }
      }
      if (navigationType !== 'traverse' || !destination?.url) return
      const url = new URL(destination.url)
      if (url.origin !== window.location.origin) return
      markTraversed(url.pathname + url.search)
    }
    window.addEventListener('popstate', onPopState)
    navigation?.addEventListener?.('navigate', onNavigate)
    return () => {
      window.removeEventListener('popstate', onPopState)
      navigation?.removeEventListener?.('navigate', onNavigate)
    }
  }, [])

  // A document loaded by Back or Forward names a tab from history, not a link:
  // treat its address as a traversal (a reload or a fresh load applies it).
  const loadCheckedRef = useRef(false)
  useEffect(() => {
    if (loadCheckedRef.current) return
    loadCheckedRef.current = true
    if (documentLoadedByTraversal()) traversedRef.current = { address: currentAddress(), at: Date.now() }
  }, [])

  // 1. Read: apply an intent the address names.
  useEffect(() => {
    // Wait for localStorage hydration: applying the intent before the
    // provider's hydrate REPLACE_STATE would let it clobber the opened tab.
    if (!hydrated) return
    if (window.location.pathname !== WORKSPACE_PATH) return
    const address = currentAddress()
    if (address === lastWrittenRef.current) return
    // A re-render before the canonicalising write lands sees the same address.
    if (address === seenRef.current) return
    seenRef.current = address

    const traversed = traversedRef.current
    traversedRef.current = null
    // A Back/Forward step only canonicalises the address; it changes no tab.
    const isTraversal =
      traversed !== null && traversed.address === address && Date.now() - traversed.at <= TRAVERSAL_MARK_MAX_AGE_MS
    if (!isTraversal) {
      const intent = parseWorkspaceIntent(new URLSearchParams(window.location.search))
      if (intent) {
        applyWorkspaceIntent(intent, stateRef.current.tabs, openTab, openNewChat)
      }
    }
    // Canonicalise on the next render, once the intent's tab changes are in.
    const next = tickRef.current + 1
    tickRef.current = next
    awaitTickRef.current = next
    setCanonTick(next)
  }, [hydrated, searchParams, openTab, openNewChat])

  // 2. Write: the address follows the tab in front.
  useEffect(() => {
    if (!hydrated) return
    if (window.location.pathname !== WORKSPACE_PATH) return
    if (awaitTickRef.current !== null) {
      if (canonTick < awaitTickRef.current) return
      awaitTickRef.current = null
    }
    const current = currentAddress()
    // The router moved the URL and the read effect has not settled it yet
    // (it runs on the router's searchParams change, which is still coming).
    if (lastWrittenRef.current !== null && current !== lastWrittenRef.current && current !== seenRef.current) {
      return
    }

    const address = workspaceAddressFor(focusedActiveTab(state))
    lastWrittenRef.current = address
    seenRef.current = null
    if (address === current) return
    window.history.replaceState(null, '', address)
  }, [hydrated, state, canonTick])

  return null
}
