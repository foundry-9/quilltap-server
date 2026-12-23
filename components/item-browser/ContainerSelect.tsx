'use client'

/**
 * The container `<select>` of a tiered browser (the wardrobe's, the
 * Inventory's) and of its Move / Copy to another tier dialogs: Characters,
 * General, Projects, Groups, each an `<optgroup>`, every option's value the
 * container's encoded key (`scope:id`). Containers named in `exclude` (an
 * item's own home, in a transfer) are left out; an empty group is dropped.
 *
 * @module components/item-browser/ContainerSelect
 */

import { containerOptionGroups, type ContainerCatalogue } from '@/lib/folder-browser/container-catalogue'

export interface ContainerSelectProps {
  id: string
  /** The encoded key of the chosen container, or `''`. */
  value: string
  onChange: (key: string) => void
  catalogue: Pick<ContainerCatalogue, 'characters' | 'projects' | 'groups'>
  /** The General option's name, e.g. `Quilltap General`. */
  generalName: string
  /** Shown (disabled) while nothing is chosen. */
  placeholder: string
  /** Encoded keys to leave out. */
  exclude?: readonly string[]
  className?: string
  disabled?: boolean
}

export function ContainerSelect({
  id,
  value,
  onChange,
  catalogue,
  generalName,
  placeholder,
  exclude = [],
  className = 'qt-select w-full',
  disabled,
}: ContainerSelectProps) {
  const groups = containerOptionGroups(catalogue, generalName, exclude)

  return (
    <select id={id} className={className} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {!value && (
        <option value="" disabled>
          {placeholder}
        </option>
      )}
      {groups.map((g) => (
        <optgroup key={g.label} label={g.label}>
          {g.options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.name}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  )
}
