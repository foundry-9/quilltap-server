/**
 * Search & Replace Route — redirects into the tabbed workspace's
 * Search & Replace tab.
 */

import { redirectToWorkspaceTab } from '@/lib/navigation/workspace-redirect'

export default function SearchReplacePage() {
  return redirectToWorkspaceTab('search-replace')
}
