'use client'

/**
 * Files Page
 *
 * Quilltap Uploads: the store where everything filed
 * outside a project lives. It is the Scriptorium's own folder browser
 * (`LibraryBrowser` with `filesView()`), so files here are opened, moved,
 * copied, linked and deleted exactly as in any other document store.
 */

import { LibraryBrowser } from '@/components/library/LibraryBrowser'
import { filesView } from '@/lib/library/views'
import { useSubsystemBackgroundStyle } from '@/components/providers/theme-provider'
import { StrayFilesNotice } from './StrayFilesNotice'
import { PageTitle } from '@/components/layout/PageTitle'

const FILES_VIEW = filesView()

export function FilesView() {
  const bgStyle = useSubsystemBackgroundStyle('commonplace-book')

  return (
    <div className="qt-page-container qt-text" style={bgStyle}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b qt-border-default/60 pb-6">
        <div>
          <PageTitle kind="files" className="qt-heading-1 leading-tight" />
          <p className="qt-text-small qt-text-secondary mt-1">
            Your uploads: files that belong to no project
          </p>
        </div>
      </div>

      <StrayFilesNotice />

      <div className="mt-6">
        <LibraryBrowser view={FILES_VIEW} />
      </div>

      <div className="mt-8 border qt-border-default rounded-lg p-4 qt-bg-muted/50">
        <h3 className="font-medium mb-2">About Quilltap Uploads</h3>
        <ul className="qt-text-small qt-text-secondary space-y-1 list-disc list-inside">
          <li>These are the files that belong to no project: attachments from project-less chats, pasted pictures, reports, and whatever a restore or an import brought along</li>
          <li>The Quilltap Uploads store also appears in the Scriptorium with the rest of your document stores</li>
          <li>To hand a file to a project, use Move or Copy in its menu and choose the project&apos;s store</li>
          <li>Files inside a project are browsed from the project&apos;s own page</li>
        </ul>
      </div>
    </div>
  )
}
