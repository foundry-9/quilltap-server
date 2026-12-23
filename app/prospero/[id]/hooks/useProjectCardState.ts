'use client'

/**
 * useProjectCardState Hook
 *
 * Manages the expanded/collapsed state of project detail cards.
 * On first visit to a project, all cards are expanded.
 * On subsequent visits, all cards are collapsed by default.
 *
 * @module app/prospero/[id]/hooks/useProjectCardState
 */

import { useState, useCallback } from 'react'
import { allProjectCards, projectVisitedKey, type ProjectCardState } from '@/lib/projects/project-page'

interface UseProjectCardStateReturn {
  cardState: ProjectCardState
  toggleCard: (card: keyof ProjectCardState) => void
}

/**
 * Get initial card state based on whether user has visited this project before
 */
function getInitialState(projectId: string): ProjectCardState {
  // Only check localStorage on client
  if (typeof window === 'undefined') {
    return allProjectCards(true)
  }

  const storageKey = projectVisitedKey(projectId)
  const hasVisited = localStorage.getItem(storageKey)

  if (hasVisited) {
    // Not first visit - collapse all cards
    return allProjectCards(false)
  }

  // First visit - keep cards expanded and mark as visited
  localStorage.setItem(storageKey, 'true')
  return allProjectCards(true)
}

export function useProjectCardState(projectId: string): UseProjectCardStateReturn {
  // Use lazy initializer to get state from localStorage on first render
  const [cardState, setCardState] = useState<ProjectCardState>(() => getInitialState(projectId))

  const toggleCard = useCallback((card: keyof ProjectCardState) => {
    setCardState(prev => ({ ...prev, [card]: !prev[card] }))
  }, [])

  return {
    cardState,
    toggleCard,
  }
}
