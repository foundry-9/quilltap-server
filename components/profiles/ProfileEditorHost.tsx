'use client'

/**
 * The one door to the profile editors (refactor 4.17 profile kernel, §5.13).
 * `ProfileEditorHost` holds the editor that is open, if any, and
 * `useProfileEditor()` opens one:
 *
 * - `openNew(kind, { provider? })` — a new connection, image or embedding
 *   profile, its provider chosen when a provider's card asked;
 * - `openEdit(kind, profile)` — a stored one.
 *
 * After a save the host refreshes the kind's list and the keys everywhere
 * they are shown (`useInvalidateProfileLists`). Each opening mounts a fresh
 * editor (#294); the editor's dialog is `BaseModal`, which portals to
 * `document.body`.
 *
 * A host inside another host passes through, so every opener on screen
 * together shares one: the Providers card mounts one around both its views,
 * and each "By kind" list mounts its own for when it is shown alone (a
 * flattened search result, a test).
 *
 * @module components/profiles/ProfileEditorHost
 */

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { useInvalidateProfileLists } from '@/lib/hooks/use-profiles'
import { PROFILE_KIND_INFO, type ProfileKind } from '@/lib/profiles/kinds'
import { ProfileEditor, type ProfileEditorRequest, type ProfileRowOfKind } from './ProfileEditor'

export interface ProfileEditorApi {
  /** Open a new profile of `kind`, with `provider` chosen when given. */
  openNew: (kind: ProfileKind, options?: { provider?: string }) => void
  /** Open a stored profile of `kind` for editing. */
  openEdit: <K extends ProfileKind>(kind: K, profile: ProfileRowOfKind[K]) => void
}

const ProfileEditorContext = createContext<ProfileEditorApi | null>(null)

/** Open a profile editor. Call it inside a `ProfileEditorHost`. */
export function useProfileEditor(): ProfileEditorApi {
  const api = useContext(ProfileEditorContext)
  if (!api) throw new Error('useProfileEditor() needs a ProfileEditorHost above it')
  return api
}

export function ProfileEditorHost({ children }: { children: ReactNode }) {
  const outer = useContext(ProfileEditorContext)
  if (outer) return <>{children}</>
  return <OwnProfileEditorHost>{children}</OwnProfileEditorHost>
}

function OwnProfileEditorHost({ children }: { children: ReactNode }) {
  const invalidate = useInvalidateProfileLists()
  const [open, setOpen] = useState<{ request: ProfileEditorRequest; seq: number } | null>(null)

  const openNew = useCallback((kind: ProfileKind, options: { provider?: string } = {}) => {
    setOpen((prev) => ({
      request: { kind, profile: null, provider: options.provider } as ProfileEditorRequest,
      seq: (prev?.seq ?? 0) + 1,
    }))
  }, [])

  const openEdit = useCallback(<K extends ProfileKind>(kind: K, profile: ProfileRowOfKind[K]) => {
    setOpen((prev) => ({
      request: { kind, profile } as ProfileEditorRequest,
      seq: (prev?.seq ?? 0) + 1,
    }))
  }, [])

  const api = useMemo<ProfileEditorApi>(() => ({ openNew, openEdit }), [openNew, openEdit])

  const close = useCallback(() => setOpen(null), [])
  const kind = open?.request.kind
  const saved = useCallback(() => {
    if (!kind) return
    void invalidate(PROFILE_KIND_INFO[kind].queryKeysNamespace, 'apiKeys')
  }, [invalidate, kind])

  return (
    <ProfileEditorContext.Provider value={api}>
      {children}
      {open && <ProfileEditor key={open.seq} request={open.request} onClose={close} onSaved={saved} />}
    </ProfileEditorContext.Provider>
  )
}
