'use client'

/**
 * FileEffectFields — a filing side-effect row's fields: which store the
 * document goes into, a literal folder inside it, and templates for its
 * title and content (the content multi-line). The engine names the file
 * (`lib/pascal/file-effects.ts`), so nothing here builds a path; the folder's
 * rules arrive as draft issues from `fileFolderProblems`, and each field is
 * marked when an issue lands on it.
 *
 * @module components/custom-tools/FileEffectFields
 */

import {
  MAX_FILE_FOLDER_LENGTH,
  MAX_MESSAGE_LENGTH,
  type FileEffectStore,
} from '@/lib/pascal/custom-tool.types'
import type { DraftFileGesture } from '@/lib/pascal/tool-draft'

/** The store choices, in the order the select offers them. */
const FILE_STORES: ReadonlyArray<{ value: FileEffectStore; label: string }> = [
  { value: 'project', label: 'The chat’s project' },
  { value: 'character', label: 'The rolling character’s vault' },
  { value: 'general', label: 'Quilltap General' },
]

/** A filing field an issue can land on. */
export type FileEffectField = 'folder' | 'title' | 'content'

interface FileEffectFieldsProps {
  /** Used to give each control a stable id for its label. */
  effectId: string
  gesture: DraftFileGesture
  /** True for a field an error issue names. */
  fieldHasErrors: (field: FileEffectField) => boolean
  disabled: boolean
  onChange: (next: DraftFileGesture) => void
}

export function FileEffectFields({
  effectId,
  gesture,
  fieldHasErrors,
  disabled,
  onChange,
}: Readonly<FileEffectFieldsProps>) {
  const id = (field: string) => `wb-effect-${effectId}-file-${field}`
  const set = (partial: Partial<DraftFileGesture>) => onChange({ ...gesture, ...partial })
  const errorClass = (field: FileEffectField) => (fieldHasErrors(field) ? 'qt-input-error' : '')

  return (
    <div className="space-y-2 text-sm">
      <div className="flex items-center gap-2 flex-wrap">
        <label htmlFor={id('store')}>Store</label>
        <select
          id={id('store')}
          value={gesture.store}
          onChange={(e) => set({ store: e.target.value as FileEffectStore })}
          disabled={disabled}
          className="qt-select qt-select-sm"
        >
          {FILE_STORES.map((store) => (
            <option key={store.value} value={store.value}>
              {store.label}
            </option>
          ))}
        </select>
        <label htmlFor={id('folder')}>Folder</label>
        <input
          id={id('folder')}
          type="text"
          value={gesture.folder}
          maxLength={MAX_FILE_FOLDER_LENGTH}
          onChange={(e) => set({ folder: e.target.value })}
          placeholder="Archive Answers"
          disabled={disabled}
          className={`qt-input flex-1 min-w-48 ${errorClass('folder')}`}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={id('title')}>Title</label>
        <input
          id={id('title')}
          type="text"
          value={gesture.title}
          maxLength={MAX_MESSAGE_LENGTH}
          onChange={(e) => set({ title: e.target.value })}
          placeholder="{{params.question}}"
          disabled={disabled}
          className={`qt-input w-full ${errorClass('title')}`}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={id('content')}>Content</label>
        <textarea
          id={id('content')}
          value={gesture.content}
          maxLength={MAX_MESSAGE_LENGTH}
          rows={4}
          onChange={(e) => set({ content: e.target.value })}
          placeholder="{{llm}}"
          disabled={disabled}
          className={`qt-textarea w-full ${errorClass('content')}`}
        />
      </div>
      <p className="qt-hint">
        One document per run, filed in Markdown. The folder is written literally — no placeholders — and made
        if it is missing; the title and content are templates like a log line, and {'{{llm}}'} files the
        oracle&rsquo;s answer. The house names the file itself, from the date and the title, and never
        overwrites a thing.
      </p>
    </div>
  )
}

export default FileEffectFields
