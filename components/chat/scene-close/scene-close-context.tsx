'use client'

/**
 * The Salon's scene-close context: which messages may be closed through (those
 * after the latest close), and the two acts a message's icon row offers. The
 * message rows and the transcript list read it instead of threading props
 * through every layer between the view and the row.
 *
 * @module components/chat/scene-close/scene-close-context
 */

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { SceneCloseView } from '@/lib/hooks/use-scene-closes'

export interface SceneCloseContextValue {
  closes: SceneCloseView[]
  /** Whether a message lies after the latest close. */
  isClosable: (message: { id: string; createdAt?: string | null }) => boolean
  onCloseThrough: (messageId: string) => void
  onDismissBefore: (messageId: string) => void
  onRemoveClose: (close: SceneCloseView) => Promise<void>
  /** Character names by id, for the record's witness lists. */
  characterNames: ReadonlyMap<string, string>
}

const SceneCloseContext = createContext<SceneCloseContextValue | null>(null)

export function SceneCloseProvider({
  closes,
  onCloseThrough,
  onDismissBefore,
  onRemoveClose,
  characterNames,
  children,
}: Omit<SceneCloseContextValue, 'isClosable'> & { children: ReactNode }) {
  const value = useMemo<SceneCloseContextValue>(() => {
    const latest = closes[closes.length - 1]
    const latestAt = latest ? Date.parse(latest.throughAt) : NaN
    return {
      closes,
      isClosable: (message) => {
        if (!latest) return true
        if (message.id === latest.throughMessageId) return false
        const at = message.createdAt ? Date.parse(message.createdAt) : NaN
        return Number.isFinite(at) && Number.isFinite(latestAt) ? at > latestAt : false
      },
      onCloseThrough,
      onDismissBefore,
      onRemoveClose,
      characterNames,
    }
  }, [closes, onCloseThrough, onDismissBefore, onRemoveClose, characterNames])
  return <SceneCloseContext.Provider value={value}>{children}</SceneCloseContext.Provider>
}

/** The context, or null outside a Salon that offers closing. */
export function useSceneCloseContext(): SceneCloseContextValue | null {
  return useContext(SceneCloseContext)
}

/**
 * Where each close's divider goes: after the message it closed through, or
 * (when that message is not in the shown list) after the last shown message at
 * or before its time. Keyed by the message id the divider follows.
 */
export function closeDividersByMessage(
  closes: readonly SceneCloseView[],
  messages: ReadonlyArray<{ id: string; createdAt?: string | null }>,
): Map<string, SceneCloseView[]> {
  const out = new Map<string, SceneCloseView[]>()
  const ids = new Set(messages.map(m => m.id))
  for (const close of closes) {
    let anchor: string | null = ids.has(close.throughMessageId) ? close.throughMessageId : null
    if (!anchor) {
      const at = Date.parse(close.throughAt)
      for (const m of messages) {
        const ms = m.createdAt ? Date.parse(m.createdAt) : NaN
        if (Number.isFinite(ms) && ms <= at) anchor = m.id
      }
    }
    if (!anchor) continue
    out.set(anchor, [...(out.get(anchor) ?? []), close])
  }
  return out
}
