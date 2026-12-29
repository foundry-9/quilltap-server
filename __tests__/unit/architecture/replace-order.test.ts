/**
 * Build the new before removing the old (refactor 5.1, S11.P6). A function that
 * deletes from a repository or a store and then writes to the same one loses
 * the original when the write is refused (#968, #1020, #1099).
 *
 * This is the one gate for the rule. It reads each function by itself: a delete
 * and a write in two functions that call each other are not seen, and neither
 * is raw SQL. A delete whose branch leaves the function or the loop pass before
 * the write is not followed by it.
 *
 * The exceptions are functions, each with its reason and the number of such
 * deletes in it, so that a new one in a long function is not covered. One that
 * is a fault still to be fixed names the phase that takes it off.
 */

import ts from 'typescript'

import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../helpers/fence'

const DELETES = /^(?:delete|remove|clear|purge|empty)/
const WRITES = /^(?:create|insert|upsert|write|link|add|replace|put|save|store|set|bulk(?:Create|Insert|Upsert))/
/** The functions that write to and delete from a store without naming a repository. */
const STORE_FUNCTION = /(?:Document|Blob|StoredFile|LibraryFile|MountFile|Store|StoreFile|DatabaseFile)(?:IfExists|s)?$/

/** `repos`, `globalRepos`, `getRepositories()`, `ctx.repos`. */
const CONTAINER = /(?:^|\.)(?:\w*[rR]epos|\w*[rR]epositories|get\w*Repositories(?:Safe)?\(\))$/

type Named = ReadonlyMap<string, string>

