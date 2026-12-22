'use client'

/**
 * useDictionaryFeed
 *
 * Renderer-side hook that feeds Aurora character names into the Electron
 * shell's custom spellchecker dictionary. Outside Electron (regular browser)
 * the hook is a silent no-op — it feature-detects `window.quilltap.setDictionaryWords`
 * before doing anything.
 *
 * Mount once at a long-lived layout level. Character data is global, so this
 * does not belong inside a per-chat component.
 *
 * @module lib/spellcheck/useDictionaryFeed
 */

import { useEffect } from 'react'
import { useCharactersList } from '@/lib/hooks/use-characters-list'
import { getErrorMessage } from '@/lib/error-utils'
import { tokenizeNames } from './tokenize-names'

export { tokenizeNames }

/**
 * Pushes Aurora character names to the shell dictionary whenever the
 * `/api/v1/characters` payload changes. Silent no-op outside Electron.
 */
export function useDictionaryFeed(): void {
  const { data } = useCharactersList<{ name?: string | null }>()

  useEffect(() => {
    if (typeof window === 'undefined') return
    const shell = window.quilltap
    if (typeof shell?.setDictionaryWords !== 'function') return
    if (!data) return

    const names = data
      .map((c) => c?.name)
      .filter((n): n is string => typeof n === 'string' && n.length > 0)
    const words = tokenizeNames(names)

    shell
      .setDictionaryWords(words)
      .catch((err: unknown) => {
        const message = getErrorMessage(err)
        console.error('[spellcheck-feed] push failed', { error: message })
      })
  }, [data])
}
