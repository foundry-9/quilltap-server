/**
 * One profile editor, opened one way (refactor-4-17-profile-kernel.md §5.13,
 * Phase 11):
 *
 *  - **One editor.** `qt-profile-editor-shell` (`settings-providers/profiles/`)
 *    is the dialog every profile kind is created and edited in, and no file
 *    outside that folder draws a profile editor of its own: none is titled
 *    like one, and none draws a modal that saves a profile.
 *  - **One door.** Nothing outside the folder mounts the shell, a kind's editor
 *    or the host's per-opening loader: an editor is opened through
 *    `qt-profile-editor-host`. Inside the folder the chain is fixed: the host
 *    mounts `qt-profile-editor`, which mounts the three kind editors, which
 *    alone draw the shell.
 */

import { listSourceFiles, readSourceFiles, stripComments } from '../../helpers/source-tree'

const FOLDER = 'web/src/app/surfaces/settings-providers/profiles/'
const KIND_EDITORS = ['connection-profile-editor', 'image-profile-editor', 'embedding-profile-editor']
const at = (name: string) => `${FOLDER}${name}.ts`

/** Which files may draw each link of the chain. */
const DRAWN_BY: Record<string, readonly string[]> = {
  'profile-editor-shell': KIND_EDITORS.map(at),
  ...Object.fromEntries(KIND_EDITORS.map((editor) => [editor, [at('profile-editor')]])),
  'profile-editor': [at('profile-editor-host')],
}

/** Modules only the folder may import (by value): everything but the host. */
const FOLDER_ONLY_MODULES = ['profile-editor-shell', ...KIND_EDITORS, 'profile-editor', 'connection-profile-fields', 'image-profile-fields', 'embedding-profile-fields']

const files = readSourceFiles({ roots: ['web/src', 'lib'] }).map(({ rel, text }) => ({ rel, code: stripComments(text) }))
const outside = files.filter(({ rel }) => !rel.startsWith(FOLDER))

describe('profile editor chokepoint', () => {
  it('nothing outside the folder imports the shell, a kind editor or a kind body', () => {
    const importPattern = new RegExp(`^import\\s+(?!type\\b)[^;]*?from\\s+['"][^'"]*\\bprofiles/(${FOLDER_ONLY_MODULES.join('|')})['"]`, 'gm')
    const offenders = outside.flatMap(({ rel, code }) => [...code.matchAll(importPattern)].map((match) => `${rel}: imports ${match[1]}`))
    expect(offenders).toEqual([])
  })

  it('each link of the chain is drawn only by the one above it', () => {
    for (const [name, allowed] of Object.entries(DRAWN_BY)) {
      const drawers = files.filter(({ code }) => new RegExp(`<qt-${name}(?![\\w-])`).test(code)).map(({ rel }) => rel)
      expect({ name, drawers: drawers.sort() }).toEqual({ name, drawers: [...allowed].sort() })
    }
  })

  it('no file outside the folder draws a profile editor of its own', () => {
    const editorTitle = /['"`](Create|Edit) (Connection|Image|Embedding) Profile['"`]/
    // A modal that names a profile route and updates something: an editor's save.
    const profileRoute = /\/api\/v1\/(connection|image|embedding)-profiles/
    const modal = /<qt-(wizard-)?modal\b/
    const offenders = outside.flatMap(({ rel, code }) => [
      ...(editorTitle.test(code) ? [`${rel}: titles a profile editor`] : []),
      ...(modal.test(code) && profileRoute.test(code) && /['"]PUT['"]/.test(code) ? [`${rel}: a modal that saves a profile`] : []),
    ])
    expect(offenders).toEqual([])
  })

  it('the chain is present: the host, the loader, the shell and the three kind editors exist', () => {
    expect(listSourceFiles({ roots: [FOLDER] })).toEqual(
      expect.arrayContaining(['profile-editor-host', 'profile-editor', 'profile-editor-shell', ...KIND_EDITORS].map(at)),
    )
  })
})
