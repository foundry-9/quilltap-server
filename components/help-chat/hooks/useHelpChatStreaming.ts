'use client'

/**
 * useHelpChatStreaming
 *
 * Handles Server-Sent Events streaming for help chat messages: a frame stream
 * (`lib/chat/stream-frames.ts`), read through the shared agent-stream reader.
 * Simplified from the Salon streaming hooks.
 */

import { useState, useCallback, useRef, useEffect } from 'react'
import { getSettingsCard, getSettingsGroup, resolveSettingsHref } from '@/lib/settings/registry'
import { readFrameStream } from '@/components/agent-stream/parse-agent-stream'
import type { ToolResultFrame } from '@/lib/chat/stream-frames'
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'

export interface NavigationLink {
  url: string
  label: string
}

interface StreamingState {
  isStreaming: boolean
  isExecutingTools: boolean
  streamingContent: string
  streamingParticipantId: string | null
  streamingNavigationLinks: NavigationLink[]
  /** Links extracted from help_search results — suggested pages based on search relevance */
  suggestedLinks: NavigationLink[]
  error: string | null
}

/** A tool result's payload, which the server may have sent as JSON text. */
function toolResultPayload(frame: ToolResultFrame): unknown {
  return typeof frame.result === 'string' ? JSON.parse(frame.result) : frame.result
}

interface UseHelpChatStreamingOptions {
  chatId: string | null
  onMessageComplete?: (messageId: string) => void
}

/**
 * Generate a human-readable label from a Quilltap internal URL.
 * e.g., "/settings?section=uncensored-desk" → "Settings → Moderation → The Uncensored Desk"
 */
export function labelFromUrl(url: string): string {
  const [path, query] = url.split('?')

  // Settings addresses (new or legacy) are named by the registry: the group,
  // then the card when one is addressed.
  const settingsLink = resolveSettingsHref(url)
  if (settingsLink) {
    const group = getSettingsGroup(settingsLink.group)
    const card = getSettingsCard(settingsLink.card)
    return ['Settings', group?.title, card?.title].filter(Boolean).join(' → ')
  }

  const pathNames: Record<string, string> = {
    '/settings': 'Settings',
    '/aurora': 'Characters',
    '/salon': 'Chats',
    '/prospero': 'Projects',
    '/profile': 'Profile',
    '/files': 'Files',
    '/setup': 'Setup',
  }

  const basePath = Object.keys(pathNames).find(p => path.startsWith(p))
  let label = basePath ? pathNames[basePath] : path

  if (query) {
    const params = new URLSearchParams(query)
    const tab = params.get('tab')
    const section = params.get('section')
    if (tab) {
      label += ` → ${tab.charAt(0).toUpperCase() + tab.slice(1).replace(/-/g, ' ')}`
    }
    if (section) {
      label += ` → ${section.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')}`
    }
  }

  return label
}

