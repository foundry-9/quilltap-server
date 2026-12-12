'use client'

/**
 * The Library browser in pick mode, inside a `BaseModal` (refactor 4.17
 * spec 7 §5.10). The caller hands it the views to choose between (a
 * character's Photo Album and Avatar Rolls and "All photos", say); a choice
 * above the browser switches between them, and opening a file picks it
 * (`onPick`). Each view's ⋮ menus stay, so housekeeping can be done without
 * leaving the picker.
 *
 * @module components/library/LibraryPickerModal
 */

import { useEffect, useState, type ReactNode } from 'react'
import { BaseModal } from '@/components/ui/BaseModal'
import { SegmentedRadioGroup, segmentedButtonClass } from '@/components/ui/SegmentedRadioGroup'
import type { LibraryView } from '@/lib/library/views'
import { LibraryBrowser } from './LibraryBrowser'
import type { LibraryEntry } from './useLibrarySource'

/** One view the picker offers, under the label its choice shows. */
export interface LibraryPickerChoice {
  key: string
  label: string
  view: LibraryView
}

export interface LibraryPickerModalProps {
  isOpen: boolean
  onClose: () => void
  title: string
  subtitle?: ReactNode
  /** The views to choose between; the first is shown when the picker opens (unless `initialKey`). */
  choices: readonly LibraryPickerChoice[]
  /** The choice to open on. */
  initialKey?: string
  /** A file was opened: the pick. */
  onPick: (entry: LibraryEntry) => void
  /** Extra header controls (an Import Image button). */
  headerActions?: ReactNode
  /** The footer, left of Cancel (a Clear Avatar button). */
  footerStart?: ReactNode
  /** Told when a picture here became the character's avatar through a ⋮ menu. */
  onAvatarChange?: () => void
}

export function LibraryPickerModal({
  isOpen,
  onClose,
  title,
  subtitle,
  choices,
  initialKey,
  onPick,
  headerActions,
  footerStart,
  onAvatarChange,
}: LibraryPickerModalProps) {
  const [chosenKey, setChosenKey] = useState<string | null>(initialKey ?? null)

  // Each opening starts on the choice asked for (or the first).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on open; the modal stays mounted closed
    if (isOpen) setChosenKey(initialKey ?? null)
  }, [isOpen, initialKey])

  const chosen = choices.find((c) => c.key === chosenKey) ?? choices[0] ?? null

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      maxWidth="4xl"
      dirty={false}
      headerActions={headerActions}
      footerClassName="qt-dialog-footer-default flex justify-between items-center gap-3"
      footer={
        <>
          <div>{footerStart}</div>
          <button type="button" onClick={onClose} className="qt-button qt-button-secondary">
            Cancel
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {choices.length > 1 && chosen && (
          <SegmentedRadioGroup
            options={choices.map((c) => ({ value: c.key, label: c.label }))}
            value={chosen.key}
            onSelect={setChosenKey}
            ariaLabel="Show pictures from"
            className="flex flex-wrap gap-1"
            optionClassName={segmentedButtonClass('sm')}
          />
        )}
        {chosen && (
          <div className="min-h-[40cqh]">
            <LibraryBrowser key={chosen.key} view={chosen.view} onPickFile={onPick} onAvatarChange={onAvatarChange} scrollList />
          </div>
        )}
      </div>
    </BaseModal>
  )
}
