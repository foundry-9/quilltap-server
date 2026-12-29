/**
 * What the gates ask of a call in the source: is it a call of a repository
 * method, and does that method read or write?
 */

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

import { listSourceFiles, REPO_ROOT } from './source-tree'
import { classifyRepositoryMethod, METHOD_OVERRIDES, type RepositoryMethodKind } from '@/lib/repositories/method-classification'

/** Methods the prefix rule does not settle, by their own name: a gate sees no type, and so not always the key. */
const OVERRIDE_KEYS = new Map(Object.keys(METHOD_OVERRIDES).map((fqn) => fqn.split('.') as [string, string]).map(([key, method]) => [method, key]))

/** Read or write, for a method known only by its name. `_findById` is a `findById`. */
export function kindOfMethod(method: string): RepositoryMethodKind {
  const name = method.replace(/^_+/, '')
  return classifyRepositoryMethod(OVERRIDE_KEYS.get(name) ?? 'any', name)
}

/** `repos.chats`, `getRepositories().chats`, `this.repos.chats`, `ctx.repos.chats`, `(await getRepositoriesSafe()).chats`. */
const REPOSITORY = /(?:^|\.)(?:\w*[rR]epos|\w*[rR]epositories)\.\w+$|\bgetRepositories\w*\(\)\)?\.\w+$/

/** The method's name when a node calls `<container>.<repository>.<method>(…)`; `null` for any other node. */
export function repositoryMethodCalled(node: ts.Node): string | null {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return null
  const receiver = node.expression.expression.getText().replace(/\s+/g, '').replace(/[?!]/g, '')
  return REPOSITORY.test(receiver) ? node.expression.name.text : null
}

/** Every node of a tree for which `test` holds. */
export function nodesWhere(root: ts.Node, test: (node: ts.Node) => boolean): ts.Node[] {
  const found: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (test(node)) found.push(node)
    ts.forEachChild(node, visit)
  }
  visit(root)
  return found
}

interface RepositoryClass {
  base?: string
  /** Its own methods, with whether the declared answer may be null. */
  methods: ReadonlyMap<string, boolean>
}

let classes: ReadonlyMap<string, RepositoryClass> | undefined

/** The classes under `lib/database/repositories/`, as their source declares them. */
function repositoryClasses(): ReadonlyMap<string, RepositoryClass> {
  return (classes ??= new Map(listSourceFiles({ roots: ['lib/database/repositories'] }).flatMap((rel) => {
    const source = ts.createSourceFile(rel, fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'), ts.ScriptTarget.Latest, true)
    return nodesWhere(source, ts.isClassDeclaration).map((node): [string, RepositoryClass] => {
      const { name, heritageClauses, members } = node as ts.ClassDeclaration
      const base = heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
      const methods = members.filter(ts.isMethodDeclaration)
        .map((method): [string, boolean] => [method.name.getText(), /\|\s*null\s*>$/.test(method.type?.getText() ?? '')])
      return [name?.text ?? '', { base: base?.expression.getText(), methods: new Map(methods) }]
    })
  })))
}

/** Whether a method of a repository class, its own or an inherited one, is declared to answer null for some rows. */
export function mayAnswerNull(className: string | undefined, method: string): boolean {
  const found = className === undefined ? undefined : repositoryClasses().get(className)
  return !!found && (found.methods.get(method) ?? mayAnswerNull(found.base, method))
}