/** Variables that stand for one repository: `const links = repos.docMountFileLinks`, `const { chats } = repos`. */
function repositoryVariables(source: ts.SourceFile): Named {
  const found = new Map<string, string>()
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const from = node.initializer
      if (ts.isIdentifier(node.name) && ts.isPropertyAccessExpression(from) && CONTAINER.test(from.expression.getText())) {
        found.set(node.name.text, from.name.text)
      } else if (ts.isObjectBindingPattern(node.name) && CONTAINER.test(from.getText())) {
        for (const part of node.name.elements) found.set(part.name.getText(), (part.propertyName ?? part.name).getText())
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** What a call reaches (a repository, `this`, or the store) and by which method. */
function reach(call: ts.CallExpression, variables: Named): { target: string; verb: string } | null {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return STORE_FUNCTION.test(callee.text) ? { target: 'a store', verb: callee.text } : null
  if (!ts.isPropertyAccessExpression(callee)) return null
  const on = callee.expression
  const verb = callee.name.text
  if (on.kind === ts.SyntaxKind.ThisKeyword) return { target: 'this', verb }
  if (ts.isPropertyAccessExpression(on) && CONTAINER.test(on.expression.getText())) return { target: on.name.text, verb }
  if (!ts.isIdentifier(on)) return null
  const target = variables.get(on.text) ?? (/repo(?:sitory)?$|^collection$/i.test(on.text) ? on.text : null)
  return target === null ? null : { target, verb }
}

const holds = (outer: ts.Node, inner: ts.Node): boolean => outer.getStart() <= inner.getStart() && inner.end <= outer.end

/**
 * Does this last statement of a branch keep `write` from running next? A
 * `continue` or a `break` does so only for a write in the loop it leaves: one
 * after the loop still runs.
 */
function leavesBefore(statement: ts.Statement | undefined, write: ts.Node): boolean {
  if (statement === undefined) return false
  if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) return true
  if (!ts.isContinueStatement(statement) && !ts.isBreakStatement(statement)) return false
  let loop: ts.Node | undefined = statement.parent
  while (loop && !ts.isIterationStatement(loop, false)) loop = loop.parent
  return loop !== undefined && holds(loop, write)
}

/** Can `write`, further down in the same function, run after `gone`? */
function follows(gone: ts.Node, write: ts.Node): boolean {
  if (write.getStart() <= gone.getStart()) return false
  for (let at = gone; at.parent && !holds(at.parent, write); at = at.parent) {
    if (ts.isBlock(at.parent) && leavesBefore(at.parent.statements[at.parent.statements.length - 1], write)) return false
  }
  for (let at: ts.Node | undefined = gone.parent; at; at = at.parent) {
    if (ts.isIfStatement(at) && at.elseStatement && holds(at.thenStatement, gone) && holds(at.elseStatement, write)) return false
    if (ts.isConditionalExpression(at) && holds(at.whenTrue, gone) && holds(at.whenFalse, write)) return false
  }
  return true
}

/** Each delete that a write to the same repository or store follows in its function. */
function removedFirst(file: FenceFile): Hit[] {
  const source = file.ast()
  const variables = repositoryVariables(source)
  const calls: { node: ts.CallExpression; target: string; verb: string; within: string | undefined }[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const reached = reach(node, variables)
      if (reached && (DELETES.test(reached.verb) || WRITES.test(reached.verb))) {
        calls.push({ node, ...reached, within: enclosingFunction(file, node.getStart()) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return calls
    .filter((gone) => DELETES.test(gone.verb) && calls.some((write) =>
      write.target === gone.target && write.within === gone.within && WRITES.test(write.verb) && follows(gone.node, write.node)))
    .map((gone) => ({ ...hitAt(file, gone.node.getStart(), gone.node.getWidth()), within: gone.within }))
}

defineFence({
  name: 'a replace that removes first',
  door: 'an update in place, `insertUnderPolicy`\'s `overwrite`, `characters.replaceWith`, or both steps in one transaction',
  roots: ['lib', 'server'],
  sees: [
    'lib/import/quilltap-import/import-configuration.ts',
    'lib/file-storage/conversation-summary-vault-bridge.ts',
    'server/routes/v1/prompt-templates/route.ts',
  ],
  find: removedFirst,
  allowed: {
    // Faults, each with the phase that takes it off.
    'lib/file-storage/character-vault-bridge.ts#writeCharacterAvatarToVault':
      { matches: 1, reason: 'S8.P5: the main portrait gets a new link id each time, so the old link goes before the new one is made' },
    'lib/file-storage/conversation-summary-vault-bridge.ts#writeConversationSummaryToVaults':
      { matches: 1, reason: 'S8.P5: the earlier summary is deleted so that the new one can take its name' },
    'lib/import/quilltap-import/import-document-stores.ts#importDocumentStores':
      { matches: 1, reason: 'S11.P8: an overwritten store is emptied, and its content written afterwards' },
    'lib/database/repositories/help-doc-chunks.repository.ts#replaceForDoc':
      { matches: 1, reason: 'S3.P15: made from the help file and not written by a person, but in no transaction yet' },
    // Not a replace that can lose anything.
    'lib/background-jobs/handlers/embedding-reindex.ts#handleEmbeddingReindexAll':
      { matches: 3, reason: 'runs in the job child, whose writes land together or not at all' },
    'lib/background-jobs/handlers/memory-regenerate-chat.ts#handleMemoryRegenerateChat':
      { matches: 1, reason: 'runs in the job child, whose writes land together or not at all' },
    'lib/file-storage/commonplace-digest-vault-bridge.ts#mirrorFiles':
      { matches: 1, reason: 'removes the files of subjects with nothing left and writes those of other subjects' },
    'lib/mount-index/conversion.ts#adoptDiskAsSource':
      { matches: 1, reason: 'takes the link out of its hard-link group; the link itself stays and is written onto' },
  },
  catches: [
    `async function f(repos) { await repos.promptTemplates.delete(old.id); await repos.promptTemplates.create(data) }`,
    `const replace = async () => { const links = getRepositories().docMountFileLinks; if (old) { await links.deleteWithGC(old.id) } return links.linkBlobContent(data) }`,
    `async function f() { const { tags } = getRepositories(); await tags.delete(a); items.forEach((t) => tags.create(t)) }`,
    `async function f() { await deleteDatabaseDocument(m, was); await writeDatabaseDocument(m, path, body) }`,
    `async function f(repos) { for (const s of stores) { if (s.old) { await repos.folders.deleteAll(s); continue } } await repos.folders.create(data) }`,
    `class R { async replaceFor(id) { await this.deleteByDocId(id); await this.create({ id }) } }`,
  ],
  passes: [
    `async function f(repos) { await repos.tags.create(data); await repos.tags.delete(old.id) }`,
    `async function f(repos) { await repos.tags.delete(old.id); await repos.chats.create(data) }`,
    `async function f() { if (!text) { await deleteDatabaseDocument(m, p); return } await writeDatabaseDocument(m, p, text) }`,
    `async function f(repos) { for (const t of all) { if (!t.text) { await repos.tags.delete(t.id); continue } await repos.tags.upsert(t) } }`,
    `async function f(repos) { if (gone) { await repos.tags.delete(id) } else { await repos.tags.create(data) } }`,
    `insertUnderPolicy({ overwrite: { remove: (e) => repos.chats.delete(e.id), atomically }, create: () => repos.chats.create(row) })`,
  ],
})
