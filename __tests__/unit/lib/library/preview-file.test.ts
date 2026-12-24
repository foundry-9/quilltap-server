/**
 * A stored file as the preview components take it: its type's label and icon,
 * whether it has a thumbnail, and the request that shares it.
 */

import {
  documentShareRequest,
  fileInfoOf,
  formatFileDate,
  getFileIcon,
  getFileTypeLabel,
  supportsThumbnail,
  type ViewableEntry,
} from '@/lib/library/preview-file'

const entry: ViewableEntry = {
  id: 'f-1',
  mountPointId: 'mp 1',
  relativePath: 'trips/Trip #2.webp',
  fileName: 'Trip #2.webp',
  fileType: 'blob',
  fileSizeBytes: 42,
  originalMimeType: 'image/png',
  description: 'A view',
  createdAt: '2026-01-02T00:00:00.000Z',
  updatedAt: '2026-02-03T00:00:00.000Z',
}

describe('file type words and icons', () => {
  it.each([
    ['image/png', 'Image', '\u{1F5BC}\uFE0F'],
    ['video/mp4', 'Video', '\u{1F3AC}'],
    ['audio/ogg', 'Audio', '\u{1F3B5}'],
    ['application/pdf', 'PDF', '\u{1F4C4}'],
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Spreadsheet', '\u{1F4CA}'],
    ['application/vnd.ms-excel', 'Spreadsheet', '\u{1F4CA}'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Document', '\u{1F4DD}'],
    ['application/msword', 'Document', '\u{1F4DD}'],
    ['application/json', 'JSON', '\u{1F4DC}'],
    ['application/javascript', 'JavaScript', '\u{1F4DC}'],
    ['application/typescript', 'TypeScript', '\u{1F4DC}'],
    ['text/plain', 'Text', '\u{1F4C3}'],
    ['application/octet-stream', 'File', '\u{1F4C1}'],
  ])('calls %s a %s', (mime, label, icon) => {
    expect(getFileTypeLabel(mime)).toBe(label)
    expect(getFileIcon(mime)).toBe(icon)
  })
})

describe('supportsThumbnail', () => {
  it.each(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'IMAGE/GIF'])('draws one for %s', (mime) => {
    expect(supportsThumbnail(mime)).toBe(true)
  })

  it.each(['image/svg+xml', 'application/pdf'])('draws none for %s', (mime) => {
    expect(supportsThumbnail(mime)).toBe(false)
  })
})

describe('formatFileDate', () => {
  it('gives the date without the time', () => {
    const said = formatFileDate('2026-03-05T14:07:00.000Z')
    expect(said).toContain('2026')
    expect(said).not.toContain(':')
  })
})

describe('fileInfoOf', () => {
  it('maps a store row to the preview’s shape', () => {
    expect(fileInfoOf(entry)).toEqual({
      id: 'f-1',
      originalFilename: 'Trip #2.webp',
      filename: 'Trip #2.webp',
      mimeType: 'image/png',
      size: 42,
      category: 'DOCUMENT',
      description: 'A view',
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      mountPointId: 'mp 1',
      relativePath: 'trips/Trip #2.webp',
    })
  })

  it('reads the type from the name when the row has none, and an empty description as none', () => {
    const info = fileInfoOf({ ...entry, originalMimeType: null, description: '' })
    expect(info.mimeType).toBe('image/webp')
    expect(info.description).toBeNull()
  })
})

describe('documentShareRequest', () => {
  it('shares the raw bytes under the file’s own name', () => {
    expect(documentShareRequest(entry)).toEqual({
      url: '/api/v1/mount-points/mp%201/files/trips/Trip%20%232.webp?raw=1',
      filename: 'Trip #2.webp',
      mimeType: 'image/png',
    })
  })

  it('reads the type from the name when the row has none', () => {
    expect(documentShareRequest({ ...entry, originalMimeType: null }).mimeType).toBe('image/webp')
  })
})
