'use client'

/**
 * My Photos' detail card: a picture opened from the roll-up (`photosView()`)
 * with what the roll-up says of it (refactor 4.17 spec 7, Phase 9; restored by
 * the owner's decision of 2026-12-12). The caption, the original prompt, the
 * tags, every place the content is linked and the picture's identity come from
 * the entry's `photo` (`GET /api/v1/photos`, read from the link, its meta and
 * the content's links); nothing here reads a `files` row.
 *
 * The card's Delete is the Library's own (`onDelete`, the ⋮ menu's Delete with
 * its confirmations); it is offered only when the picture's store allows it.
 *
 * @module components/library/PhotoDetailModal
 */

import { useCallback, useState, type ReactNode } from 'react'
import { BaseModal, ModalTitle } from '@/components/ui/BaseModal'
import { Icon } from '@/components/ui/icon'
import { UncensoredBadge } from '@/components/images/UncensoredBadge'
import { buildMountFileRawUrl } from '@/components/files/mountBlobUrl'
import { useShare } from '@/hooks/useShare'
import { downloadFetchedFile } from '@/lib/download-utils'
import { copyImageToClipboard } from '@/lib/clipboard-utils'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { getErrorMessage } from '@/lib/error-utils'
import type { LibraryEntry, PhotoDetail } from './useLibrarySource'

export interface PhotoDetailModalProps {
  /** A roll-up entry; its `photo` is what the card shows. */
  entry: LibraryEntry & { photo: PhotoDetail }
  onClose: () => void
  /** Delete the picture (the Library's delete, with its confirmations); absent when its store refuses. */
  onDelete?: () => void
  /** Step to the previous or next picture in the list, when there is one. */
  onPrev?: () => void
  onNext?: () => void
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="qt-text-muted mb-2 text-[11px] font-semibold uppercase tracking-wider">{title}</h3>
      <div className="space-y-1">{children}</div>
    </div>
  )
}

export function PhotoDetailModal({ entry, onClose, onDelete, onPrev, onNext }: PhotoDetailModalProps) {
  const [downloading, setDownloading] = useState(false)
  const share = useShare()
  const { photo } = entry
  const url = buildMountFileRawUrl(entry.mountPointId, entry.relativePath)
  const mimeType = entry.originalMimeType ?? 'image/webp'
  const title = photo.caption || entry.fileName

  const download = useCallback(async () => {
    setDownloading(true)
    try {
      await downloadFetchedFile(url, entry.fileName)
    } catch (error) {
      console.error('Failed to download photo:', { error: getErrorMessage(error) })
      showErrorToast('Failed to download photo')
    } finally {
      setDownloading(false)
    }
  }, [url, entry.fileName])

  const copy = useCallback(async () => {
    try {
      await copyImageToClipboard(url)
      showSuccessToast('Image copied to clipboard')
    } catch (error) {
      console.error('Failed to copy photo to clipboard:', { error: getErrorMessage(error) })
      showErrorToast('Failed to copy image to clipboard')
    }
  }, [url])

  const { count, linkers } = photo.linkSummary

  return (
    <BaseModal
      isOpen
      onClose={onClose}
      headerless
      maxWidth="5xl"
      className="relative overflow-hidden rounded-2xl border qt-border-default qt-bg-card qt-shadow-lg"
      bodyClassName=""
    >
      <header className="flex items-start justify-between gap-4 border-b qt-border-default/60 px-6 py-4">
        <div className="min-w-0">
          <ModalTitle className="qt-heading-3 truncate">{title}</ModalTitle>
          <p className="qt-text-muted mt-1 text-xs">Saved {new Date(photo.keptAt).toLocaleString()}</p>
        </div>
        <div className="flex items-center gap-2">
          {onPrev && (
            <button type="button" onClick={onPrev} aria-label="Previous photo" className="qt-button-secondary px-3 py-1">
              <Icon name="chevron-left" className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          {onNext && (
            <button type="button" onClick={onNext} aria-label="Next photo" className="qt-button-secondary px-3 py-1">
              <Icon name="chevron-right" className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="qt-button-secondary qt-text-muted px-3 py-1 text-lg leading-none"
          >
            ×
          </button>
        </div>
      </header>
      <div className="grid max-h-[calc(90cqh-9rem)] gap-6 overflow-y-auto px-6 py-5 md:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="relative flex items-start justify-center">
          <img src={url} alt={title} className="max-h-[70cqh] w-full rounded-xl object-contain qt-shadow-sm" />
          <UncensoredBadge moderation={entry.moderation} className="absolute left-2 top-2" />
        </div>
        <div className="space-y-5">
          {photo.generationPromptExcerpt && (
            <Section title="Original prompt">
              <p className="qt-text-small leading-relaxed">{photo.generationPromptExcerpt}</p>
            </Section>
          )}

          {photo.caption && (
            <Section title="Caption">
              <p className="qt-text-small leading-relaxed">{photo.caption}</p>
            </Section>
          )}

          {photo.tags.length > 0 && (
            <Section title="Tags">
              <div className="flex flex-wrap gap-1.5">
                {photo.tags.map((tag) => (
                  <span key={tag} className="qt-badge qt-badge-secondary">
                    {tag}
                  </span>
                ))}
              </div>
            </Section>
          )}

          <Section title={`Linked in ${count} ${count === 1 ? 'place' : 'places'}`}>
            <ul className="space-y-2">
              {linkers.map((linker) => (
                <li key={linker.linkId} className="rounded-lg border qt-border-default/50 qt-bg-muted/40 px-3 py-2 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate font-medium qt-text">{linker.linkedBy ?? linker.mountPointName}</span>
                    <span className="qt-badge qt-badge-secondary whitespace-nowrap text-[10px] uppercase">
                      {linker.mountStoreType === 'character' ? 'Vault' : 'Album'}
                    </span>
                  </div>
                  <p className="qt-text-muted mt-1 break-all font-mono text-xs">{linker.relativePath}</p>
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Identity">
            <p className="qt-text-muted break-all font-mono text-[11px]">sha256: {entry.sha256}</p>
            <p className="qt-text-muted break-all font-mono text-[11px]">linkId: {entry.id}</p>
          </Section>
        </div>
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t qt-border-default/60 px-6 py-4">
        <div>
          {onDelete && (
            <button type="button" className="qt-button qt-button-secondary" onClick={onDelete}>
              Delete
            </button>
          )}
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="qt-button-secondary inline-flex items-center gap-2"
            onClick={() => void download()}
            disabled={downloading}
          >
            <Icon name="download" className="h-4 w-4" aria-hidden="true" />
            {downloading ? 'Downloading…' : 'Download'}
          </button>
          <button
            type="button"
            className="qt-button-secondary inline-flex items-center gap-2"
            onClick={() => void copy()}
            title="Copy image to clipboard"
          >
            <Icon name="copy" className="h-4 w-4" aria-hidden="true" />
            Copy
          </button>
          {share.canShareFile(entry.fileName, mimeType) && (
            <button
              type="button"
              className="qt-button-secondary inline-flex items-center gap-2"
              onClick={(e) => void share.shareFile({ url, filename: entry.fileName, mimeType }, e.currentTarget)}
            >
              <Icon name="share" className="h-4 w-4" aria-hidden="true" />
              Share…
            </button>
          )}
          <button type="button" className="qt-button-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </footer>
    </BaseModal>
  )
}
