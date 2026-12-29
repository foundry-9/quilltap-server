/**
 * A list of conversations that could not be read says so: it never looks like a
 * list with none in it (refactor 5.1, S13.P5). Two halves, a fence for each.
 *
 * In the app, whatever reads such a list hands the query to `injectLoadFailure`
 * and draws what that answers. On the server, the route that answers the list
 * finds its chats with a read that throws. S1.P25 makes every finder of the
 * chats throw; the second fence goes when it lands.
 */

import ts from 'typescript'

import { queryKeys } from '@/lib/query/keys'
import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../helpers/fence'
import { nodesWhere } from '../../helpers/repository-calls'

// ─── The app ─────────────────────────────────────────────────────────────────

/** The query keys (`lib/query/keys.ts`) under which a list of conversations is read. */
const LIST_KEYS = [
  'chats.list',
  'characters.chats',
  'projects.chats',
  'brahmaConsole.pastChats',
  'helpChat.pastChats',
  'helpChat.entity',
  'calliope.byDraft',
] as const

/** Keys that are named like a list of conversations and are not one. */
const NOT_LIST_KEYS = [
  'characters.chatLists', // a prefix, to invalidate
  'chats.lists', // a prefix, to invalidate
] as const

const LIST_KEY = new RegExp(`queryKey:\\s*queryKeys\\.(?:${LIST_KEYS.map((key) => key.replace('.', '\\.')).join('|')})\\b(?!:)`)
const QUERY = /^inject(?:Infinite)?Query$/

const calledFunction = (node: ts.Node): string | undefined =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) ? node.expression.text : undefined

const readsAList = (node: ts.Node): node is ts.CallExpression =>
  QUERY.test(calledFunction(node) ?? '') && LIST_KEY.test(node.getText())

/** The function of a data module a query stands in, when the query is not a field of a class. */
function functionAround(node: ts.Node): ts.FunctionDeclaration | undefined {
  for (let up = node.parent; up; up = up.parent) {
    if (ts.isClassLike(up)) return undefined
    if (ts.isFunctionDeclaration(up)) return up
  }
  return undefined
}

/**
 * The functions that hand their caller such a query and leave the failure to
 * it. One that asks for the failure itself, as `injectProjectChats` does, is
 * not among them. A new one fails here until it is, and its callers then have
 * to draw the failure.
 */
const LIST_READERS: ReadonlySet<string> = new Set([
  'injectPastHelpChats',
  'injectChatChoices',
  'injectPastConsoleChats',
  'injectCalliopeChats',
])

