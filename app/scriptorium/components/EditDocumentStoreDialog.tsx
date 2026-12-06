'use client'

/**
 * Edit Document Store Dialog
 *
 * Modal dialog for editing an existing document store.
 */

import { useId, useState } from 'react'
import { BaseModal, ModalTitle } from '@/components/ui/BaseModal'
import { DirectoryPicker } from './DirectoryPicker'
import type { DocumentStore, UpdateDocumentStoreData } from '../types'

interface EditDocumentStoreDialogProps {
  store: DocumentStore | null
  onClose: () => void
  onSubmit: (id: string, data: UpdateDocumentStoreData) => void
}

function parsePatterns(raw: string): string[] {
  return raw.split(',').map(p => p.trim()).filter(Boolean)
}

function samePatterns(a: string[], b: string[] | undefined): boolean {
  const other = b ?? []
  return a.length === other.length && a.every((p, i) => p === other[i])
}

/**
 * Seeds its form state from `store` once, on mount — so a caller that keeps
 * it mounted must give it `key={store.id}` (or mount it only while a store is
 * being edited), or the form keeps the first store's values.
 */
export function EditDocumentStoreDialog({ store, onClose, onSubmit }: EditDocumentStoreDialogProps) {
  const fieldId = useId()
  // A folder-backed store may be relabelled between Filesystem and Obsidian.
  // Whether the documents live in a folder or in the database is not a
  // setting: Convert and Deconvert move them, and the server refuses a change
  // made here.
  const [mountType, setMountType] = useState<'filesystem' | 'obsidian' | 'database'>(store?.mountType || 'filesystem')
  const [storeType, setStoreType] = useState<'documents' | 'character'>(store?.storeType || 'documents')
  const [basePath, setBasePath] = useState(store?.basePath || '')
  const [enabled, setEnabled] = useState(store?.enabled ?? true)

  if (!store) return null

  const isDatabaseBacked = store.mountType === 'database'

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const formData = new FormData(e.currentTarget)
    const name = formData.get('name') as string
    const includeStr = (formData.get('includePatterns') as string) ?? ''
    const excludeStr = (formData.get('excludePatterns') as string) ?? ''

    // Send only what changed (#169): a field the operator never touched must
    // not be re-sent, so an edit can never re-enable a disabled store or
    // reclassify its type by accident.
    const data: UpdateDocumentStoreData = {}
    if (name !== store.name) data.name = name
    if (mountType !== store.mountType) data.mountType = mountType
    if (storeType !== store.storeType) data.storeType = storeType
    if (enabled !== store.enabled) data.enabled = enabled
    const nextBasePath = isDatabaseBacked ? '' : basePath
    if (nextBasePath !== (store.basePath ?? '')) data.basePath = nextBasePath

    if (!isDatabaseBacked) {
      // An emptied field is sent as an empty list, so patterns can be cleared.
      const includePatterns = parsePatterns(includeStr)
      const excludePatterns = parsePatterns(excludeStr)
      if (!samePatterns(includePatterns, store.includePatterns)) data.includePatterns = includePatterns
      if (!samePatterns(excludePatterns, store.excludePatterns)) data.excludePatterns = excludePatterns
    }

    onSubmit(store.id, data)
  }

  return (
    <BaseModal
      isOpen={!!store}
      onClose={onClose}
      headerless
      className="p-6"
      bodyClassName="overflow-y-auto"
     
      closeOnClickOutside={false}
    >
      <ModalTitle className="qt-dialog-title mb-4">Edit Document Store</ModalTitle>
      <form onSubmit={handleSubmit}>
        <div className="mb-4">
          <label htmlFor={`${fieldId}-f0`} className="qt-label mb-2 block">Name</label>
          <input
            id={`${fieldId}-f0`}
            type="text"
            name="name"
            required
            maxLength={200}
            defaultValue={store.name}
            className="qt-input"
          />
          {store.formerNames && store.formerNames.length > 0 && (
            <p className="mt-1 qt-text-xs qt-text-secondary">
              Formerly {store.formerNames.map((former) => `“${former}”`).join(', ')}. Addresses written under an
              old name still find their way here, until some other store takes that name for its own.
            </p>
          )}
        </div>

        <div className="mb-4">
          <label htmlFor={`${fieldId}-f1`} className="qt-label mb-2 block">Contents</label>
          <select
            id={`${fieldId}-f1`}
            name="storeType"
            value={storeType}
            onChange={(e) => setStoreType(e.target.value as 'documents' | 'character')}
            className="qt-input"
          >
            <option value="documents">Documents — general notes, references, research</option>
            <option value="character">Character — character sheets and related material</option>
          </select>
        </div>

        {!isDatabaseBacked && (
          <div className="mb-4">
            <label className="qt-label mb-2 block">Path</label>
            <DirectoryPicker
              value={basePath}
              onChange={setBasePath}
              required
              placeholder="/path/to/documents"
            />
            <p className="mt-1 text-xs qt-text-secondary">Absolute filesystem path to the document directory</p>
          </div>
        )}

        <div className="mb-4">
          <label className="qt-label mb-2 block">Type</label>
          {isDatabaseBacked ? (
            <p className="qt-text-xs qt-text-secondary">
              Database-backed. This store keeps its documents within Quilltap&apos;s own ledgers, and so has no
              path and no patterns. To set them down in a folder instead, close this dialog and use Deconvert.
            </p>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="mountType"
                    value="filesystem"
                    checked={mountType === 'filesystem'}
                    onChange={() => setMountType('filesystem')}
                    className="qt-radio"
                  />
                  <span className="qt-body">Filesystem</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="mountType"
                    value="obsidian"
                    checked={mountType === 'obsidian'}
                    onChange={() => setMountType('obsidian')}
                    className="qt-radio"
                  />
                  <span className="qt-body">Obsidian Vault</span>
                </label>
              </div>
              <p className="mt-2 qt-text-xs qt-text-secondary">
                To gather these documents into Quilltap&apos;s own ledgers, close this dialog and use Convert.
              </p>
            </>
          )}
        </div>

        <div className="mb-4">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="qt-checkbox"
            />
            <span className="qt-label">Enabled</span>
          </label>
          <p className="mt-1 text-xs qt-text-secondary">Disabled stores won&apos;t be scanned or searched</p>
        </div>

        {!isDatabaseBacked && (
          <>
            <div className="mb-4">
              <label htmlFor={`${fieldId}-f2`} className="qt-label mb-2 block">Include Patterns</label>
              <input
                id={`${fieldId}-f2`}
                type="text"
                name="includePatterns"
                defaultValue={store.includePatterns.join(', ')}
                className="qt-input"
              />
              <p className="mt-1 text-xs qt-text-secondary">Comma-separated glob patterns for files to include</p>
            </div>

            <div className="mb-4">
              <label htmlFor={`${fieldId}-f3`} className="qt-label mb-2 block">Exclude Patterns</label>
              <input
                id={`${fieldId}-f3`}
                type="text"
                name="excludePatterns"
                defaultValue={store.excludePatterns.join(', ')}
                className="qt-input"
              />
              <p className="mt-1 text-xs qt-text-secondary">Comma-separated glob patterns for files/directories to exclude</p>
            </div>
          </>
        )}

        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className="qt-button-secondary">
            Cancel
          </button>
          <button type="submit" className="qt-button-primary">
            Save Changes
          </button>
        </div>
      </form>
    </BaseModal>
  )
}
