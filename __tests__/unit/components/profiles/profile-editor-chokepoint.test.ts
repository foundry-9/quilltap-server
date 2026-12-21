/**
 * One profile editor, opened one way (refactor-4-17-profile-kernel.md §5.13,
 * Phase 11):
 *
 *  - **One editor.** `ProfileEditorShell` (`components/profiles/`) is the
 *    dialog every profile kind is created and edited in; the three editors it
 *    replaced are gone, and no file outside `components/profiles/` draws a
 *    profile editor of its own: none is titled like one, and none renders a
 *    modal that saves a profile.
 *  - **One door.** Nothing outside `components/profiles/` mounts the shell,
 *    a kind's editor or the host's per-opening loader: an editor is opened
 *    through `useProfileEditor()` inside a `ProfileEditorHost`. Inside the
 *    folder the chain is fixed: the host mounts `ProfileEditor`, which mounts
 *    the three kind editors, which alone render the shell.
 */

import fs from 'node:fs'
import path from 'node:path'
import { readSourceFiles, stripComments, REPO_ROOT } from '../../../helpers/source-tree'

const FOLDER = 'components/profiles/'

/** The editors the shell replaced. */
const RETIRED = [
  'components/settings/connection-profiles/ProfileModal.tsx',
  'components/settings/connection-profiles/useConnectionProfileModal.tsx',
  'components/image-profiles/ImageProfileModal.tsx',
  'components/image-profiles/ImageProfileForm.tsx',
  'components/settings/embedding-profiles/ProfileModal.tsx',
]

/** Who may render each link of the chain, inside the folder. */
const RENDERED_BY: Record<string, readonly string[]> = {
  ProfileEditorShell: [
    'components/profiles/ConnectionProfileEditor.tsx',
    'components/profiles/ImageProfileEditor.tsx',
    'components/profiles/EmbeddingProfileEditor.tsx',
  ],
  ConnectionProfileEditor: ['components/profiles/ProfileEditor.tsx'],
  ImageProfileEditor: ['components/profiles/ProfileEditor.tsx'],
  EmbeddingProfileEditor: ['components/profiles/ProfileEditor.tsx'],
  ProfileEditor: ['components/profiles/ProfileEditorHost.tsx'],
}

/** Modules only the folder may import (by value): everything but the host. */
const FOLDER_ONLY_MODULES = [
  'ProfileEditorShell',
  'ConnectionProfileEditor',
  'ImageProfileEditor',
  'EmbeddingProfileEditor',
  'ProfileEditor',
  'ConnectionProfileFields',
  'ImageProfileFields',
  'EmbeddingProfileFields',
]

const productionFiles = () => readSourceFiles({ roots: ['app', 'server', 'components', 'hooks', 'lib'], extensions: ['.ts', '.tsx'] })

describe('profile editor chokepoint', () => {
  it('the editors the shell replaced are gone', () => {
    expect(RETIRED.filter((rel) => fs.existsSync(path.join(REPO_ROOT, rel)))).toEqual([])
  })

  it('nothing outside components/profiles/ imports the shell, a kind editor or a kind body', () => {
    const offenders: string[] = []
    const importPattern = new RegExp(
      `^import\\s+(?!type\\b)[^;]*?from\\s+['"][^'"]*\\bprofiles/(${FOLDER_ONLY_MODULES.join('|')})['"]`,
      'gm',
    )
    for (const { rel, text } of productionFiles()) {
      if (rel.startsWith(FOLDER)) continue
      for (const match of stripComments(text).matchAll(importPattern)) {
        offenders.push(`${rel}: imports ${match[1]}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('inside the folder, each link of the chain is rendered only by the one above it', () => {
    const offenders: string[] = []
    for (const { rel, text } of productionFiles()) {
      const code = stripComments(text)
      for (const [component, allowed] of Object.entries(RENDERED_BY)) {
        if (new RegExp(`<${component}\\b`).test(code) && !allowed.includes(rel)) {
          offenders.push(`${rel}: renders <${component}>`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('no file outside components/profiles/ draws a profile editor of its own', () => {
    const offenders: string[] = []
    const editorTitle = /['"`](Create|Edit) (Connection|Image|Embedding) Profile['"`]/
    // A modal that names a profile route and updates something: an editor's save.
    const profileRoute = /\/api\/v1\/(connection|image|embedding)-profiles/
    const updates = /['"]PUT['"]/
    const modal = /<(BaseModal|WizardModal)\b/
    for (const { rel, text } of productionFiles()) {
      if (rel.startsWith(FOLDER)) continue
      const code = stripComments(text)
      if (editorTitle.test(code)) offenders.push(`${rel}: titles a profile editor`)
      if (modal.test(code) && profileRoute.test(code) && updates.test(code)) {
        offenders.push(`${rel}: a modal that saves a profile`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('the chain is present: the host, the loader, the shell and the three kind editors exist', () => {
    for (const rel of [
      'components/profiles/ProfileEditorHost.tsx',
      'components/profiles/ProfileEditor.tsx',
      ...RENDERED_BY.ProfileEditorShell,
      'components/profiles/ProfileEditorShell.tsx',
    ]) {
      expect(fs.existsSync(path.join(REPO_ROOT, rel))).toBe(true)
    }
  })
})
