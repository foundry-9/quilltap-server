'use client'

/**
 * Files Card
 *
 * A project's own store, in the card itself as a compact Library list
 * (`LibraryBrowser` with `projectFilesView`, refactor 4.17 spec 7 §5.10):
 * the rows and ⋮ menu of the Files page, Upload here into the folder being
 * browsed. **Browse All Files** opens the same view in a dialog with room to
 * work.
 */

import { useState } from 'react'
import { LibraryBrowser } from '@/components/library/LibraryBrowser'
import { useLibrarySource } from '@/components/library/useLibrarySource'
import { projectFilesView } from '@/lib/library/views'
import { BaseModal } from '@/components/ui/BaseModal'
import { CollapsibleCard } from '@/components/ui/CollapsibleCard'
import { Icon } from '@/components/ui/icon'

interface FilesCardProps {
  expanded: boolean
  onToggle: () => void
  projectId: string
}

export function FilesCard({ expanded, onToggle, projectId }: FilesCardProps) {
  const [showBrowser, setShowBrowser] = useState(false)
  const view = projectFilesView(projectId)
  // The count the card's header shows; the browser below reads the same queries.
  const { entries, storeId, resolving } = useLibrarySource(view)
  const description = resolving
    ? 'Finding the project’s files…'
    : storeId
      ? `${entries.length} file${entries.length !== 1 ? 's' : ''}`
      : 'No document store of its own'

  return (
    <>
      <CollapsibleCard
        icon={<Icon name="folder" className="w-5 h-5 qt-text-primary" />}
        title="Files"
        description={description}
        isOpen={expanded}
        onOpenChange={() => onToggle()}
      >
        <div className="p-2">
          <LibraryBrowser view={view} scrollList />
        </div>
        <div className="p-2 border-t qt-border-default flex gap-2">
          <button
            type="button"
            onClick={() => setShowBrowser(true)}
            className="flex-1 qt-button qt-button-secondary text-sm"
          >
            Browse All Files
          </button>
        </div>
      </CollapsibleCard>

      <BaseModal
        isOpen={showBrowser}
        onClose={() => setShowBrowser(false)}
        title="Project Files"
        maxWidth="3xl"
        closeOnClickOutside={false}
        showCloseButton={true}
      >
        <div className="min-h-[400px] p-2">
          <LibraryBrowser view={view} scrollList />
        </div>
      </BaseModal>
    </>
  )
}
