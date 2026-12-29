/**
 * Finds what a test does to the repositories by hand, for the ratchet in
 * `__tests__/unit/architecture/repository-mocks.test.ts`. The honest way is
 * `fakeRepositories` (`./fake-repositories.ts`), and none of it matches here.
 *
 * It reads the syntax of one file at a time. A name is followed to where the
 * file gives it a value, so a container built in pieces is seen whole. One
 * that comes from another file is not followed. That file is read by itself for
 * its stubs, but a cast inside a builder it exports is not seen. The testing
 * guide lists the other forms that are known to pass.
 *
 * A read that fails is found through one door, `methodsOf`, which goes from a
 * mock to the repository methods it stands for. A new form of alias, wrapper or
 * table is taught there. What the door cannot follow is `untraced`, which the
 * gate refuses, so nothing that looks like a failing read is passed over.
 *
 * A container is known by any of these: it is what `getRepositories` answers, or
 * what `fakeRepositories` is given; it goes by the name of one (`ctx.repos`) or
 * by its type; it holds two live repositories. In one of those, a repository
 * that does not exist is refused even when its value is made in another file.
 * Under any other name, an object with a `findById`, or with the name of a
 * repository that was retired, is refused as well.
 */

import path from 'node:path'
import ts from 'typescript'

/** What the live container has: its repositories, and each one's methods. */
export interface ContainerShape {
  has(repoKey: string): boolean
  hasMethod(repoKey: string, method: string): boolean
  isRead(repoKey: string, method: string): boolean
  /** Whether any repository has a method of that name. */
  someHas(method: string): boolean
  /** Whether it is a read of any of them. */
  someReads(method: string): boolean
}

export const REPOSITORY_MOCK_KINDS = ['byHand', 'cast', 'ghost', 'rejectedRead', 'untraced'] as const
export type RepositoryMockKind = (typeof REPOSITORY_MOCK_KINDS)[number]

export interface RepositoryMockHit {
  kind: RepositoryMockKind
  line: number
  what: string
}

/** The modules that hand out the container, from the root of the repository. */
const CONTAINER_MODULE = /^lib\/(?:repositories\/(?:factory|locator)|database\/repositories(?:\/index)?)(?:\.[jt]s)?$/
/** A repository, or a method, picked by a value: `repos[id]`, `repos.chats[method]`. Such a method counts as a read. */
const ANY = '*'
const GETTER = /^getRepositories(?:Safe)?$/
/** The setters of a mock's answer. `mockImplementation` takes a function that gives it. */
const HANDS_OVER = /^mock(?:ReturnValue|ResolvedValue|Implementation)(?:Once)?$/
const REJECTS = /^mockRejectedValue(?:Once)?$/
const GIVES = /^mock(?:Return|Resolved)Value(?:Once)?$/
/** The calls that take the function a mock runs. */
const TAKES_FUNCTION = /(?:^jest\s*\.\s*fn|\.\s*mockImplementation(?:Once)?)$/

/** Nothing to look for in a file without one of these words. */
const WORTH_READING = /repos|jest\s*\.\s*fn|\bmock[A-Z]\w*\s*\(|\bfind[A-Z]/i

/** Whether a module's name, as a file spells it, is one of those. */
function namesContainer(rel: string, spelled: string): boolean {
  const fromRoot = spelled.startsWith('.') ? path.posix.join(path.posix.dirname(rel), spelled) : spelled.replace(/^@\//, '')
  return CONTAINER_MODULE.test(fromRoot)
}

/** What a test calls a container: `repos`, `mockRepos`, `buildRepos()`, `reposWithFiles`. */
const CONTAINER_NAME = /(?:^r|^mockr|R)epos(?:itories)?(?![a-z])/
const isContainerName = (name: string | undefined): boolean => name !== undefined && CONTAINER_NAME.test(name)
/** A type that is one: `RepositoryContainer`, `ReturnType<typeof getRepositories>`, `ActionContext['repos']`. */
const CONTAINER_TYPE = /^(?:Partial<|Awaited<|Readonly<)*(?:(?:\w+\.)?RepositoryContainer\b|(?:\w+\.)?Repositories\b|ReturnType<\s*typeof \w*[gG]etRepositories(?:Safe)?\s*>|[\w.<>]+\[['"]repos['"]\])>*$/
const isContainerType = (type: ts.TypeNode | undefined): boolean => type !== undefined && CONTAINER_TYPE.test(type.getText())

/** The helpers that make a container of what they are given. */
const TAKES_STUBS = /^(?:useF|f)akeRepositories$/

/**
 * Repositories the container once had. A stub of one is found under any name and
 * in any place, because nothing else a test makes looks like it. When a
 * repository is retired, its name goes here.
 */
export const RETIRED_REPOSITORIES: ReadonlySet<string> = new Set([
  'apiKeys', 'chatSettings', 'filePermissions', 'files', 'folders', 'images', 'mountPoints', 'outfitPresets', 'personas',
  'syncInstances', 'syncMappings', 'syncOperations', 'userSyncApiKeys', 'vectorIndices',
])
/** How a repository's reads begin. A provider's client has a `create` too, and a table a `findOne`, but only a repository has a `findById`. */
const FINDS = /^find(?!(?:One|Many|Unique|First)$)[A-Z]/

/** The expression inside parentheses, casts, `!`, `satisfies` and `jest.mocked(…)`. */
function bare(node: ts.Expression): ts.Expression {
  for (;;) {
    if (
      ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ||
      ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)
    ) node = node.expression
    else if (ts.isCallExpression(node) && node.arguments.length > 0 && /^(?:jest\.)?mocked$/.test(node.expression.getText())) node = node.arguments[0]
    else return node
  }
}

function nameOf(name: ts.PropertyName | ts.BindingName | undefined): string | undefined {
  if (name === undefined) return undefined
  if (ts.isComputedPropertyName(name)) return ts.isStringLiteralLike(name.expression) ? name.expression.text : undefined
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined
}

/** `a.b` and `a['b']`. */
function memberOf(node: ts.Expression): { on: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { on: node.expression, name: node.name.text }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return { on: node.expression, name: node.argumentExpression.text }
  }
  return undefined
}

const isFunction = (node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(node) || ts.isFunctionExpression(node)

/** What a function answers: its expression body, or each `return` of its own. */
function answersOf(fn: ts.FunctionLikeDeclaration): ts.Expression[] {
  if (fn.body === undefined) return []
  if (!ts.isBlock(fn.body)) return [fn.body]
  const answers: ts.Expression[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node)) {
      if (node.expression) answers.push(node.expression)
    } else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit)
  }
  ts.forEachChild(fn.body, visit)
  return answers
}

const BLIND_TYPES: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.AnyKeyword, ts.SyntaxKind.NeverKeyword, ts.SyntaxKind.UnknownKeyword])
const isBlindType = (type: ts.TypeNode | undefined): boolean => type !== undefined && BLIND_TYPES.has(type.kind)

/**
 * A cast after which the types no longer check the value. A plain one, to the
 * type of the container, hides every part that is left out, so any will do but
 * `as const`.
 */
function isBlindCast(node: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) node = node.expression
  return (ts.isAsExpression(node) && !ts.isConstTypeReference(node.type)) || ts.isTypeAssertionExpression(node)
}

/** Whether a line is empty, or holds the start or the middle of a comment and no code before it. */
const isNoCode = (line: string): boolean => {
  const start = line.trimStart()
  return start === '' || ['//', '/*', '*'].some((mark) => start.startsWith(mark))
}

/** The lines whose type errors are silenced: the first line of code after `@ts-expect-error` or `@ts-ignore`. */
function silencedLines(text: string): (line: number) => boolean {
  const lines = text.split('\n')
  const firstCode = lines.findIndex((line) => !isNoCode(line))
  if (lines.slice(0, Math.max(firstCode, 0)).some((line) => line.includes('@ts-nocheck'))) return () => true
  const silenced = new Set<number>()
  lines.forEach((line, at) => {
    if (!isNoCode(line) || !(line.includes('@ts-expect-error') || line.includes('@ts-ignore'))) return
    let next = at + 1
    while (next < lines.length && isNoCode(lines[next])) next++
    silenced.add(next)
  })
  return (line) => silenced.has(line)
}

