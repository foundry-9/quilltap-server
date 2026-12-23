/**
 * Every `?action=` a client writes names an action the registry declares.
 *
 * The server answers an undeclared action with a 400 (`checkDeclaredAction`,
 * `lib/api/contract/check.ts`), so a client URL whose action the registry does
 * not know is a request that can only fail. This reads every literal
 * `/api/v1/…?action=<name>` in the web client (React, and the Angular app in
 * `web/src/`: 5.0 port, spec 2 §5.8), `lib/`, the plugins and the CLI, maps its path to a registry route (`matchRoute`, each `${…}` segment
 * filled with `x`), and checks the name is declared on one of that route's
 * verbs. A URL whose action name is a template, whole or in part (`action=${action}`,
 * `action=tasks-queue-${verb}`), is
 * listed in TEMPLATE_SITES with the route it calls and every name its callers
 * pass; a new one must be added there. A URL built on a base held in a variable
 * (`${base}?action=…`) has no `/api/v1/` for this to read; those sites were
 * checked by hand when the registry landed (refactor-4-17-api-contract.md §9).
 */

import { readSourceFiles, stripComments } from '../../../../helpers/source-tree'
import { API, matchRoute, type ApiPath } from '@/lib/api/contract'
import type { RouteSpec, VerbSpec } from '@/lib/api/contract/define'

const ROOTS = ['app', 'components', 'hooks', 'lib', 'web/src', 'plugins/dist', 'packages/quilltap/lib', 'packages/quilltap/bin']

