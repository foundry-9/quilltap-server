'use client'

/**
 * useTabTitle — a view tells its workspace tab what it shows.
 *
 * A tab is opened with its kind's default label ("Conversation", "Character")
 * because the opener has an id, not a name. The view that loads the entity
 * calls this with {@link entityTabTitle}`(kind, name)`; the tab follows every
 * rename the view learns through its query. The title is persisted with the
 * layout, so a reload shows the last known title at once; a restored tab that
 * has not been shown yet keeps it until its view mounts.
 *
 * Does nothing outside the workspace (a full-page route) or while `title` is
 * empty. The reducer ignores an unchanged title.
 *
 * @module components/workspace/useTabTitle
 */

import { useEffect } from 'react'
import { useTabTitleSetter } from '@/components/providers/workspace-provider'
import { useWorkspaceTabId } from './workspace-tab-context'

export function useTabTitle(title: string | null | undefined): void {
  const tabId = useWorkspaceTabId()
  const setTabTitle = useTabTitleSetter()

  useEffect(() => {
    if (!tabId || !setTabTitle || !title) return
    setTabTitle(tabId, title)
  }, [tabId, setTabTitle, title])
}
