'use client'

import { DEFAULT_COMPOSER_DOC_REFERENCES, type ChatSettings } from './types'
import { SettingsToggleRow } from './components/SettingsToggleRow'

export interface ComposerDocReferencesSettingsProps {
  settings: ChatSettings
  saving: boolean
  onChange: (value: boolean) => Promise<void>
}

export function ComposerDocReferencesSettings({
  settings,
  saving,
  onChange,
}: ComposerDocReferencesSettingsProps) {
  const enabled = settings.composerDocReferences ?? DEFAULT_COMPOSER_DOC_REFERENCES

  return (
    <SettingsToggleRow
      checked={enabled}
      disabled={saving}
      onChange={onChange}
      heading="Document references"
    >
      Type <code>#</code> and part of a file name to point a character at a document in the
      Scriptorium. References already in your text are never affected.
    </SettingsToggleRow>
  )
}