/** Files that build `?action=${…}`, the route each calls, and every name their callers pass. */
const TEMPLATE_SITES: Record<string, Array<{ route: ApiPath; actions: string[] }>> = {
  'app/prospero/[id]/hooks/useProjectDetail.ts': [{ route: '/api/v1/projects/[id]', actions: ['add-character', 'remove-character'] }],
  'web/src/app/surfaces/prospero/project-detail-data.ts': [{ route: '/api/v1/projects/[id]', actions: ['add-character', 'remove-character'] }],
  'lib/ui/salon/chat-actions.ts': [
    {
      route: '/api/v1/chats/[id]',
      actions: [
        'regenerate-avatar', 'toggle-agent-mode', 'regenerate-background', 'remove-participant', 'update-participant',
        'rebuild-system-prompt', 'impersonate', 'set-active-speaker', 'turn-nudge', 'turn-queue', 'turn-dequeue',
        'turn-query', 'turn-skip-user', 'stop-impersonate', 'retry-image-uncensored', 'scenario',
      ],
    },
  ],
  'lib/ui/document-mode/chat-document-api.ts': [
    {
      route: '/api/v1/chats/[id]',
      actions: ['open-documents', 'read-document', 'resolve-document', 'open-document', 'close-document', 'rename-document', 'delete-document'],
    },
  ],
  'app/aurora/AuroraView.tsx': [{ route: '/api/v1/characters/[id]', actions: ['favorite', 'toggle-controlled-by', 'toggle-carina'] }],
  'app/aurora/groups/hooks/useGroupMembers.ts': [{ route: '/api/v1/groups/[id]', actions: ['addMember', 'removeMember'] }],
  'app/aurora/[id]/CharacterPage.tsx': [{ route: '/api/v1/characters/[id]', actions: ['avatar', 'favorite', 'archive', 'rehydrate'] }],
  'components/settings/plugins-tab.tsx': [{ route: '/api/v1/plugins', actions: ['install', 'uninstall'] }],
  'components/settings/connection-profiles/ModelManagerModal.tsx': [{ route: '/api/v1/models', actions: ['load', 'unload', 'download', 'remove'] }],
  'components/settings/embedding-profiles/ProfileList.tsx': [{ route: '/api/v1/embedding-profiles/[id]', actions: ['refit', 'reindex'] }],
  'components/wardrobe/WardrobeTransferDialog.tsx': [{ route: '/api/v1/wardrobe', actions: ['move-to-tier', 'copy-to-tier'] }],
  'lib/ui/document-mode/standalone-document-api.ts': [
    { route: '/api/v1/documents', actions: ['write-document', 'read-document', 'open-document', 'rename-document', 'delete-document'] },
  ],
  'lib/library/source.ts': [
    { route: '/api/v1/mount-points/[id]', actions: ['move-folder', 'copy-folder', 'move-file', 'copy-file', 'link-file', 'unlink-file'] },
  ],
  'components/tools/tasks-queue/hooks/useTasksQueue.ts': [{ route: '/api/v1/system/tools', actions: ['tasks-queue-start', 'tasks-queue-stop'] }],
  'hooks/useChatMentions.ts': [{ route: '/api/v1/chats/[id]', actions: ['absent-mentions', 'atlas-mentions'] }],
  'web/src/app/surfaces/salon-keeping/scene-close-draft.ts': [
    { route: '/api/v1/chats/[id]', actions: ['scene-close-draft', 'scene-close-standing', 'scene-close'] },
  ],
  'web/src/app/surfaces/salon-keeping/scoped-search-replace.ts': [{ route: '/api/v1/search-replace', actions: ['preview', 'execute'] }],
  'web/src/app/surfaces/salon/chat-mentions.ts': [{ route: '/api/v1/chats/[id]', actions: ['absent-mentions', 'atlas-mentions'] }],
  'hooks/useAutonomousRoomAction.ts': [{ route: '/api/v1/chats/[id]/autonomous-room', actions: ['start', 'pause', 'stop', 'resume'] }],
  'web/src/app/surfaces/aurora/aurora-view.ts': [{ route: '/api/v1/characters/[id]', actions: ['favorite', 'toggle-controlled-by', 'toggle-carina'] }],
  'web/src/app/surfaces/aurora/groups/group-members-data.ts': [{ route: '/api/v1/groups/[id]', actions: ['addMember', 'removeMember'] }],
  'web/src/app/surfaces/settings-providers/cards/embedding-profiles-card.ts': [{ route: '/api/v1/embedding-profiles/[id]', actions: ['refit', 'reindex'] }],
  'web/src/app/surfaces/settings-providers/plugins/plugins-card.ts': [{ route: '/api/v1/plugins', actions: ['install', 'uninstall'] }],
  'web/src/app/surfaces/settings-providers/profiles/model-manager-modal.ts': [{ route: '/api/v1/models', actions: ['load', 'unload', 'download', 'remove'] }],
  'web/src/app/workspace/autonomous-room-badges.ts': [{ route: '/api/v1/chats/[id]/autonomous-room', actions: ['start', 'pause', 'stop', 'resume'] }],
  'web/src/app/workspace/tasks-queue/tasks-queue.ts': [{ route: '/api/v1/system/tools', actions: ['tasks-queue-start', 'tasks-queue-stop'] }],
  'lib/hooks/use-atlas.ts': [{ route: '/api/v1/atlas', actions: ['move-to-tier', 'copy-to-tier'] }],
  'lib/hooks/use-inventory.ts': [
    { route: '/api/v1/inventory', actions: ['move-to-tier', 'copy-to-tier'] },
    { route: '/api/v1/chats/[id]', actions: ['inventory-equip', 'inventory-unequip', 'inventory-reset-defaults', 'inventory-give'] },
  ],
  'web/src/app/surfaces/atlas/atlas-data.ts': [{ route: '/api/v1/atlas', actions: ['move-to-tier', 'copy-to-tier'] }],
  'web/src/app/surfaces/inventory/inventory-data.ts': [
    { route: '/api/v1/inventory', actions: ['move-to-tier', 'copy-to-tier'] },
    { route: '/api/v1/chats/[id]', actions: ['inventory-equip', 'inventory-unequip', 'inventory-reset-defaults', 'inventory-give'] },
  ],
  'web/src/app/surfaces/wardrobe/wardrobe-transfer-dialog.ts': [{ route: '/api/v1/wardrobe', actions: ['move-to-tier', 'copy-to-tier'] }],
  'lib/hooks/use-disguises.ts': [
    { route: '/api/v1/disguises', actions: ['move-to-tier', 'copy-to-tier'] },
    { route: '/api/v1/disguises/[disguiseId]', actions: ['held-mail', 'discard-held-mail'] },
    { route: '/api/v1/characters/[id]/disguises/[disguiseId]', actions: ['held-mail', 'discard-held-mail'] },
  ],
  'web/src/app/surfaces/disguises/disguises-data.ts': [{ route: '/api/v1/disguises', actions: ['move-to-tier', 'copy-to-tier'] }],
  'packages/quilltap/lib/db-commands.js': [{ route: '/api/v1/characters/[id]', actions: ['archive', 'rehydrate'] }],
  'packages/quilltap/lib/docs-commands.js': [
    {
      route: '/api/v1/mount-points/[id]',
      actions: ['write-file', 'delete-file', 'delete-folder', 'move-folder', 'move-file', 'copy-file', 'link-file', 'reindex', 'embed', 'scan'],
    },
  ],
}

