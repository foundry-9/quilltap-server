'use client'

/**
 * The Providers card (Connections group).
 *
 * Two views over the same lists:
 * - **By provider** (default): one collapsible card per configured provider,
 *   with its keys and every profile that uses it (`ProvidersByProvider`).
 * - **By kind**: the four kind cards as they always were — API Keys,
 *   Connection Profiles, Image Profiles, Embedding Profiles.
 *
 * The four kind cards are registered as hosted by this card
 * (`hostedBy: 'providers'`), so a deep link to one of them (`?section=
 * image-profiles`) arrives as `focusCard` and switches to *By kind* with that
 * card open. The view choice is a per-browser convenience in localStorage.
 *
 * Both views open profiles through one profile editor host
 * (`ProfileEditorHost`, mounted here around them), so the editor a provider
 * card opens and the one a kind card opens are the same editor.
 *
 * @module components/settings/cards/providers-card
 */

import { useCallback, useState, useSyncExternalStore } from 'react'
import { CollapsibleCard } from '@/components/ui/CollapsibleCard'
import { PROVIDERS_VIEW_STORAGE_KEY, type ProvidersView } from '@/lib/settings/provider-groups'
import { hostedCardsOf } from '@/lib/settings/registry'
import { PersonaBadge } from '@/components/settings/PersonaBadge'
import { SETTINGS_CARD_COMPONENTS } from '@/components/settings/cards'
import { ProvidersByProvider } from './providers-by-provider'
import { ProfileEditorHost } from '@/components/profiles/ProfileEditorHost'

export { PROVIDERS_VIEW_STORAGE_KEY }
export type { ProvidersView }

const listeners = new Set<() => void>()

function readStoredView(): ProvidersView {
  try {
    return window.localStorage.getItem(PROVIDERS_VIEW_STORAGE_KEY) === 'kind' ? 'kind' : 'provider'
  } catch {
    return 'provider'
  }
}

function writeStoredView(view: ProvidersView) {
  try {
    window.localStorage.setItem(PROVIDERS_VIEW_STORAGE_KEY, view)
  } catch {
    // Storage unavailable (private window, blocked site data): the toggle still works for this visit.
  }
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function useStoredView(): [ProvidersView, (v: ProvidersView) => void] {
  const view = useSyncExternalStore(subscribe, readStoredView, () => 'provider' as const)
  return [view, writeStoredView]
}

export interface ProvidersCardProps {
  /** A hosted card to open (a deep link or search target); forces the *By kind* view. */
  focusCard?: string | null
  /** A provider whose card to open (the missing-key attention chip); forces the *By provider* view. */
  focusProvider?: string | null
  /** Search terms to mark in the hosted cards' titles. */
  highlight?: string[]
}

export function ProvidersCard({ focusCard, focusProvider, highlight }: ProvidersCardProps) {
  const [storedView, setStoredView] = useStoredView()
  const hosted = hostedCardsOf('providers')
  const focusIsHosted = !!focusCard && hosted.some((c) => c.id === focusCard)
  // A deep link to a kind card wins until the user picks a view themselves — and a new target
  // (another chip or link arriving while the card is open) wins again (#287).
  const [overridden, setOverridden] = useState(false)
  const focusKey = `${focusCard ?? ''}|${focusProvider ?? ''}`
  const [seenFocusKey, setSeenFocusKey] = useState(focusKey)
  if (focusKey !== seenFocusKey) {
    setSeenFocusKey(focusKey)
    setOverridden(false)
  }
  const forced: ProvidersView | null = focusIsHosted ? 'kind' : focusProvider ? 'provider' : null
  const view: ProvidersView = forced && !overridden ? forced : storedView

  const choose = useCallback(
    (next: ProvidersView) => {
      setOverridden(true)
      setStoredView(next)
    },
    [setStoredView],
  )

  return (
    <ProfileEditorHost>
      <div className="space-y-4">
        <div className="qt-tab-group inline-flex" role="group" aria-label="Arrange providers">
          <button
            type="button"
            className={`qt-tab ${view === 'provider' ? 'qt-tab-active' : ''}`}
            aria-pressed={view === 'provider'}
            onClick={() => choose('provider')}
          >
            By provider
          </button>
          <button
            type="button"
            className={`qt-tab ${view === 'kind' ? 'qt-tab-active' : ''}`}
            aria-pressed={view === 'kind'}
            onClick={() => choose('kind')}
          >
            By kind
          </button>
        </div>

        {view === 'provider' ? (
          <ProvidersByProvider focusProvider={focusProvider} />
        ) : (
          <div className="space-y-4">
            {hosted.map((card) => {
              const Body = SETTINGS_CARD_COMPONENTS[card.id]
              return (
                <CollapsibleCard
                  key={card.id}
                  title={card.title}
                  description={card.description}
                  sectionId={card.id}
                  badge={<PersonaBadge persona={card.persona} />}
                  highlight={highlight}
                  forceOpen={focusCard === card.id}
                >
                  {Body ? <Body /> : null}
                </CollapsibleCard>
              )
            })}
          </div>
        )}
      </div>
    </ProfileEditorHost>
  )
}
