/**
 * What two gates ask of a call in the source: is it a call of a repository
 * method, and does that method read or write?
 */

import ts from 'typescript'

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
