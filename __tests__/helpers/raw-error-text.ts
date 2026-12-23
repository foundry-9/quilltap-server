/**
 * Finds a caught error's own text on its way into an answer, by reading the
 * syntax tree (see `__tests__/unit/lib/api/raw-error-text.test.ts`).
 *
 * "Raw" is `getErrorMessage(…)`, a caught value's `.message`, `.stack` or
 * `.toString()`, `String(…)` of it, the value in a template string, and a
 * variable any of those was put in. A value narrowed to one of our own error
 * classes (`if (error instanceof StoreAdminError)`) is not raw: its sentence
 * was written for a reader. What goes through one of {@link CLEAN} is not
 * either.
 */

import ts from 'typescript'

/** The doors that make a caught error's text fit to tell. */
const CLEAN = new Set([
  'publicErrorMessage', 'withoutDiskPaths', 'withoutKnownPaths', 'toolFailureText', 'serverFailure',
  'startupFailureText', 'systemErrorCode', 'toldError', 'withPublicErrors', 'publicToolResult',
])

const RESPONDERS = new Set([
  'serverError', 'errorResponse', 'categoryErrorResponse', 'badRequest', 'conflict', 'forbidden', 'notFound',
  'unauthorized', 'successResponse', 'messageResponse', 'created', 'Response.json',
])

/** Calls that store a failure on a row a client is shown. */
const RECORDERS = new Set(['updateScanStatus', 'updateConversionStatus', 'setError'])
const RECORDED_FIELDS = new Set(['lastScanError', 'conversionError', 'extractionError'])

/** A report's list of what went wrong. */
const REPORT_LIST = /(?:warnings|errors|failures|failed|unread|skipped)$/i

/** What a tool's answer carries its words in. */
const TOLD_FIELDS = new Set(['error', 'message', 'reason', 'detail', 'formattedText', 'text'])

const LOGGER = /(?:^|\.)(?:\w*[lL]ogger_?|log|\w+Log|console)\??\.(?:debug|info|warn|error)$/

export interface RawErrorScan {
  /** Report lists and stored failures (`lib/**`). */
  reports?: boolean
  /** Every told field and every `getErrorMessage` outside a log line (tool handlers). */
  tool?: boolean
}

