'use client'

/**
 * The embedding profile's own field, drawn inside `ProfileEditorShell` by
 * `EmbeddingProfileEditor`: the vector size the model should answer with.
 * (Truncation and L2 normalisation are stored on the profile and set through
 * the API; the editor has never offered them.) The re-embedding notice that
 * follows a save which changes the default is the editor's.
 *
 * @module components/profiles/EmbeddingProfileFields
 */

import { useId } from 'react'

export function EmbeddingProfileFields({
  dimensions,
  onDimensionsChange,
}: {
  dimensions: string
  onDimensionsChange: (value: string) => void
}) {
  const id = useId()
  return (
    <div>
      <label className="qt-label mb-1" htmlFor={`${id}-dimensions`}>
        Dimensions (optional)
      </label>
      <input
        id={`${id}-dimensions`}
        type="text"
        name="dimensions"
        value={dimensions}
        onChange={(e) => onDimensionsChange(e.target.value)}
        className="qt-input"
        placeholder="1536"
      />
      <p className="mt-1 qt-text-xs">Leave empty to use the model&apos;s default dimensions</p>
    </div>
  )
}
