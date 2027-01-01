/**
 * The pure half of the document-store browser: which viewer a file opens in
 * (`previewKindOf`, and `getPreviewType` as its caller) and which ⋮ actions a
 * row is granted (`documentFileActions` / `documentFolderActions`,
 * `canLinkBetween`).
 */

import { mimeTypeForName, previewKindOf } from '@/lib/folder-browser/preview-kind'
import { canLinkBetween, documentFileActions, documentFolderActions, documentPreviewKind } from '@/lib/folder-browser/document-actions'
import type { BrowserStore } from '@/lib/folder-browser/document-actions'

const ALL = { canWrite: true, canDelete: true, canCreateFolder: true, canMoveIn: true, canMoveOut: true }
const NONE = { canWrite: false, canDelete: false, canCreateFolder: false, canMoveIn: false, canMoveOut: false }

/** An archived character's vault: nothing goes in, and what is there may go. */
const GIVES_UP = { ...NONE, canDelete: true, canMoveOut: true }

const db = (id: string, capabilities = ALL): BrowserStore => ({ id, mountType: 'database', capabilities })
const fsStore = (id: string, capabilities = ALL): BrowserStore => ({ id, mountType: 'filesystem', capabilities })

describe('previewKindOf', () => {
  it('prefers the MIME type, then the stored type, then the extension', () => {
    expect(previewKindOf({ mimeType: 'image/webp', name: 'x.txt' })).toBe('image')
    expect(previewKindOf({ fileType: 'docx', name: 'report' })).toBe('docx')
    expect(previewKindOf({ fileType: 'blob', name: 'scan.PDF' })).toBe('pdf')
    expect(previewKindOf({ fileType: 'markdown', name: 'notes' })).toBe('markdown')
    expect(previewKindOf({ name: 'data.json' })).toBe('text')
    expect(previewKindOf({ name: 'archive.zip' })).toBe('unsupported')
  })

  it('ignores an octet-stream MIME type and falls back to plain-text detection', () => {
    expect(previewKindOf({ mimeType: 'application/octet-stream', name: 'photo.png' })).toBe('image')
    expect(previewKindOf({ mimeType: 'application/zip', isPlainText: true })).toBe('text')
  })

  it('maps names to MIME types', () => {
    expect(mimeTypeForName('a/b/c.MD')).toBe('text/markdown')
    expect(mimeTypeForName('noext')).toBe('application/octet-stream')
  })

  it('judges a store row by its original MIME type, stored type and name', () => {
    expect(documentPreviewKind({ relativePath: 'a.bin', fileName: 'a.bin', fileType: 'blob', originalMimeType: 'image/png' })).toBe('image')
  })
})

describe('canLinkBetween', () => {
  it('links database stores to any database store', () => {
    expect(canLinkBetween(db('a'), db('b'))).toBe(true)
  })

  it('links filesystem files only within their own store', () => {
    expect(canLinkBetween(fsStore('a'), fsStore('a'))).toBe(true)
    expect(canLinkBetween(fsStore('a'), fsStore('b'))).toBe(false)
  })

  it('never links across storage kinds, or into a store that cannot take it', () => {
    expect(canLinkBetween(db('a'), fsStore('b'))).toBe(false)
    expect(canLinkBetween(db('a'), db('b', NONE))).toBe(false)
  })
})

describe('documentFileActions', () => {
  const file = { relativePath: 'notes.md', fileName: 'notes.md', fileType: 'markdown', source: 'database' as const, linkCount: 1, linkGroupId: null }

  it('offers the full menu on a writable store', () => {
    expect(documentFileActions(db('a'), file, { linkTargets: true })).toEqual([
      'open', 'rename', 'move', 'copy', 'link', 'download', 'delete',
    ])
  })

  it('offers only viewing on a store that allows nothing', () => {
    expect(documentFileActions(db('a', NONE), file, { linkTargets: true })).toEqual(['open', 'download'])
  })

  it('offers Share after Download only where the page says it can share', () => {
    expect(documentFileActions(db('a'), file, { linkTargets: true, share: true })).toEqual([
      'open', 'rename', 'move', 'copy', 'link', 'download', 'share', 'delete',
    ])
    // Sharing needs nothing of the store: a read-only one offers it too.
    expect(documentFileActions(db('a', NONE), file, { linkTargets: true, share: true })).toEqual([
      'open', 'download', 'share',
    ])
    expect(documentFileActions(db('a'), file, { linkTargets: true, share: false })).not.toContain('share')
  })

  it('adds the link entries for a hard-linked file and the description for a blob', () => {
    const linked = { ...file, fileType: 'pdf', linkCount: 2, linkGroupId: 'g' }
    const actions = documentFileActions(db('a'), linked, { linkTargets: false })
    expect(actions).toEqual(expect.arrayContaining(['show-links', 'unlink', 'describe']))
    expect(actions).not.toContain('link')
  })

  it('offers the description for an SVG a store keeps as a text document, and not for other text', () => {
    const svg = { ...file, relativePath: 'art/map.svg', fileName: 'map.svg', fileType: 'txt', source: 'database' as const }
    expect(documentFileActions(db('a'), svg, { linkTargets: false })).toContain('describe')
    expect(documentFileActions(fsStore('a'), { ...svg, source: 'filesystem' }, { linkTargets: false })).not.toContain('describe')
    const note = { ...svg, relativePath: 'art/map.mmd', fileName: 'map.mmd' }
    expect(documentFileActions(db('a'), note, { linkTargets: false })).not.toContain('describe')
  })

  it('offers the Workbench for a root tool definition', () => {
    expect(documentFileActions(db('a'), { ...file, relativePath: 'Tools/dice.tool.json' }, { linkTargets: false })).toContain('workbench')
  })

  it('lets a file go from a store that takes nothing new, and offers no change in it', () => {
    const linked = { ...file, fileType: 'pdf', linkCount: 2, linkGroupId: 'g' }
    expect(documentFileActions(db('a', GIVES_UP), linked, { linkTargets: true })).toEqual([
      'open', 'move', 'copy', 'link', 'show-links', 'download', 'delete',
    ])
    expect(documentFolderActions(db('a', GIVES_UP))).toEqual(['move', 'copy', 'delete'])
    // The one file that a wake cannot do without.
    const record = { ...file, relativePath: 'properties.json', fileName: 'properties.json', fileType: 'json' }
    expect(documentFileActions({ ...db('a', GIVES_UP), ownerArchived: true }, record, { linkTargets: true })).toEqual(['open', 'copy', 'link', 'download'])
    expect(documentFileActions(db('a'), record, { linkTargets: false })).toEqual(expect.arrayContaining(['move', 'delete']))
  })

  it('gates folder actions on the store', () => {
    expect(documentFolderActions(db('a'))).toEqual(['rename', 'move', 'copy', 'delete'])
    expect(documentFolderActions(db('a', NONE))).toEqual([])
  })
})
