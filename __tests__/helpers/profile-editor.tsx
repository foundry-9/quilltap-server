/**
 * Mount a profile editor the way the app does: inside `ProfileEditorHost`,
 * opened through `useProfileEditor()`. The host's editor reads the provider
 * catalogue, the stored keys and the kind's profiles through the shared list
 * queries, so a test serves `GET /api/v1/providers`, `/api/v1/api-keys` and
 * the kind's list from its `fetch` mock.
 */

import React from 'react'
import { ProfileEditorHost, useProfileEditor } from '@/components/profiles/ProfileEditorHost'
import type { ProfileRowOfKind } from '@/components/profiles/ProfileEditor'
import type { ProfileKind } from '@/lib/profiles/kinds'

type OpenRequest =
  | { kind: ProfileKind; provider?: string; profile?: undefined }
  | { [K in ProfileKind]: { kind: K; profile: ProfileRowOfKind[K]; provider?: undefined } }[ProfileKind]

function Opener({ request, label }: { request: OpenRequest; label: string }) {
  const editor = useProfileEditor()
  const open = () => {
    if (request.profile) {
      editor.openEdit(request.kind, request.profile as never)
    } else {
      editor.openNew(request.kind, { provider: request.provider })
    }
  }
  return (
    <button type="button" onClick={open}>
      {label}
    </button>
  )
}

/** A host with a button (named `label`) that opens the requested editor. */
export function ProfileEditorHarness({ request, label = 'Open editor' }: { request: OpenRequest; label?: string }) {
  return (
    <ProfileEditorHost>
      <Opener request={request} label={label} />
    </ProfileEditorHost>
  )
}
