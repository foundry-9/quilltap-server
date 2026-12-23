/**
 * The words a Library view uses where the store browser's are not right: what
 * it says while its store is looked up or missing, its root's name, its search
 * box and its empty line. One copy for both UIs.
 *
 * @module lib/library/wording
 */

import { storeRefKind, type LibraryView } from '@/lib/library/views'

/** How the lookup of a view's store stands. */
export interface StoreLookup {
  storeId: string | null
  resolving: boolean
  unreachable: boolean
}

/** What a view whose store must be looked up says while it is, and when it cannot be found. */
const STORE_NOTICES: Record<'uploads' | 'project' | 'character', { resolving: string; unreachable: string; missing: string }> = {
  uploads: {
    resolving: 'Fetching Quilltap Uploads…',
    unreachable: 'Quilltap Uploads could not be reached just now.',
    missing: 'Quilltap Uploads has not been built yet. A restart of Quilltap ought to raise it.',
  },
  project: {
    resolving: 'Finding the project\'s shelves…',
    unreachable: 'The project’s document store could not be reached just now.',
    missing: 'This project has no document store of its own.',
  },
  character: {
    resolving: 'Finding the character’s vault…',
    unreachable: 'The character’s vault could not be reached just now.',
    missing: 'This character has no vault yet, so there is no album to show. Save any of their particulars once to provision one.',
  },
}

/** The line shown in the browser's place while its store is looked up or missing; null once there is something to browse. */
export function storeNotice(view: LibraryView, source: StoreLookup): string | null {
  if (view.source.kind !== 'store') return null
  const kind = storeRefKind(view.source.store)
  if (kind === 'id') return null
  const notices = STORE_NOTICES[kind]
  if (source.resolving) return notices.resolving
  if (source.unreachable) return notices.unreachable
  if (!source.storeId) return notices.missing
  return null
}

/** The words a view uses where the store browser's are not right. */
export function viewWording(view: LibraryView): { root: string | null; search: string; empty: string } {
  const rollup = view.source.kind === 'photo-albums' && !view.source.album
  switch (view.id) {
    case 'photos':
      return {
        root: rollup ? 'My Photos' : null,
        search: rollup ? 'Search by prompt, caption, scene, or tag…' : 'Search this album…',
        empty: rollup
          ? 'Nothing pinned to the wall yet. Save an image from any chat with Save image and it appears here.'
          : 'Nothing filed in this album yet.',
      }
    case 'character-album':
      return { root: 'Photo Album', search: 'Search this album…', empty: 'No photos in the album yet.' }
    case 'avatar-rolls':
      return { root: 'Avatar Rolls', search: 'Search the avatar rolls…', empty: 'No avatar rolls yet.' }
    default:
      return { root: null, search: 'Search this store…', empty: '' }
  }
}