function declaredOnAnyVerb(route: ApiPath): Set<string> {
  const names = new Set<string>()
  for (const spec of Object.values(API[route] as RouteSpec) as VerbSpec[]) {
    for (const name of Object.keys(spec.actions ?? {})) names.add(name)
  }
  return names
}

/** `/api/v1/…` (with `${…}` segments) followed by a query that names `action=`. */
const URL_WITH_ACTION = /(\/api\/v1\/(?:[^'"`\s?$]|\$\{[^}]*\})*)\?(?:[^'"`\s]*?&)?action=([a-z0-9-]*)(\$\{)?/gi

interface Found {
  file: string
  path: string
  action: string | null
}

function scanText(rel: string, text: string): Found[] {
  const found: Found[] = []
  const code = stripComments(text)
  for (const m of code.matchAll(URL_WITH_ACTION)) {
    found.push({ file: rel, path: m[1].replace(/\$\{[^}]*\}/g, 'x'), action: m[3] && (m[2] === '' || m[2].endsWith('-')) ? null : m[2] })
  }
  return found
}

function scan(): Found[] {
  const files = readSourceFiles({ roots: ROOTS, extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'], exclude: ['server/routes/'] })
  const found: Found[] = []
  for (const { rel, text } of files) {
    // Bundled plugin output repeats its sources; read the sources only.
    if (rel.startsWith('plugins/dist/') && /\/(index|bundle)\.js$|\/_sdk\//.test(rel)) continue
    found.push(...scanText(rel, text))
  }
  return found
}

function problemsOf(found: Found[]): string[] {
  const problems: string[] = []
  for (const f of found) {
    if (f.action === null) continue
    const route = matchRoute(f.path)
    if (!route) {
      problems.push(`${f.file}: ${f.path}?action=${f.action} matches no registry route`)
      continue
    }
    if (!declaredOnAnyVerb(route).has(f.action)) problems.push(`${f.file}: ${route} declares no action "${f.action}"`)
  }
  return problems
}

describe('client ?action= literals', () => {
  const found = scan()

  it('finds the client action URLs', () => {
    expect(found.filter((f) => f.action !== null).length).toBeGreaterThan(50)
  })

  it('every literal action names an action its route declares', () => {
    expect(problemsOf(found)).toEqual([])
  })

  it('walks the Angular app, and fails on an action planted in one of its files', () => {
    expect(ROOTS).toContain('web/src')
    expect(readSourceFiles({ roots: ['web/src'] }).map((f) => f.rel)).toContain('web/src/app/app.ts')
    const component = (action: string) =>
      `export class Planted {\n  rename = () => apiFetch(\`/api/v1/chats/\${this.id()}?action=${action}\`, { method: 'POST' })\n}\n`
    expect(problemsOf(scanText('web/src/app/planted.ts', component('no-such-action-anywhere')))).toEqual([
      'web/src/app/planted.ts: /api/v1/chats/[id] declares no action "no-such-action-anywhere"',
    ])
    const declared = [...declaredOnAnyVerb('/api/v1/chats/[id]')][0]
    expect(problemsOf(scanText('web/src/app/planted.ts', component(declared)))).toEqual([])
  })

  it('every file that builds a template action name is listed, and nothing listed is stale', () => {
    const templated = [...new Set(found.filter((f) => f.action === null).map((f) => f.file))].sort()
    expect(templated).toEqual(Object.keys(TEMPLATE_SITES).sort())
  })

  it('every listed template action is declared on its route', () => {
    const problems: string[] = []
    for (const [file, sites] of Object.entries(TEMPLATE_SITES)) {
      for (const { route, actions } of sites) {
        const declared = declaredOnAnyVerb(route)
        for (const action of actions) if (!declared.has(action)) problems.push(`${file}: ${route} declares no action "${action}"`)
      }
    }
    expect(problems).toEqual([])
  })
})