/** The type of a mock that takes anything: `any`, `jest.Mock`, `jest.MockedFunction<any>`. */
function isUntypedMockType(type: ts.TypeNode): boolean {
  return type.kind === ts.SyntaxKind.AnyKeyword ||
    (ts.isTypeReferenceNode(type) && /^(?:jest\.)?(?:Mock|MockedFunction|MockedFn|MockInstance|SpyInstance)$/.test(type.typeName.getText()) &&
      (type.typeArguments ?? []).every((given) => given.kind === ts.SyntaxKind.AnyKeyword))
}

/** A cast of a mock to one that takes anything: `as jest.Mock`, `as any`. */
function isUntypedMock(node: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(node)) node = node.expression
  if (!ts.isAsExpression(node) && !ts.isTypeAssertionExpression(node)) return false
  return isUntypedMockType(node.type)
}

/** Whether a function has a `return` of its own in one of these statements. */
function returnsIn(statements: readonly ts.Statement[]): boolean {
  const visit = (node: ts.Node): boolean => ts.isReturnStatement(node) || (!ts.isFunctionLike(node) && ts.forEachChild(node, visit) === true)
  return statements.some(visit)
}

/** A part of something, where the file has no expression for it: `const { findById } = repos.chats`. */
interface Piece { of: Place; name: string }
type Place = ts.Expression | Piece
const isNode = (place: Place): place is ts.Expression => 'kind' in place
const partOf = (place: Place): Piece | undefined => {
  if (!isNode(place)) return place
  const member = memberOf(place)
  return member && { of: member.on, name: member.name }
}

/** The value of a property: `chats: …`, or the name in `{ chats }`. */
const valueOf = (property: ts.ObjectLiteralElementLike): ts.Expression | undefined =>
  ts.isPropertyAssignment(property) ? property.initializer : ts.isShorthandPropertyAssignment(property) ? property.name : undefined

/** What a repository made in the file is made of: an object written out, or a class. */
type Part = ts.ObjectLiteralExpression | ts.ClassLikeDeclaration

/** What gives a name its meaning in the block, or the function, that holds it. */
type Declaration = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement | ts.FunctionDeclaration

function scopeOf(declaration: Declaration): ts.Node {
  let node: ts.Node = declaration.parent
  while (node.parent !== undefined && !ts.isBlock(node) && !ts.isFunctionLike(node) && !ts.isCaseBlock(node) && !ts.isModuleBlock(node) && !ts.isIterationStatement(node, false)) node = node.parent
  return node
}

/** The object of `jest.spyOn(factory, 'getRepositories')`. */
function spiedGetterOf(node: ts.Expression): ts.Expression | undefined {
  if (!ts.isCallExpression(node) || !/^(?:jest\.)?spyOn$/.test(node.expression.getText())) return undefined
  const [on, name] = node.arguments
  return name !== undefined && ts.isStringLiteralLike(name) && GETTER.test(name.text) ? on : undefined
}

/**
 * What the file does by hand, in the order of its lines:
 *
 * - `byHand`: a mock factory for a module that hands out the container.
 * - `cast`: a container given to `getRepositories` where the types do not check
 *   it, because it is cast on its way there, or because the mock is, or because
 *   the error is silenced.
 * - `ghost`: a stub of a method, or of a repository, that the container lacks.
 * - `rejectedRead`: a read made to fail by hand: a rejection, or a function that
 *   always throws or rejects.
 * - `untraced`: a failure that `methodsOf` cannot follow to a repository, on
 *   something that looks like a read of one. It is what keeps the count above
 *   true: a form that the search does not know shows up here, not nowhere.
 */