export function useHelpChatStreaming({ chatId, onMessageComplete }: UseHelpChatStreamingOptions) {
  const [state, setState] = useState<StreamingState>({
    isStreaming: false,
    isExecutingTools: false,
    streamingContent: '',
    streamingParticipantId: null,
    streamingNavigationLinks: [],
    suggestedLinks: [],
    error: null,
  })
  const abortRef = useRef<AbortController | null>(null)

  // Use refs for callbacks so the streaming loop always calls the latest version,
  // even if the component re-renders with new closures during streaming
  const onMessageCompleteRef = useRef(onMessageComplete)
  useEffect(() => { onMessageCompleteRef.current = onMessageComplete }, [onMessageComplete])

  const sendMessage = useCallback(async (content: string, overrideChatId?: string) => {
    const effectiveChatId = overrideChatId || chatId
    if (!effectiveChatId) return

    // Abort any existing stream
    abortRef.current?.abort()
    const abortController = new AbortController()
    abortRef.current = abortController

    setState({
      isStreaming: true,
      isExecutingTools: false,
      streamingContent: '',
      streamingParticipantId: null,
      streamingNavigationLinks: [],
      suggestedLinks: [],
      error: null,
    })

    try {
      const res = await fetch(`/api/v1/help-chats/${effectiveChatId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
        signal: abortController.signal,
      })

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'Failed to send message' }))
        throw new Error(errorSentence(errorData) ?? `HTTP ${res.status}`)
      }

      let currentContent = ''
      const collectedLinks: NavigationLink[] = []
      const collectedSuggestions: NavigationLink[] = []

      const outcome = await readFrameStream(res, (frame) => {
        switch (frame.kind) {
          // Content chunk
          case 'content': {
            if (!frame.text) return
            currentContent += frame.text
            setState(prev => ({
              ...prev,
              isExecutingTools: false,
              streamingContent: currentContent,
            }))
            return
          }

          // Turn start (multi-character)
          case 'turnStart': {
            const { participantId } = frame
            currentContent = '' // Reset for new character
            setState(prev => ({
              ...prev,
              streamingContent: '',
              streamingParticipantId: participantId,
            }))
            return
          }

          // Done event
          case 'done': {
            const messageId = frame.messageId
            currentContent = '' // Reset for potential next character
            setState(prev => ({
              ...prev,
              streamingContent: '',
            }))
            if (messageId) {
              onMessageCompleteRef.current?.(messageId)
            }
            return
          }

          case 'toolResult': {
            if (!frame.success) return

            // Navigate result (from help_navigate tool) — collect as a link
            if (frame.name === 'help_navigate') {
              try {
                const result = toolResultPayload(frame) as { url?: string; navigationUrl?: string } | null
                const navUrl = result?.url || result?.navigationUrl
                if (navUrl) {
                  const link: NavigationLink = {
                    url: navUrl,
                    label: labelFromUrl(navUrl),
                  }
                  // Avoid duplicates
                  if (!collectedLinks.some(l => l.url === link.url)) {
                    collectedLinks.push(link)
                    setState(prev => ({
                      ...prev,
                      streamingNavigationLinks: [...collectedLinks],
                    }))
                  }
                }
              } catch { /* ignore */ }
            }

            // Search results (from help_search tool) — extract URLs as suggested links
            if (frame.name === 'help_search') {
              try {
                const result = toolResultPayload(frame) as { results?: unknown } | unknown[] | null
                const results = (result && !Array.isArray(result) ? result.results : undefined) || result
                if (Array.isArray(results)) {
                  for (const item of results as Array<{ url?: unknown; title?: string } | null>) {
                    const url = item?.url
                    if (url && typeof url === 'string' && url.startsWith('/')) {
                      // Skip if already in nav links or suggestions
                      if (!collectedLinks.some(l => l.url === url) &&
                          !collectedSuggestions.some(l => l.url === url)) {
                        collectedSuggestions.push({
                          url,
                          label: item?.title || labelFromUrl(url),
                        })
                      }
                    }
                  }
                  if (collectedSuggestions.length > 0) {
                    setState(prev => ({
                      ...prev,
                      suggestedLinks: [...collectedSuggestions],
                    }))
                  }
                }
              } catch { /* ignore */ }
            }
            return
          }

          // Status frames (tool execution) — clear intermediate content
          // so the user sees a "working" indicator instead of stale text
          case 'status':
            currentContent = ''
            setState(prev => ({
              ...prev,
              isExecutingTools: true,
              streamingContent: '',
            }))
            return

          // Error
          case 'error': {
            const message = frame.message
            setState(prev => ({
              ...prev,
              error: message,
              isStreaming: false,
            }))
            return true
          }

          // Chain complete
          case 'chainComplete':
            setState(prev => ({
              ...prev,
              isStreaming: false,
              streamingContent: '',
            }))
            return true

          default:
            return
        }
      })
      if (outcome === 'stopped') return

      // Stream ended normally
      setState(prev => ({
        ...prev,
        isStreaming: false,
        streamingContent: '',
      }))
    } catch (error) {
      if ((error as Error).name === 'AbortError') return
      setState(prev => ({
        ...prev,
        isStreaming: false,
        error: getErrorMessage(error, 'Failed to send message'),
      }))
    }
  }, [chatId])

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort()
    setState(prev => ({
      ...prev,
      isStreaming: false,
      streamingContent: '',
    }))
  }, [])

  return {
    ...state,
    sendMessage,
    stopStreaming,
  }
}
