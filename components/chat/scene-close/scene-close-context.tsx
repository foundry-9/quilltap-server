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
import { isClosableAfter, type SceneCloseView } from '@/lib/ui/salon/scene-closes'

export { closeDividersByMessage } from '@/lib/ui/salon/scene-closes'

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
    return {
      closes,
      isClosable: (message) => isClosableAfter(closes, message),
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
