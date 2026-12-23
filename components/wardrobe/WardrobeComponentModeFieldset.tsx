'use client'

/**
 * "What about the components?" — the all-or-nothing choice offered when an
 * outfit is moved or copied, whether to another wardrobe
 * (`WardrobeTransferDialog`) or to a folder (`WardrobeFolderPickerDialog`).
 *
 * A move offers move / copy / leave; a copy offers copy / leave (it cannot
 * move the pieces its original still wears). `defaultComponentMode` is the
 * starting choice: an outfit that arrives without its pieces is rarely what
 * anyone meant.
 *
 * @module components/wardrobe/WardrobeComponentModeFieldset
 */

import { COMPONENT_MODE_NOTE, componentModeOptions, type ComponentMode } from '@/lib/ui/wardrobe/component-mode'

export { defaultComponentMode, type ComponentMode } from '@/lib/ui/wardrobe/component-mode'

interface WardrobeComponentModeFieldsetProps {
  mode: 'move' | 'copy'
  value: ComponentMode
  onChange: (value: ComponentMode) => void
  /** The legend — what is being carried, e.g. "This outfit bundles 3 components". */
  legend: string
  /** Where the components go, for the footnote: another wardrobe, or a folder. */
  destination: 'wardrobe' | 'folder'
  /** Distinguishes the radio group when two dialogs are mounted at once. */
  name: string
  disabled?: boolean
}

export function WardrobeComponentModeFieldset({
  mode,
  value,
  onChange,
  legend,
  destination,
  name,
  disabled = false,
}: WardrobeComponentModeFieldsetProps) {
  const options = componentModeOptions(mode)

  return (
    <fieldset>
      <legend className="text-sm qt-text-secondary mb-1">{legend}</legend>
      <div className="space-y-1">
        {options.map((option) => (
          <label key={option.value} className="flex items-center gap-2 cursor-pointer text-sm">
            <input
              type="radio"
              name={name}
              className="qt-radio"
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              disabled={disabled}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
      <p className="qt-text-xs qt-text-secondary mt-1">
        {COMPONENT_MODE_NOTE[destination]}
      </p>
    </fieldset>
  )
}
