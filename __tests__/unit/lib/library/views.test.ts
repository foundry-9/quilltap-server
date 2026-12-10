/**
 * The Library's saved views (`lib/library/views.ts`): each store view names
 * its store the right way, starts as a list, shares the store browsers' one
 * layout key, and offers every store action; `viewAllows` reads the
 * allow-list and `storeRefKind` tells the three refs apart.
 */

import {
  filesView,
  projectFilesView,
  storeView,
  storeRefKind,
  viewAllows,
  STORE_ACTIONS,
  STORE_LAYOUT_KEY,
  type LibraryView,
} from '@/lib/library/views'

describe('Library views', () => {
  it('Files is Quilltap Uploads', () => {
    expect(filesView()).toEqual({
      id: 'files',
      source: { kind: 'store', store: { uploads: true } },
      layout: 'list',
      layoutKey: STORE_LAYOUT_KEY,
      actions: STORE_ACTIONS,
    })
  })

  it("a project's files are the project's own store", () => {
    expect(projectFilesView('proj-7')).toMatchObject({
      id: 'project-files',
      source: { kind: 'store', store: { projectId: 'proj-7' } },
    })
  })

  it('a store view names its store by id', () => {
    expect(storeView('mp-3')).toMatchObject({ id: 'store', source: { kind: 'store', store: { id: 'mp-3' } } })
  })

  it('every store view keeps the layout choice the store browser always kept', () => {
    expect(STORE_LAYOUT_KEY).toBe('quilltap.documentBrowser.layout')
    for (const view of [filesView(), projectFilesView('p'), storeView('s')]) {
      expect(view.layout).toBe('list')
      expect(view.layoutKey).toBe(STORE_LAYOUT_KEY)
    }
  })

  it('every store view offers every row action and uploading', () => {
    expect([...STORE_ACTIONS]).toEqual([
      'open', 'rename', 'move', 'copy', 'link', 'show-links', 'unlink', 'describe', 'workbench', 'download', 'share',
      'delete', 'upload',
    ])
    for (const view of [filesView(), projectFilesView('p'), storeView('s')]) {
      for (const action of STORE_ACTIONS) expect(viewAllows(view, action)).toBe(true)
    }
    expect(Object.isFrozen(STORE_ACTIONS)).toBe(true)
  })

  it('viewAllows reads the view’s allow-list', () => {
    const narrow: LibraryView = { ...storeView('s'), actions: ['open', 'download'] }
    expect(viewAllows(narrow, 'open')).toBe(true)
    expect(viewAllows(narrow, 'delete')).toBe(false)
    expect(viewAllows(narrow, 'upload')).toBe(false)
  })

  it('storeRefKind tells the refs apart', () => {
    expect(storeRefKind({ id: 'x' })).toBe('id')
    expect(storeRefKind({ uploads: true })).toBe('uploads')
    expect(storeRefKind({ projectId: 'p' })).toBe('project')
  })
})