/** Whether the file asks `injectLoadFailure` about the query of this name, and draws the answer. */
function failureIsDrawn(file: FenceFile, name: string): boolean {
  const asked = file.code.match(new RegExp(`(\\w+)\\s*[=:]\\s*injectLoadFailure\\(\\s*(?:this\\.)?${name}\\b`))
  if (!asked) return false
  // A data module hands it on; a component calls it in its template.
  return !/@Component\(/.test(file.code) || new RegExp(`(?<!\\.)\\b${asked[1]}\\(\\)`).test(file.code)
}

function silentLists(file: FenceFile): Hit[] {
  if (!LIST_KEY.test(file.code) && ![...LIST_READERS].some((name) => file.code.includes(name))) return []
  return nodesWhere(file.ast(), (node) => readsAList(node) || LIST_READERS.has(calledFunction(node) ?? '')).flatMap((node) => {
    if (LIST_READERS.has(functionAround(node)?.name?.text ?? '')) return []
    const named = node.parent
    const name = ts.isPropertyDeclaration(named) || ts.isVariableDeclaration(named) ? named.name.getText() : undefined
    if (name && failureIsDrawn(file, name)) return []
    return [hitAt(file, node.getStart(), node.getWidth())]
  })
}

defineFence({
  name: 'a list of conversations whose failure is not drawn',
  door: '`injectLoadFailure(query, …)` (web/src/app/ui/load-failure.ts), and draw what it answers',
  roots: ['web/src/app'],
  sees: [
    'web/src/app/surfaces/brahma/past-conversations.ts',
    'web/src/app/surfaces/help/ask-tab.ts',
    'web/src/app/surfaces/theme-editor/calliope/calliope-panel.ts',
    'web/src/app/surfaces/prospero/project-chats-data.ts',
  ],
  find: silentLists,
  allowed: {
    'web/src/app/surfaces/help/entity-picker.ts': {
      reason: 'it asks about whichever of its three lists is on show, through `list`, and draws the answer',
      matches: 1,
    },
  },
  catches: [
    'const chats = injectQuery(() => ({ queryKey: queryKeys.chats.list({}), queryFn }));',
    'class A { chats = injectInfiniteQuery(() => ({ queryKey: queryKeys.projects.chats(id), queryFn })); rows = this.chats.data() ?? []; }',
    'export function injectOtherChats() { return injectQuery(() => ({ queryKey: queryKeys.helpChat.pastChats, queryFn })); }',
    'class A { past = injectPastHelpChats(() => true); failure = injectLoadFailure(this.other, "x", "y"); }',
    '@Component({ template: `` }) class A { chats = injectCalliopeChats(() => id); failure = injectLoadFailure(this.chats, "x", "y"); }',
  ],
  passes: [
    '@Component({ template: `{{ failure() }}` }) class A { past = injectPastHelpChats(() => true); failure = injectLoadFailure(this.past, "x", "y"); }',
    'client.invalidateQueries({ queryKey: queryKeys.chats.lists });',
    'const chat = injectQuery(() => ({ queryKey: queryKeys.chats.detail(id), queryFn }));',
  ],
})

describe('the keys of the lists of conversations', () => {
  it('are all sorted: a new key named like one is a list of conversations, or is said not to be', () => {
    const paths = Object.entries(queryKeys).flatMap(([group, keys]) => Object.keys(keys).map((key) => `${group}.${key}`))
    const like = paths.filter((path) => /\.\w*(?:chats|chatLists?|conversations)$/i.test(path) || /^chats\.lists?$/.test(path))
    const sorted: readonly string[] = [...LIST_KEYS, ...NOT_LIST_KEYS]

    expect(paths).toEqual(expect.arrayContaining([...sorted]))
    expect(like.filter((path) => !sorted.includes(path))).toEqual([])
  })
})

// ─── The server ──────────────────────────────────────────────────────────────

/** The finders of many chats that still answer none when the read fails. */
const LENIENT = /^(?:findAll|findByCharacterId|findByProjectId|findCalliopeByThemeDraft)$/

const isStrictScope = (node: ts.Node): boolean => calledFunction(node) === 'withStrictRepositoryFailures'

function lenientFinds(file: FenceFile): Hit[] {
  return nodesWhere(file.ast(), (node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false
    if (!LENIENT.test(node.expression.name.text) || !/\bchats$/.test(node.expression.expression.getText())) return false
    for (let up = node.parent; up; up = up.parent) if (isStrictScope(up)) return false
    return true
  }).map((node) => ({ ...hitAt(file, node.getStart(), node.getWidth()), within: enclosingFunction(file, node.getStart()) }))
}

defineFence({
  name: 'a route that lists conversations and takes a failed read for none',
  door: '`chats.findByTypes`, or the finder inside `withStrictRepositoryFailures`',
  roots: ['server/routes', 'lib/services/home-data.service.ts'],
  sees: ['server/routes/v1/calliope/route.ts', 'server/routes/v1/chats/route.ts', 'lib/services/home-data.service.ts'],
  find: lenientFinds,
  allowed: {
    'lib/services/home-data.service.ts#getHomeData': 'the home page draws much besides its recent chats, and one failed read must not take the page (S1.P25 decides)',
    'server/routes/v1/system/autonomous-rooms/route.ts': 'the schedule card and the sidebar badges of the rooms, asked for every few seconds (S1.P25)',
    'server/routes/v1/memories/route.ts#getMemoriesByMessage': 'no list: it looks for the chat that holds one message',
    'server/routes/v1/projects/[id]/actions/background.ts#handleGetBackground': 'no list: it chooses the picture behind a project',
    'server/routes/v1/projects/[id]/actions/project-crud.ts#enrichProject': 'no list: it counts the chats of a project',
    'server/routes/v1/projects/[id]/actions/project-crud.ts#handleDeleteProject': 'no list: a delete takes the project off its chats (S1.P25)',
    'server/routes/v1/tags/[id]/route.ts': { reason: 'no list: one counts the uses of a tag and one takes it off (S1.P25)', matches: 2 },
    'server/routes/v1/tags/route.ts': 'no list: it counts the uses of each tag',
  },
  catches: ['const all = await repos.chats.findAll()', 'const mine = (await repos.chats.findByProjectId(id)).sort(byChatActivityDesc)'],
  passes: [
    'const all = await withStrictRepositoryFailures(() => repos.chats.findAll())',
    "const mine = await repos.chats.findByTypes(['help'])",
    'const all = await repos.characters.findAll()',
  ],
})