export function findRepositoryMocks(rel: string, text: string, shape: ContainerShape): RepositoryMockHit[] {
  if (!WORTH_READING.test(text)) return []
  const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
  const hits: RepositoryMockHit[] = []
  const seen = new Set<string>()
  const hit = (kind: RepositoryMockKind, node: ts.Node, what: string): void => {
    const key = `${kind}:${node.getStart()}`
    if (seen.has(key)) return
    seen.add(key)
    hits.push({ kind, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, what })
  }

  // Every value a name is given in the file, whatever its scope.
  const values = new Map<string, ts.Expression[]>()
  const functions = new Map<string, ts.FunctionLikeDeclaration[]>()
  const calls: ts.CallExpression[] = []
  const literals: ts.ObjectLiteralExpression[] = []
  const assignments: ts.BinaryExpression[] = []
  const scopes = new Map<ts.Node, Map<string, Declaration>>()
  const add = <T>(map: Map<string, T[]>, name: string, value: T) => map.set(name, [...(map.get(name) ?? []), value])
  /** A module that hands out the container, loaded without its types: `jest.requireMock('…/factory')`. */
  const isUntypedLoad = (node: ts.Expression): boolean =>
    ts.isCallExpression(node) && !node.typeArguments && /^(?:jest\.)?require(?:Mock|Actual)?$/.test(node.expression.getText()) &&
    node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0]) && namesContainer(rel, node.arguments[0].text)
  /** What such a load's parts are called: `const { getRepositories: mine } = …`. */
  const untypedGetters = new Set<string>()
  /** Classes the file takes from the application, as a suite on real repositories does. */
  const realClasses = new Set<string>()
  /** Classes the file writes itself. */
  const classes = new Map<string, ts.ClassLikeDeclaration>()
  const isSilenced = silencedLines(text)
  /** Whether a type error where this begins would not be reported. */
  const isUnchecked = (node: ts.Node): boolean => isSilenced(file.getLineAndCharacterOfPosition(node.getStart()).line)
  const collect = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node)) {
      const from = node.parent.parent.parent.moduleSpecifier
      if (ts.isStringLiteralLike(from) && /^@\/(?!.*__tests__)/.test(from.text)) realClasses.add(node.name.text)
    }
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) || ts.isFunctionDeclaration(node)) && node.name && ts.isIdentifier(node.name)) {
      const scope = scopeOf(node)
      scopes.set(scope, (scopes.get(scope) ?? new Map<string, Declaration>()).set(node.name.text, node))
    }
    // import { getRepositories as source } from …
    if (ts.isImportSpecifier(node) && node.propertyName && GETTER.test(node.propertyName.text)) add(values, node.name.text, node.propertyName as ts.Identifier)
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && isUntypedLoad(node.initializer)) {
      for (const part of node.name.elements) {
        const name = nameOf(part.name)
        if (name !== undefined && GETTER.test(nameOf(part.propertyName) ?? name)) untypedGetters.add(name)
      }
    }
    if (ts.isClassDeclaration(node) && node.name) classes.set(node.name.text, node)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isClassExpression(node.initializer)) classes.set(node.name.text, node.initializer)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) add(values, node.name.text, node.initializer)
    else if (ts.isFunctionDeclaration(node) && node.name) add(functions, node.name.text, node)
    else if (ts.isCallExpression(node)) calls.push(node)
    else if (ts.isObjectLiteralExpression(node)) literals.push(node)
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      assignments.push(node)
      if (ts.isIdentifier(node.left)) add(values, node.left.text, node.right)
    }
    ts.forEachChild(node, collect)
  }
  collect(file)

  /** The object literals an expression may stand for, through names, spreads and the functions that build them. */
  const objectsOf = (from: ts.Expression, passed = new Set<ts.Node>()): ts.ObjectLiteralExpression[] => {
    const node = bare(from)
    if (passed.has(node)) return []
    passed.add(node)
    if (ts.isObjectLiteralExpression(node)) {
      return [node, ...node.properties.flatMap((property) => (ts.isSpreadAssignment(property) ? objectsOf(property.expression, passed) : []))]
    }
    if (ts.isIdentifier(node)) return (values.get(node.text) ?? []).flatMap((value) => objectsOf(value, passed))
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap((side) => objectsOf(side, passed))
    const part = memberOf(node)
    if (part) {
      return objectsOf(part.on, passed).flatMap(({ properties }) => properties.flatMap((property) => {
        if (nameOf(property.name) !== part.name) return []
        return ts.isPropertyAssignment(property) ? objectsOf(property.initializer, passed) : ts.isShorthandPropertyAssignment(property) ? objectsOf(property.name, passed) : []
      }))
    }
    if (ts.isAwaitExpression(node)) return objectsOf(node.expression, passed)
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText()
      if (callee === 'Object.assign' || callee === 'plainRepositoryMocks') return node.arguments.flatMap((part) => objectsOf(part, passed))
      return [
        ...(functions.get(callee) ?? []),
        ...(values.get(callee) ?? []).map(bare).filter(isFunction),
      ].flatMap(answersOf).flatMap((answer) => objectsOf(answer, passed))
    }
    return []
  }

  /** What a name means where it is used. */
  const declarationOf = (name: ts.Identifier): Declaration | undefined => {
    for (let node: ts.Node = name; node !== undefined; node = node.parent) {
      const found = scopes.get(node)?.get(name.text)
      if (found) return found
    }
    return undefined
  }
  /** What a name is given after its declaration. */
  const assigned = new Map<Declaration, ts.Expression[]>()
  for (const { left, right } of assignments) {
    const declaration = ts.isIdentifier(left) ? declarationOf(left) : undefined
    if (declaration) assigned.set(declaration, [...(assigned.get(declaration) ?? []), right])
  }

  /** The functions an expression may stand for: one written there, a named one, the one inside `jest.fn(…)`. */
  const functionsOf = (from: ts.Expression, passed = new Set<ts.Node>()): ts.FunctionLikeDeclaration[] => {
    const node = bare(from)
    if (passed.has(node)) return []
    passed.add(node)
    if (isFunction(node)) return [node]
    if (ts.isCallExpression(node) && node.expression.getText() === 'jest.fn') return node.arguments.flatMap((given) => functionsOf(given, passed))
    if (!ts.isIdentifier(node)) return []
    const declaration = declarationOf(node)
    if (declaration === undefined) return []
    if (ts.isFunctionDeclaration(declaration)) return [declaration]
    if (!ts.isVariableDeclaration(declaration)) return []
    return [...(declaration.initializer ? [declaration.initializer] : []), ...(assigned.get(declaration) ?? [])].flatMap((value) => functionsOf(value, passed))
  }

  /** The classes of the file that an expression may be an instance of, with those they extend. */
  const classesOf = (from: ts.Expression, passed = new Set<ts.Node>()): ts.ClassLikeDeclaration[] => {
    const node = bare(from)
    if (passed.has(node)) return []
    passed.add(node)
    if (ts.isIdentifier(node)) return (values.get(node.text) ?? []).flatMap((value) => classesOf(value, passed))
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap((side) => classesOf(side, passed))
    if (ts.isCallExpression(node)) return functionsOf(node.expression).flatMap(answersOf).flatMap((answer) => classesOf(answer, passed))
    if (!ts.isNewExpression(node)) return []
    const chain = new Set<ts.ClassLikeDeclaration>()
    for (let next = classes.get(node.expression.getText()); next !== undefined && !chain.has(next);) {
      chain.add(next)
      const parent = next.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
      next = parent && classes.get(parent.expression.getText())
    }
    return [...chain]
  }
  const partsOf = (value: ts.Expression): Part[] => [...objectsOf(value), ...classesOf(value)]
  /** The stubs that a repository's value is made from by a function: `chats: loud({ findById })`. Another repository, or an object with none of its methods, is that function's own business. */
  const wrappedOf = (repoKey: string, value: ts.Expression): Part[] => {
    const node = bare(value)
    if (!ts.isCallExpression(node)) return []
    const own = node.arguments.filter((given) => !shape.has(memberOf(bare(given))?.name ?? ''))
    return own.flatMap((given) => objectsOf(given)).filter((part) => part.properties.some((property) => shape.hasMethod(repoKey, nameOf(property.name) ?? '')))
  }
  const membersOf = (part: Part): readonly (ts.ObjectLiteralElementLike | ts.ClassElement)[] => (ts.isObjectLiteralExpression(part) ? part.properties : part.members)

  /** A promise that rejects: `Promise.reject(e)`, `new Promise((_, reject) => reject(e))`, or what a function that only fails answers. */
  const isRejection = (from: ts.Expression, passed = new Set<ts.Node>()): boolean => {
    const node = ts.isAwaitExpression(from) ? bare(from.expression) : bare(from)
    if (passed.has(node)) return false
    passed.add(node)
    if (ts.isIdentifier(node)) return (values.get(node.text) ?? []).some((value) => isRejection(value, passed))
    if (ts.isNewExpression(node) && node.expression.getText() === 'Promise') {
      const [made] = node.arguments ?? []
      const reject = made && isFunction(made) ? nameOf(made.parameters[1]?.name) : undefined
      if (reject === undefined) return false
      const { body } = made as ts.ArrowFunction | ts.FunctionExpression
      const only = ts.isBlock(body) ? body.statements.length === 1 && ts.isExpressionStatement(body.statements[0]) ? body.statements[0].expression : undefined : body
      return only !== undefined && ts.isCallExpression(only) && only.expression.getText() === reject
    }
    return ts.isCallExpression(node) && (node.expression.getText() === 'Promise.reject' || alwaysFails(node.expression, passed))
  }
  /** Whether every way through a function fails: it reaches a `throw` with no `return` before it, or answers a rejection. */
  const failsAlways = (fn: ts.FunctionLikeDeclaration, passed: Set<ts.Node>): boolean => {
    if (fn.body === undefined) return false
    if (!ts.isBlock(fn.body)) return isRejection(fn.body, passed)
    const { statements } = fn.body
    const end = statements.findIndex((statement) => ts.isThrowStatement(statement) || ts.isReturnStatement(statement) ||
      (ts.isExpressionStatement(statement) && isRejection(statement.expression, passed) && ts.isAwaitExpression(statement.expression)))
    if (end < 0 || returnsIn(statements.slice(0, end))) return false
    const last = statements[end]
    return !ts.isReturnStatement(last) || (last.expression !== undefined && isRejection(last.expression, passed))
  }
  /** A function that only fails, written there or under a name, or a choice with one in it. */
  function alwaysFails(from: ts.Expression, passed = new Set<ts.Node>()): boolean {
    const node = bare(from)
    if (ts.isConditionalExpression(node)) return alwaysFails(node.whenTrue, passed) || alwaysFails(node.whenFalse, passed)
    const fns = functionsOf(node)
    return fns.length > 0 && fns.every((fn) => failsAlways(fn, passed))
  }
  /** The same, where a `jest.fn(…)` is a call that is looked at by itself. */
  const failsPlainly = (from: ts.Expression): boolean => {
    const node = bare(from)
    if (ts.isConditionalExpression(node)) return failsPlainly(node.whenTrue) || failsPlainly(node.whenFalse)
    if (ts.isCallExpression(node)) return false
    // Also when a function only passes its call on to one.
    if (handsTo(node).some((next) => ts.isIdentifier(next) && (values.get(next.text) ?? []).some((value) => ts.isCallExpression(bare(value))))) return false
    return alwaysFails(node)
  }

  // ─── where a name comes from ───────────────────────────────────────────────
  /** The calls of each function of the file. */
  const callsOf = new Map<ts.Node, ts.CallExpression[]>()
  for (const call of calls) for (const fn of functionsOf(call.expression)) callsOf.set(fn, [...(callsOf.get(fn) ?? []), call])
  /** What a list written out holds, or the values of an object. */
  const elementsOf = (from: Place, passed = new Set<ts.Node>()): Place[] => {
    if (!isNode(from)) return []
    const node = bare(from)
    if (passed.has(node)) return []
    passed.add(node)
    if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((element) => (ts.isSpreadElement(element) ? elementsOf(element.expression, passed) : [element]))
    if (ts.isCallExpression(node) && node.expression.getText() === 'Object.values' && node.arguments.length === 1) return valuesIn(node.arguments[0])
    return ts.isIdentifier(node) ? (values.get(node.text) ?? []).flatMap((value) => elementsOf(value, passed)) : []
  }
  /** Each value of an object, and whichever one, for an object that is not written out: `Object.values(repos.chats)`. */
  const valuesIn = (of: ts.Expression): Place[] => [...objectsOf(of).flatMap(({ properties }) => properties.flatMap((property) => {
    const name = nameOf(property.name)
    return name === undefined ? [] : [{ of, name }]
  })), { of, name: ANY }]
  /** The part of each pair that `[name, value]` takes from a list. */
  const pairedAt = (from: Place, at: number): Place[] => {
    const found = elementsOf(from)[at]
    return found === undefined ? [] : [found]
  }
  const everGiven = new Map<Declaration, Place[]>()
  /** Everything a name is given: at its declaration, later, by a loop, by a call, or out of a larger thing. */
  const givenTo = (declaration: Declaration): Place[] => {
    // Kept, so that a part is the same object each time and a circle of names ends.
    const found = everGiven.get(declaration) ?? findGiven(declaration)
    everGiven.set(declaration, found)
    return found
  }
  const findGiven = (declaration: Declaration): Place[] => {
    if (ts.isFunctionDeclaration(declaration)) return []
    const given: Place[] = [...(declaration.initializer ? [declaration.initializer] : []), ...(assigned.get(declaration) ?? [])]
    const { parent } = declaration
    if (ts.isBindingElement(declaration)) {
      const holders = givenTo(parent.parent as ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement)
      if (ts.isArrayBindingPattern(parent)) return [...given, ...pairsOf(parent.parent, parent.elements.indexOf(declaration)), ...holders.flatMap((holder) => pairedAt(holder, parent.elements.indexOf(declaration)))]
      const name = nameOf(declaration.propertyName ?? declaration.name)
      return name === undefined ? given : [...given, ...holders.map((of) => ({ of, name }))]
    }
    if (ts.isParameter(declaration)) {
      const fn = declaration.parent
      const at = fn.parameters.indexOf(declaration)
      for (const call of callsOf.get(fn) ?? []) if (call.arguments.length > at) given.push(call.arguments[at])
      // [a, b].forEach((each) => …)
      const over = at === 0 && isFunction(fn) && ts.isCallExpression(fn.parent) ? memberOf(fn.parent.expression) : undefined
      if (over && /^(?:forEach|map|flatMap)$/.test(over.name)) given.push(...elementsOf(over.on))
      // it.each([['chats', repos.chats.findById]])('…', (name, mock) => …)
      const table = isFunction(fn) && ts.isCallExpression(fn.parent) && ts.isCallExpression(fn.parent.expression) ? fn.parent.expression : undefined
      if (table && memberOf(table.expression)?.name === 'each' && table.arguments.length > 0) {
        for (const row of elementsOf(table.arguments[0])) {
          if (isNode(row) && ts.isArrayLiteralExpression(bare(row))) given.push(...pairedAt(row, at))
          else if (at === 0) given.push(row)
        }
      }
    } else if (ts.isForOfStatement(parent.parent)) given.push(...elementsOf(parent.parent.expression))
    return given
  }
  /** `for (const [name, mock] of Object.entries(mocks))`. */
  const pairsOf = (whole: ts.Node, at: number): Place[] => {
    const over = at === 1 && ts.isVariableDeclaration(whole) && ts.isForOfStatement(whole.parent.parent) ? bare(whole.parent.parent.expression) : undefined
    return over && ts.isCallExpression(over) && over.expression.getText() === 'Object.entries' && over.arguments.length === 1 ? valuesIn(over.arguments[0]) : []
  }
  /** What `holder.name` is, where the file writes the holder out. */
  const propertiesAt = ({ of, name }: Piece): ts.ObjectLiteralElementLike[] =>
    objectsAt(of).flatMap(({ properties }) => properties.filter((property) => nameOf(property.name) === name))
  function objectsAt(place: Place): ts.ObjectLiteralExpression[] {
    if (isNode(place)) {
      const node = bare(place)
      const declaration = ts.isIdentifier(node) ? declarationOf(node) : undefined
      // `options.find`, where a call of the function says what `options` is.
      const handed = declaration && ts.isParameter(declaration) ? givenTo(declaration).filter((one) => one !== declaration.initializer) : []
      return [...objectsOf(node), ...handed.flatMap((one) => (isNode(one) ? objectsOf(one) : objectsAt(one)))]
    }
    return propertiesAt(place).flatMap((property) => {
      const value = valueOf(property)
      return value ? objectsOf(value) : []
    })
  }

  /**
   * The places a name or a part leads back to, itself among them. Two
   * expressions are the same mock when they have a place in common, so this is
   * how a mock is known again under another name.
   */
  const placesOf = (from: Place, passed = new Set<unknown>()): (string | ts.Node)[] => {
    const node = isNode(from) ? bare(from) : from
    if (passed.has(node)) return []
    passed.add(node)
    const part = partOf(node)
    if (part) {
      const properties = propertiesAt(part)
      return [
        ...(isNode(node) ? [node.getText().replace(/\s|[?!]/g, '')] : []),
        ...properties,
        ...properties.flatMap((property) => {
          const value = valueOf(property)
          return value ? placesOf(value, passed) : []
        }),
      ]
    }
    if (!isNode(node) || !ts.isIdentifier(node)) return []
    const declaration = declarationOf(node)
    return [node.text, ...(declaration ? [declaration, ...givenTo(declaration).flatMap((given) => placesOf(given, passed))] : [])]
  }

  /** The names a value may be, where the file writes them all out; otherwise any. */
  const namesOf = (from: Place, passed = new Set<Place>()): string[] => {
    const node = isNode(from) ? bare(from) : from
    if (passed.has(node)) return []
    passed.add(node)
    if (isNode(node) && ts.isStringLiteralLike(node)) return [node.text]
    const declaration = isNode(node) && ts.isIdentifier(node) ? declarationOf(node) : undefined
    const given = declaration ? givenTo(declaration) : partOf(node) ? propertiesAt(partOf(node)!).flatMap((property) => valueOf(property) ?? []) : []
    return given.length === 0 ? [ANY] : given.flatMap((one) => namesOf(one, passed))
  }
  /** The functions of the file that a call may run, also when a table of cases or a caller gives them. */
  const runBy = (callee: ts.Expression): ts.FunctionLikeDeclaration[] => {
    const known = functionsOf(callee)
    const node = bare(callee)
    const declaration = known.length === 0 && ts.isIdentifier(node) ? declarationOf(node) : undefined
    return declaration ? givenTo(declaration).flatMap((given) => (isNode(given) ? functionsOf(given) : [])) : known
  }

  /** What a stub hands its call to: itself, and for `(...a) => mockFind(...a)` also `mockFind`. */
  const handsTo = (from: ts.Expression, passed = new Set<ts.Node>()): ts.Expression[] => {
    const node = bare(from)
    if (passed.has(node)) return []
    passed.add(node)
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap((side) => handsTo(side, passed))
    if (ts.isBinaryExpression(node)) return [node.left, node.right].flatMap((side) => handsTo(side, passed))
    if (ts.isCallExpression(node) && node.expression.getText() === 'jest.fn') return node.arguments.flatMap((given) => handsTo(given, passed))
    const itself = ts.isIdentifier(node) || memberOf(node) ? [node] : []
    // jest.fn().mockImplementation((id) => mockFind(id))
    const chain = ts.isCallExpression(node) ? memberOf(node.expression) : undefined
    const inChain = chain && /^mock[A-Z]/.test(chain.name) ? [chain.on, ...(ts.isCallExpression(node) && TAKES_FUNCTION.test(node.expression.getText()) ? node.arguments : [])] : []
    return [
      ...itself,
      ...inChain.flatMap((next) => handsTo(next, passed)),
      ...functionsOf(node).flatMap(answersOf).flatMap((answer) => askedFor(answer, passed)),
    ]
  }
  /** The functions whose answer an expression is. */
  function askedFor(from: ts.Expression, passed: Set<ts.Node>): ts.Expression[] {
    const node = bare(from)
    const follow = (next: ts.Expression) => askedFor(next, passed)
    if (ts.isAwaitExpression(node)) return follow(node.expression)
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap(follow)
    if (ts.isBinaryExpression(node)) return [node.left, node.right].flatMap(follow)
    if (ts.isIdentifier(node)) {
      // const row = await mockFind(id); return row
      const declaration = declarationOf(node)
      if (declaration === undefined || passed.has(declaration) || !ts.isVariableDeclaration(declaration) || declaration.initializer === undefined) return []
      passed.add(declaration)
      return follow(declaration.initializer)
    }
    if (!ts.isCallExpression(node)) return []
    const callee = memberOf(node.expression)
    if (callee && /^(?:call|apply)$/.test(callee.name)) return handsTo(callee.on, passed)
    if (callee && /^(?:then|catch|finally)$/.test(callee.name)) return follow(callee.on)
    if (node.expression.getText() === 'Promise.resolve') return node.arguments.flatMap(follow)
    return handsTo(node.expression, passed)
  }

  /**
   * Whether a container lost its type anywhere on its way here: where it is
   * made, in what is given to its name, or in the function that builds it.
   */
  const isCastOnTheWay = (from: ts.Expression, passed = new Set<ts.Node>()): boolean => {
    if (passed.has(from)) return false
    passed.add(from)
    if (isBlindCast(from) || isUnchecked(from)) return true
    const follow = (next: ts.Expression): boolean => isCastOnTheWay(next, passed)
    /** `holder.name`, and `const { name } = holder`. */
    const followPart = (holder: ts.Expression, name: string | undefined): boolean =>
      follow(holder) || objectsOf(holder).some(({ properties }) => properties.some((property) => {
        if (name === undefined || nameOf(property.name) !== name) return false
        return ts.isPropertyAssignment(property) ? follow(property.initializer) : ts.isShorthandPropertyAssignment(property) && follow(property.name)
      }))

    const node = ts.isAwaitExpression(from) ? from.expression : bare(from)
    if (node !== from) return follow(node)
    if (ts.isConditionalExpression(node)) return follow(node.whenTrue) || follow(node.whenFalse)
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) return follow(node.right)
      return /^(?:\?\?|\|\||&&)$/.test(node.operatorToken.getText()) && (follow(node.left) || follow(node.right))
    }
    if (ts.isObjectLiteralExpression(node)) return node.properties.some((property) => isUnchecked(property) || (ts.isSpreadAssignment(property) && follow(property.expression)))
    if (ts.isCallExpression(node)) {
      if (node.expression.getText() === 'Object.assign') return node.arguments.some(follow)
      return functionsOf(node.expression).some((fn) => isBlindType(fn.type) || answersOf(fn).some(follow))
    }
    const member = memberOf(node)
    if (member) return followPart(member.on, member.name)

    const declaration = ts.isIdentifier(node) ? declarationOf(node) : undefined
    if (declaration === undefined || ts.isFunctionDeclaration(declaration)) return false
    if ((assigned.get(declaration) ?? []).some(follow) || (declaration.initializer !== undefined && follow(declaration.initializer))) return true
    if (ts.isBindingElement(declaration)) {
      const whole = declaration.parent.parent
      return ts.isVariableDeclaration(whole) && whole.initializer !== undefined && followPart(whole.initializer, nameOf(declaration.propertyName ?? declaration.name))
    }
    if (isBlindType(declaration.type)) return true
    if (!ts.isParameter(declaration)) return false
    // A parameter is what the calls of its function give it.
    const fn = declaration.parent
    const at = fn.parameters.indexOf(declaration)
    return calls.some((call) => call.arguments.length > at && functionsOf(call.expression).some((called) => called === fn) && follow(call.arguments[at]))
  }

  /** Whether an expression is the function that gives the container, or a mock of it under another name. */
  const isGetter = (from: ts.Expression, passed = new Set<ts.Node>()): boolean => {
    const node = bare(from)
    if (passed.has(node)) return false
    passed.add(node)
    if (spiedGetterOf(node)) return true
    const member = memberOf(node)
    if (member) return GETTER.test(member.name)
    if (!ts.isIdentifier(node)) return false
    return GETTER.test(node.text) || forwarded.has(node.text) || untypedGetters.has(node.text) || (values.get(node.text) ?? []).some((value) => isGetter(value, passed))
  }

  /** Whether that function, on its way here, lost the type of what it answers. */
  const losesType = (from: ts.Expression, passed = new Set<ts.Node>()): boolean => {
    if (passed.has(from)) return false
    passed.add(from)
    if (isUntypedMock(from)) return true
    const node = ts.isParenthesizedExpression(from) ? from.expression : from
    if (node !== from) return losesType(node, passed)
    if (isUntypedLoad(node)) return true
    const spied = spiedGetterOf(node)
    if (spied) return isBlindCast(spied) || isUntypedLoad(spied) || (ts.isIdentifier(spied) && (values.get(spied.text) ?? []).some(isUntypedLoad))
    const member = memberOf(node)
    if (member) return isUntypedLoad(member.on) || (ts.isIdentifier(member.on) && (values.get(member.on.text) ?? []).some(isUntypedLoad)) || isUntypedMockOf(member)
    if (ts.isIdentifier(node) && untypedGetters.has(node.text)) return true
    return ts.isIdentifier(node) && (values.get(node.text) ?? []).some((value) => isGetter(value) && losesType(value, passed))
  }

  /** `const factory = jest.requireMock(…) as { getRepositories: jest.Mock }`. */
  const isUntypedMockOf = ({ on, name }: { on: ts.Expression; name: string }): boolean => {
    const holders = ts.isIdentifier(on) ? values.get(on.text) ?? [] : [on]
    return holders.some((holder) => {
      while (ts.isParenthesizedExpression(holder)) holder = holder.expression
      return ts.isAsExpression(holder) && ts.isTypeLiteralNode(holder.type) && holder.type.members.some((part) =>
        ts.isPropertySignature(part) && nameOf(part.name) === name && part.type !== undefined && isUntypedMockType(part.type))
    })
  }

  /** Names a by-hand factory answers with: `getRepositories: () => mockGetRepos()`, `getRepositories: mockGetRepos`. */
  const forwarded = new Set<string>()
  /** What `getRepositories: …` in a literal gives: the container's expressions. */
  const answersOfGetter = (from: ts.Expression): ts.Expression[] => {
    return functionsOf(from).flatMap(answersOf)
  }

  const handedOver: ts.Expression[] = []
  for (const literal of literals) {
    for (const property of literal.properties) {
      if (!GETTER.test(nameOf(property.name) ?? '')) continue
      if (ts.isMethodDeclaration(property)) handedOver.push(...answersOf(property))
      if (!ts.isPropertyAssignment(property)) continue
      const value = bare(property.initializer)
      if (ts.isIdentifier(value)) forwarded.add(value.text)
      for (const answer of answersOfGetter(value)) {
        handedOver.push(answer)
        const inner = bare(answer)
        if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && !functions.has(inner.expression.text)) forwarded.add(inner.expression.text)
      }
    }
  }

  // ─── byHand, and the containers handed to a mock of the getter ─────────────
  for (const call of calls) {
    const member = memberOf(call.expression)
    if (!member) continue
    if (ts.isIdentifier(member.on) && member.on.text === 'jest' && (member.name === 'mock' || member.name === 'doMock') && call.arguments.length > 1) {
      const target = bare(call.arguments[0])
      const spelled = ts.isIdentifier(target) ? (values.get(target.text) ?? []).map(bare) : [target]
      if (spelled.some((name) => ts.isStringLiteralLike(name) && namesContainer(rel, name.text))) hit('byHand', call, call.arguments[0].getText())
    }
    if (!HANDS_OVER.test(member.name) || call.arguments.length === 0) continue
    // `jest.fn().mockReturnValue(…)` as the getter's value in a factory.
    let holder: ts.Node = call
    while (ts.isPropertyAccessExpression(holder.parent) || ts.isCallExpression(holder.parent) || ts.isAsExpression(holder.parent)) holder = holder.parent
    const inFactory = ts.isPropertyAssignment(holder.parent) && holder.parent.initializer === holder && GETTER.test(nameOf(holder.parent.name) ?? '')
    if (!inFactory && !isGetterChain(member.on)) continue
    const answers = member.name.startsWith('mockImplementation') ? answersOfGetter(call.arguments[0]) : [call.arguments[0]]
    handedOver.push(...answers)
    if (!inFactory && (isUnchecked(call) || losesType(chainRoot(member.on))) && !answers.some((answer) => isCastOnTheWay(answer))) hit('cast', call, 'the types do not check the call')
  }
  function chainRoot(node: ts.Expression): ts.Expression {
    // getRepositories.mockReturnValueOnce(a).mockReturnValue(b)
    while (ts.isCallExpression(node) && HANDS_OVER.test(memberOf(node.expression)?.name ?? '')) node = memberOf(node.expression)!.on
    return node
  }
  function isGetterChain(node: ts.Expression): boolean {
    return isGetter(chainRoot(node))
  }
  for (const container of handedOver) {
    if (isCastOnTheWay(container)) hit('cast', container, 'the container is cast')
  }

  // ─── ghost ─────────────────────────────────────────────────────────────────
  const mocksSomething = (node: ts.Expression, passed = new Set<ts.Node>()): boolean => {
    const value = bare(node)
    if (passed.has(value)) return false
    passed.add(value)
    if (isFunction(value)) return true
    if (ts.isCallExpression(value)) {
      if (/\bjest\.fn\b/.test(value.getText())) return true
      // `createMock()`, whose answer is a `jest.fn` of its own.
      const answers = ts.isIdentifier(value.expression) ? functionsOf(value.expression).flatMap(answersOf) : []
      return answers.length > 0 && answers.every((answer) => /^jest\s*\.\s*fn\b/.test(bare(answer).getText()))
    }
    if (memberOf(value)) return propertiesAt(partOf(value)!).some((property) => ts.isMethodDeclaration(property) || (ts.isPropertyAssignment(property) && !ts.isIdentifier(bare(property.initializer)) && mocksSomething(property.initializer, passed)))
    return ts.isIdentifier(value) && ((values.get(value.text) ?? []).some((given) => !ts.isIdentifier(bare(given)) && mocksSomething(given, passed)) || functions.has(value.text))
  }
  /** Names in the file that stand for a method or a repository: `{ chats: mockChats }`, `{ findById: mockFindById }`. */
  type Known = Map<string | ts.Node, Set<string>>
  const methodNamed: Known = new Map()
  const repositoryNamed: Known = new Map()
  const remember = (map: Known, value: ts.Expression, what: string) => {
    for (const place of placesOf(value)) map.set(place, (map.get(place) ?? new Set()).add(what))
  }
  const rememberMethod = (stubs: readonly ts.Expression[], what: string) => {
    for (const stub of stubs) remember(methodNamed, stub, what)
  }
  interface StubbedMethod { name: string; node: ts.Node }
  const stubbedMethods = (part: Part): StubbedMethod[] =>
    membersOf(part).flatMap((property): StubbedMethod[] => {
      const name = nameOf(property.name)
      if (name === undefined) return []
      if (ts.isMethodDeclaration(property)) return [{ name, node: property }]
      if ((ts.isPropertyAssignment(property) || ts.isPropertyDeclaration(property)) && property.initializer && mocksSomething(property.initializer)) return [{ name, node: property }]
      if (ts.isShorthandPropertyAssignment(property) && mocksSomething(property.name)) return [{ name, node: property }]
      return []
    })
  /** What a member hands its call to, however it is written. */
  const stubsAt = (member: ts.ObjectLiteralElementLike | ts.ClassElement): ts.Expression[] => {
    if (ts.isMethodDeclaration(member)) return answersOf(member).flatMap((answer) => askedFor(answer, new Set()))
    if (ts.isGetAccessor(member)) return answersOf(member).flatMap((answer) => handsTo(answer))
    const value = ts.isPropertyDeclaration(member) ? member.initializer : valueOf(member as ts.ObjectLiteralElementLike)
    return value ? handsTo(value) : []
  }
  const readRepository = (repoKey: string, value: ts.Expression): void => {
    remember(repositoryNamed, value, repoKey)
    for (const part of [...partsOf(value), ...wrappedOf(repoKey, value)]) {
      for (const member of membersOf(part)) {
        const name = nameOf(member.name)
        if (name !== undefined) rememberMethod(stubsAt(member), `${repoKey}.${name}`)
      }
      for (const { name, node } of stubbedMethods(part)) {
        if (!shape.hasMethod(repoKey, name)) hit('ghost', node, `${repoKey}.${name}`)
      }
    }
  }
  /** The stubs of a repository the container lacks, or the repository itself when its value cannot be read here. */
  const readMissing = (repoKey: string, value: ts.Expression, at: ts.Node): void => {
    const parts = objectsOf(value)
    for (const part of parts) for (const { name, node } of stubbedMethods(part)) hit('ghost', node, `${repoKey}.${name}`)
    if (parts.length === 0 && couldBeRepository(value)) hit('ghost', at, repoKey)
  }
  /** Not a plain value, nor a function: a name, a call or a part whose object is made elsewhere, or a `new`. */
  function couldBeRepository(value: ts.Expression, passed = new Set<ts.Node>()): boolean {
    const node = ts.isAwaitExpression(value) ? bare(value.expression) : bare(value)
    if (passed.has(node) || mocksSomething(node)) return false
    passed.add(node)
    if (ts.isIdentifier(node)) {
      const given = values.get(node.text) ?? []
      return node.text !== 'undefined' && (given.length === 0 || given.some((one) => couldBeRepository(one, passed)))
    }
    if (ts.isNewExpression(node)) return !/^(?:Map|Set|WeakMap|Date|Error)$/.test(node.expression.getText()) && !realClasses.has(node.expression.getText())
    return ts.isCallExpression(node) || memberOf(node) !== undefined
  }
  const readContainer = (literal: ts.ObjectLiteralExpression, certain: boolean): void => {
    for (const property of literal.properties) {
      const repoKey = nameOf(property.name)
      const value = valueOf(property)
      if (repoKey === undefined || value === undefined) continue
      if (shape.has(repoKey)) readRepository(repoKey, value)
      // A test that returns its pieces calls one of them `linksRepo`; no repository is named so.
      else if (certain && !/Repo(?:sitory)?$/.test(repoKey)) readMissing(repoKey, value, property)
    }
  }
  for (const container of handedOver) for (const literal of objectsOf(container)) readContainer(literal, true)

  // The other ways to a container: whoever is given it, it goes by the name, or the type, of one.
  const containers: ts.Expression[] = []
  /** The value of such a name, or what it answers when it is a function. */
  const named = (value: ts.Expression): void => {
    containers.push(value, ...functionsOf(value).flatMap(answersOf))
  }
  /** `repos`, `ctx.repos`, and a name that stands for either. */
  const isContainer = (from: Place, passed = new Set<ts.Node>()): boolean => {
    if (!isNode(from)) return isContainerName(from.name)
    const node = bare(from)
    if (passed.has(node)) return false
    passed.add(node)
    const member = memberOf(node)
    if (member) return isContainerName(member.name)
    if (ts.isCallExpression(node)) return isGetter(node.expression) || isContainer(node.expression, passed)
    if (!ts.isIdentifier(node)) return false
    if (isContainerName(node.text)) return true
    const declaration = declarationOf(node)
    return (declaration !== undefined && !ts.isBindingElement(declaration) && isContainerType(declaration.type)) ||
      (values.get(node.text) ?? []).some((value) => isContainer(value, passed))
  }
  const visitContainers = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && node.initializer &&
      (isContainerName(nameOf(node.name as ts.BindingName)) || (!ts.isBindingElement(node) && isContainerType(node.type)))) named(node.initializer)
    else if (ts.isPropertyAssignment(node) && isContainerName(nameOf(node.name))) named(node.initializer)
    else if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && (isContainerName(nameOf(node.name)) || isContainerType(node.type))) containers.push(...answersOf(node))
    else if (isFunction(node) && isContainerType(node.type)) containers.push(...answersOf(node))
    else if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node)) && isContainerType(node.type)) containers.push(node.expression)
    ts.forEachChild(node, visitContainers)
  }
  visitContainers(file)
  for (const { left, right } of assignments) if (isContainer(left)) named(right)
  for (const call of calls) {
    const callee = bare(call.expression)
    const member = memberOf(callee)
    // buildRepos.mockReturnValue({ … })
    if (member && HANDS_OVER.test(member.name) && call.arguments.length > 0 && isContainer(chainRoot(member.on))) named(call.arguments[0])
    if (callee.getText() === 'Object.assign' && call.arguments.length > 1 && isContainer(call.arguments[0])) containers.push(...call.arguments.slice(1))
    if (TAKES_STUBS.test(callee.getText())) containers.push(...call.arguments)
    // What the call gives a parameter called `repos`.
    for (const fn of functionsOf(call.expression)) {
      fn.parameters.forEach((parameter, at) => {
        if (call.arguments.length > at && (isContainerName(nameOf(parameter.name)) || isContainerType(parameter.type))) named(call.arguments[at])
      })
    }
  }
  /** `{ repos, spies }`: what a builder returns when it gives the container and its parts. */
  const isBundle = (literal: ts.ObjectLiteralExpression): boolean => literal.properties.some((property) => isContainerName(nameOf(property.name)))
  for (const container of containers) for (const literal of objectsOf(container)) readContainer(literal, !isBundle(literal))

  // Under any other name: one with two live repositories is a container. In any literal, an
  // object that finds things is a repository, and so is one with the name of a retired one.
  for (const literal of literals) {
    const live = literal.properties.filter((property) => {
      const repoKey = nameOf(property.name)
      const value = valueOf(property)
      return repoKey !== undefined && shape.has(repoKey) && value !== undefined && objectsOf(value).some((part) => stubbedMethods(part).length > 0)
    })
    readContainer(literal, live.length > 1)
    if (isBundle(literal)) continue
    for (const property of literal.properties) {
      const repoKey = nameOf(property.name)
      const value = valueOf(property)
      if (repoKey === undefined || value === undefined || shape.has(repoKey) || /Repo(?:sitory)?$/.test(repoKey)) continue
      const stubs = objectsOf(value).flatMap(stubbedMethods)
      if (stubs.some(({ name }) => FINDS.test(name) || (RETIRED_REPOSITORIES.has(repoKey) && shape.someHas(name)))) readMissing(repoKey, value, property)
    }
  }
  /** The live repositories an expression may stand for: `repos.chats`, a name for it, what a function answers. */
  const repositoriesOf = (from: Place, passed = new Set<unknown>()): string[] => {
    const node = isNode(from) ? (ts.isAwaitExpression(from) ? bare(from.expression) : bare(from)) : from
    if (passed.has(node)) return []
    passed.add(node)
    const known = new Set(placesOf(node).flatMap((place) => [...(repositoryNamed.get(place) ?? [])]))
    const follow = (next: Place): void => repositoriesOf(next, passed).forEach((repoKey) => known.add(repoKey))
    const part = partOf(node)
    if (part) {
      // Taken out of something, it is a repository when that is a container.
      if (part.name === ANY && isContainer(part.of)) known.add(ANY)
      if (shape.has(part.name) && (isNode(node) || isContainer(part.of))) known.add(part.name)
      else for (const property of propertiesAt(part)) [valueOf(property)].forEach((value) => value && follow(value))
    } else if (isNode(node) && ts.isElementAccessExpression(node)) {
      if (isContainer(node.expression)) known.add(ANY)
    } else if (isNode(node) && ts.isCallExpression(node)) runBy(node.expression).flatMap(answersOf).forEach(follow)
    else if (isNode(node) && ts.isIdentifier(node)) {
      for (const value of values.get(node.text) ?? []) follow(value)
      const declaration = declarationOf(node)
      if (declaration) givenTo(declaration).forEach(follow)
    }
    return [...known]
  }
  // repos.chats = { … }, repos.chats.findById = jest.fn(), and the same of a repository that is gone
  const givenLive = new Set(assignments.flatMap(({ left }) => {
    const member = memberOf(left)
    return member && shape.has(member.name) ? [member.on.getText()] : []
  }))
  for (const call of calls) {
    // Object.assign(repos.chats, { … }), and the same over one that is gone
    if (call.expression.getText() !== 'Object.assign' || call.arguments.length < 2 || isContainer(call.arguments[0])) continue
    const [over, ...given] = call.arguments
    for (const repoKey of repositoriesOf(over)) if (repoKey !== ANY) for (const more of given) readRepository(repoKey, more)
    const owner = memberOf(bare(over))
    if (owner && !shape.has(owner.name) && (RETIRED_REPOSITORIES.has(owner.name) || givenLive.has(owner.on.getText()) || isContainer(owner.on))) {
      for (const more of given) readMissing(owner.name, more, call)
    }
  }
  for (const { left, right } of assignments) {
    const last = memberOf(left)
    if (!last) continue
    const own = bare(last.on)
    if (ts.isIdentifier(own)) {
      for (const repoKey of repositoriesOf(own)) {
        rememberMethod(handsTo(right), `${repoKey}.${last.name}`)
        if (repoKey !== ANY && mocksSomething(right) && !shape.hasMethod(repoKey, last.name)) hit('ghost', left, `${repoKey}.${last.name}`)
      }
    }
    if (!shape.has(last.name) && (givenLive.has(last.on.getText()) || isContainer(last.on))) readMissing(last.name, right, left)
    const owner = memberOf(bare(last.on))
    if (owner && shape.has(owner.name)) rememberMethod(handsTo(right), `${owner.name}.${last.name}`)
    if (owner && mocksSomething(right) && (shape.has(owner.name) || isContainer(owner.on))) {
      if (!shape.hasMethod(owner.name, last.name)) hit('ghost', left, `${owner.name}.${last.name}`)
    } else if (shape.has(last.name)) readRepository(last.name, right)
  }

  // ─── rejectedRead ──────────────────────────────────────────────────────────
  /** A method picked by a value, `repos.chats[method]` or `jest.spyOn(repos.chats, method)`: each one it may be. */
  const eachNamed = (on: ts.Expression, method: ts.Expression): string[] =>
    repositoriesOf(on).flatMap((repoKey) => namesOf(method).map((name) => `${repoKey}.${name}`))
  /**
   * The door from a mock to the `repository.method` names it may stand for. Each
   * way of failing a read asks it, however the test reached the mock.
   */
  const methodsOf = (from: Place, passed = new Set<unknown>()): string[] => {
    const node = isNode(from) ? bare(from) : from
    if (passed.has(node)) return []
    passed.add(node)
    const known = placesOf(node).flatMap((place) => [...(methodNamed.get(place) ?? [])])
    const follow = (next: Place): string[] => methodsOf(next, passed)
    const part = partOf(node)
    if (part) {
      return [...known, ...repositoriesOf(part.of).map((repoKey) => `${repoKey}.${part.name}`), ...propertiesAt(part).flatMap((property) => {
        const value = valueOf(property)
        return value ? follow(value) : []
      })]
    }
    if (!isNode(node)) return known
    if (ts.isElementAccessExpression(node)) return eachNamed(node.expression, node.argumentExpression)
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap(follow)
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node)
      return [...known, ...(declaration ? givenTo(declaration).flatMap(follow) : [])]
    }
    if (!ts.isCallExpression(node)) return []
    const callee = memberOf(node.expression)
    // jest.spyOn(repos.chats, 'findById')
    if (callee?.name === 'spyOn' && node.arguments.length > 1) return eachNamed(node.arguments[0], node.arguments[1])
    // mock.mockResolvedValueOnce(a).mockRejectedValueOnce(b)
    if (callee && /^mock[A-Z]/.test(callee.name)) return follow(callee.on)
    const fns = runBy(node.expression)
    // asMock(repos.chats.findById), whose function is in another file
    if (fns.length === 0) return callee ? [] : node.arguments.flatMap(follow)
    return fns.flatMap((fn) => answersOf(fn).flatMap((answer) => {
      const inner = bare(answer)
      const at = ts.isIdentifier(inner) ? fn.parameters.findIndex((parameter) => nameOf(parameter.name as ts.BindingName) === inner.text) : -1
      return at < 0 ? follow(answer) : node.arguments.length > at ? follow(node.arguments[at]) : []
    }))
  }
  /** `chats: { findById: jest.fn().mockRejectedValue(e) }`: the method and the repository are around the call. */
  const methodAround = (call: ts.CallExpression, passed = new Set<ts.Node>()): string[] => {
    if (passed.has(call)) return []
    passed.add(call)
    let node: ts.Node = call
    while (!ts.isPropertyAssignment(node.parent) && !ts.isPropertyDeclaration(node.parent)) {
      const { parent } = node
      // repos.chats.findById = jest.fn().mockRejectedValue(e)
      if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === node) return methodsOf(parent.left)
      if (!ts.isPropertyAccessExpression(parent) && !ts.isCallExpression(parent) && !ts.isAsExpression(parent) && !ts.isParenthesizedExpression(parent) && !ts.isConditionalExpression(parent)) {
        if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return methodsOf(parent.name)
        // const failing = () => jest.fn().mockRejectedValue(e), called where the stub goes
        let fn: ts.Node = parent
        if (ts.isReturnStatement(parent)) while (fn.parent !== undefined && !ts.isFunctionLike(fn)) fn = fn.parent
        return (callsOf.get(fn) ?? []).flatMap((made) => methodAround(made, passed))
      }
      node = parent
    }
    const method = nameOf(node.parent.name)
    const part = node.parent.parent as Part
    if (method === undefined) return [...(repositoryOf.get(part) ?? [])].map((repoKey) => `${repoKey}.${ANY}`)
    return [...(methodNamed.get(node.parent) ?? []), ...(repositoryOf.get(part) ?? [])].map((repoKey) => `${repoKey}.${method}`)
  }
  const isRead = (named: string): boolean => {
    const [repoKey, method] = named.split('.')
    if (method === ANY) return true
    return repoKey === ANY ? shape.someReads(method) : shape.isRead(repoKey, method)
  }
  const repositoryOf = new Map<Part, Set<string>>()
  const isPartOf = (part: Part, repoKey: string) => repositoryOf.set(part, (repositoryOf.get(part) ?? new Set()).add(repoKey))
  for (const literal of literals) {
    for (const property of literal.properties) {
      const repoKey = nameOf(property.name)
      if (repoKey === undefined || !shape.has(repoKey)) continue
      const value = valueOf(property)
      if (value) for (const part of [...partsOf(value), ...wrappedOf(repoKey, value)]) isPartOf(part, repoKey)
    }
  }
  // repos.chats = { … }
  for (const { left, right } of assignments) {
    const member = memberOf(left)
    if (member && shape.has(member.name)) for (const part of [...partsOf(right), ...wrappedOf(member.name, right)]) isPartOf(part, member.name)
  }
  for (const call of calls) {
    if (call.expression.getText() !== 'Object.assign') continue
    for (const repoKey of repositoriesOf(call.arguments[0])) for (const more of call.arguments.slice(1)) for (const part of partsOf(more)) isPartOf(part, repoKey)
  }

  // ─── untraced ──────────────────────────────────────────────────────────────
  /** Every name written inside a stub of a live read, whatever the stub does with it. */
  const insideReads = new Map<string, string>()
  for (const [part, repoKeys] of repositoryOf) {
    for (const property of membersOf(part)) {
      const name = nameOf(property.name)
      const repoKey = name && [...repoKeys].find((one) => shape.isRead(one, name))
      if (!repoKey) continue
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && values.has(node.text)) insideReads.set(node.text, `${repoKey}.${name}`)
        ts.forEachChild(node, visit)
      }
      ts.forEachChild(property, visit)
    }
  }
  /** `findById`, `mockFindById`. One word, as `count` or `list`, says too little. */
  const looksLikeRead = (word: string): boolean =>
    [word, ...[...word.matchAll(/[A-Z]/g)].map(({ index }) => word[index].toLowerCase() + word.slice(index + 1))].some((name) => /[a-z][A-Z]/.test(name) && shape.someReads(name))
  /** `findById: jest.fn().mockRejectedValue(e)`, in an object that is no repository we know. */
  const propertyAround = (call: ts.Node): string => {
    let node = call.parent
    while (ts.isPropertyAccessExpression(node) || ts.isCallExpression(node) || ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isConditionalExpression(node)) node = node.parent
    return ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node) ? nameOf(node.name) ?? '' : ''
  }
  const checkTraced = (target: ts.Expression, traced: readonly string[], at: ts.Node): void => {
    if (traced.length > 0) return
    const root = chainRoot(bare(target))
    const around = propertyAround(target)
    // jest.spyOn(thing, method), and thing[method]
    const picked = ts.isCallExpression(root) && root.arguments.length === 2 ? root.arguments[1] : ts.isElementAccessExpression(root) ? root.argumentExpression : undefined
    const names = picked ? namesOf(picked) : []
    const words = [...(root.getText().match(/\w+/g) ?? []), ...names]
    const inside = words.map((word) => insideReads.get(word)).find((read) => read !== undefined)
    // for (const mock of all()) mock.mockRejectedValue(e), and a function that nobody here calls
    const declaration = ts.isIdentifier(root) ? declarationOf(root) : undefined
    const each = declaration !== undefined && (ts.isParameter(declaration) || ts.isForOfStatement(scopeOf(declaration))) && givenTo(declaration).length === 0
    if (inside === undefined && !each && !names.includes(ANY) && !isGetter(root) && !GETTER.test(around) && ![...words, around].some(looksLikeRead)) return
    hit('untraced', at, (around ? `${around}: ` : '') + root.getText().replace(/\s+/g, ' ') + (inside ? ` (in the stub of ${inside})` : ''))
  }

  for (const call of calls) {
    const member = memberOf(call.expression)
    const [given] = call.arguments
    // `jest.fn(async () => { throw e })` is the value of a method in a literal, or of a name that is one.
    const rejects = member && (REJECTS.test(member.name) ||
      (given !== undefined && (GIVES.test(member.name) ? isRejection(given) : TAKES_FUNCTION.test(call.expression.getText()) && alwaysFails(given))))
    if (!member || !rejects) continue
    const all = [...new Set([...methodsOf(member.on), ...methodAround(call)])]
    const reads = all.filter(isRead)
    if (reads.length > 0) hit('rejectedRead', memberNameNode(call), reads.join(', '))
    else checkTraced(member.on, all, memberNameNode(call))
  }
  // chats: { findById: async () => { throw e } }, with no jest.fn around it
  for (const [part, repoKeys] of repositoryOf) {
    for (const property of membersOf(part)) {
      const name = nameOf(property.name)
      if (name === undefined) continue
      const value = ts.isPropertyAssignment(property) || ts.isPropertyDeclaration(property) ? property.initializer : ts.isShorthandPropertyAssignment(property) ? property.name : undefined
      if (!(ts.isMethodDeclaration(property) ? failsAlways(property, new Set()) : value !== undefined && failsPlainly(value))) continue
      const reads = [...repoKeys].filter((repoKey) => shape.isRead(repoKey, name))
      if (reads.length > 0) hit('rejectedRead', property, reads.map((repoKey) => `${repoKey}.${name}`).join(', '))
    }
  }
  // The same in an object that nothing here calls a repository. It may be handed to one that
  // makes it a stub, `build({ find: async () => { throw e } })`, or to the subject itself.
  for (const part of [...literals, ...classes.values()]) {
    if (repositoryOf.has(part)) continue
    for (const member of membersOf(part)) {
      const name = nameOf(member.name)
      const reads = [...(methodNamed.get(member) ?? [])].filter(isRead)
      if (name === undefined || (reads.length === 0 && !looksLikeRead(name))) continue
      const value = ts.isPropertyDeclaration(member) ? member.initializer : valueOf(member as ts.ObjectLiteralElementLike)
      if (!(ts.isMethodDeclaration(member) ? failsAlways(member, new Set()) : value !== undefined && failsPlainly(value))) continue
      if (reads.length > 0) hit('rejectedRead', member, reads.join(', '))
      else hit('untraced', member, name)
    }
  }
  // repos.chats.findById = async () => { throw e }
  for (const { left, right } of assignments) {
    if (!failsPlainly(right)) continue
    const all = methodsOf(left)
    const reads = all.filter(isRead)
    if (reads.length > 0) hit('rejectedRead', left, [...new Set(reads)].join(', '))
    else checkTraced(left, all, left)
  }

  return hits.sort((a, b) => a.line - b.line)
}

/** The `.mockRejectedValue` of a call, so that two in one chain are two places. */
function memberNameNode(call: ts.CallExpression): ts.Node {
  return ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression
}