export function rawErrorText(rel: string, text: string, scan: RawErrorScan = {}): string[] {
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
  const found = new Map<number, string>()

  const nameOf = (call: ts.CallExpression): string => call.expression.getText(source).replace(/\s+/g, '')
  const lastName = (call: ts.CallExpression): string => nameOf(call).split('.').pop() ?? ''
  const inner = (node: ts.Expression): ts.Expression => {
    let at = node
    while (ts.isParenthesizedExpression(at) || ts.isAsExpression(at) || ts.isNonNullExpression(at)) at = at.expression
    return at
  }

  /** The declaration `id` refers to, by walking outwards: a catch variable, a `.catch` parameter, a variable. */
  const declarationOf = (id: ts.Identifier): ts.Node | null => {
    for (let at: ts.Node | undefined = id.parent; at; at = at.parent) {
      if (ts.isCatchClause(at) && at.variableDeclaration?.name.getText(source) === id.text) return at.variableDeclaration
      if (ts.isFunctionLike(at)) {
        const own = at.parameters.find((p) => p.name.getText(source) === id.text)
        if (own) return own
      }
      if (ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseClause(at) || ts.isDefaultClause(at)) {
        for (const statement of at.statements) {
          if (!ts.isVariableStatement(statement)) continue
          const own = statement.declarationList.declarations.find((d) => d.name.getText(source) === id.text)
          if (own) return own
        }
      }
    }
    return null
  }

  const isCaught = (id: ts.Identifier): boolean => {
    const own = declarationOf(id)
    if (!own) return false
    if (ts.isVariableDeclaration(own) && ts.isCatchClause(own.parent)) return true
    if (!ts.isParameter(own)) return false
    const call = own.parent.parent
    return ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
      && (call.expression.name.text === 'catch' || (call.expression.name.text === 'then' && call.arguments[1] === own.parent))
  }

  /** Whether `test` holds only when `name` is one of our own error classes. */
  const narrows = (test: ts.Expression, name: string): boolean => {
    const at = inner(test)
    if (ts.isBinaryExpression(at)) {
      const op = at.operatorToken.kind
      if (op === ts.SyntaxKind.InstanceOfKeyword) return at.left.getText(source) === name && !/^(?:\w*\.)?(?:Error|TypeError|SyntaxError)$/.test(at.right.getText(source))
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return narrows(at.left, name) || narrows(at.right, name)
      if (op === ts.SyntaxKind.BarBarToken) return narrows(at.left, name) && narrows(at.right, name)
    }
    return ts.isCallExpression(at) && /^is[A-Z]\w*Error$/.test(nameOf(at)) && at.arguments[0]?.getText(source) === name
  }

  const isNarrowed = (id: ts.Identifier): boolean => {
    for (let at: ts.Node = id; at.parent; at = at.parent) {
      const up = at.parent
      if (ts.isIfStatement(up) && up.thenStatement === at && narrows(up.expression, id.text)) return true
      if (ts.isConditionalExpression(up) && up.whenTrue === at && narrows(up.condition, id.text)) return true
      if (ts.isBlock(up)) {
        // `if (!(error instanceof Ours)) throw error` above it.
        for (const statement of up.statements) {
          if (statement === at) break
          if (!ts.isIfStatement(statement)) continue
          const test = inner(statement.expression)
          const leaves = ts.isBlock(statement.thenStatement) ? statement.thenStatement.statements.at(-1) : statement.thenStatement
          if (leaves && (ts.isThrowStatement(leaves) || ts.isReturnStatement(leaves))
            && ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken && narrows(test.operand, id.text)) return true
        }
      }
      if (ts.isFunctionLike(up) || ts.isCatchClause(up)) return false
    }
    return false
  }

  const caught = (node: ts.Expression): boolean => {
    const at = inner(node)
    return ts.isIdentifier(at) && isCaught(at) && !isNarrowed(at)
  }

  const following = new Set<ts.Node>()

  /** Whether what `node` comes to holds a caught error's own words. */
  const isRaw = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false
    if (ts.isCallExpression(node)) {
      const name = lastName(node)
      if (CLEAN.has(name) || LOGGER.test(nameOf(node))) return false
      if (name === 'getErrorMessage') {
        const of = node.arguments[0] && inner(node.arguments[0])
        return !(of && ts.isIdentifier(of) && isNarrowed(of))
      }
      if (name === 'String' && node.arguments[0] && caught(node.arguments[0])) return true
      if (name === 'toString' && ts.isPropertyAccessExpression(node.expression) && caught(node.expression.expression)) return true
      // `isTimeout(message)`, `message.includes('…')`: what it answers is not the text.
      if (/^(?:is|has|includes|startsWith|endsWith|test|match)/.test(name)) return false
    }
    if (ts.isPropertyAccessExpression(node) && (node.name.text === 'message' || node.name.text === 'stack')) return caught(node.expression)
    if (ts.isTemplateSpan(node) && caught(node.expression)) return true
    if (ts.isConditionalExpression(node)) return isRaw(node.whenTrue) || isRaw(node.whenFalse)
    if (ts.isPropertyAssignment(node)) return isRaw(node.initializer)
    if (ts.isShorthandPropertyAssignment(node)) return isRawVariable(node.name)
    if (ts.isIdentifier(node)) return !ts.isPropertyAccessExpression(node.parent) && isRawVariable(node)
    return ts.forEachChild(node, (child) => isRaw(child) || undefined) ?? false
  }

  function isRawVariable(id: ts.Identifier): boolean {
    const own = declarationOf(id)
    if (!own || !ts.isVariableDeclaration(own) || ts.isCatchClause(own.parent) || following.has(own)) return false
    following.add(own)
    try {
      if (own.initializer && isRaw(own.initializer)) return true
      if (!(own.parent.flags & ts.NodeFlags.Const)) {
        // Assigned later: `let failure; … failure = error.message`.
        const scope = own.parent.parent.parent
        let assigned = false
        const look = (node: ts.Node): void => {
          if (assigned) return
          if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
            && node.left.getText(source) === id.text && isRaw(node.right)) assigned = true
          else ts.forEachChild(node, look)
        }
        look(scope)
        return assigned
      }
      return false
    } finally {
      following.delete(own)
    }
  }

  const report = (node: ts.Node): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    if (!found.has(line)) found.set(line, `${rel}:${line}: ${node.getText(source).replace(/\s+/g, ' ').slice(0, 160)}`)
  }

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const full = nameOf(node)
      const name = lastName(node)
      if (LOGGER.test(full)) return
      if ((RESPONDERS.has(full) || RESPONDERS.has(name) && full === name) && node.arguments.some(isRaw)) report(node)
      if (scan.reports) {
        if (name === 'push' && ts.isPropertyAccessExpression(node.expression)
          && REPORT_LIST.test(node.expression.expression.getText(source)) && node.arguments.some(isRaw)) report(node)
        if (RECORDERS.has(name) && node.arguments.some(isRaw)) report(node)
      }
      if (scan.tool && name === 'getErrorMessage') report(node)
    }
    if (scan.reports && ts.isPropertyAssignment(node) && RECORDED_FIELDS.has(node.name.getText(source)) && isRaw(node.initializer)) report(node)
    if (scan.tool) {
      if (ts.isPropertyAssignment(node) && TOLD_FIELDS.has(node.name.getText(source)) && isRaw(node.initializer)) report(node)
      if (ts.isShorthandPropertyAssignment(node) && TOLD_FIELDS.has(node.name.text) && isRaw(node)) report(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...found.values()]
}
