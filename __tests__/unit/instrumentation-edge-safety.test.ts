/**
 * @jest-environment node
 *
 * `instrumentation.ts` is compiled twice by Next: once for Node.js and once
 * for the Edge runtime. The Edge build drops only code behind
 * `process.env.NEXT_RUNTIME === 'nodejs'`. Anything else it keeps, and a
 * Node-only module it keeps (better-sqlite3 above all) fails that build, which
 * turns every page into a 500 in development.
 *
 * That happened once: a start-up exit helper declared beside `register()`
 * dynamically imported the migration layer's database helpers outside the
 * guard. This test pins the rule: the file has no value imports, and every
 * dynamic `import()` sits inside an `if (process.env.NEXT_RUNTIME === 'nodejs')`
 * branch.
 */

import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const FILE = path.join(process.cwd(), 'instrumentation.ts');
const GUARD = "process.env.NEXT_RUNTIME === 'nodejs'";

function parse(): ts.SourceFile {
  return ts.createSourceFile(FILE, fs.readFileSync(FILE, 'utf8'), ts.ScriptTarget.Latest, true);
}

/** True when `node` sits in the then-branch of an `if` testing the Node runtime. */
function isUnderNodeGuard(node: ts.Node, source: ts.SourceFile): boolean {
  let child: ts.Node = node;
  let parent: ts.Node | undefined = node.parent;
  while (parent) {
    if (
      ts.isIfStatement(parent) &&
      parent.thenStatement === child &&
      parent.expression.getText(source).replace(/"/g, "'") === GUARD
    ) {
      return true;
    }
    child = parent;
    parent = parent.parent;
  }
  return false;
}

describe('instrumentation.ts stays buildable for the Edge runtime', () => {
  it('has no value imports at module level', () => {
    const source = parse();
    const valueImports = source.statements
      .filter(ts.isImportDeclaration)
      .filter(decl => !decl.importClause?.isTypeOnly)
      .map(decl => decl.moduleSpecifier.getText(source));
    expect(valueImports).toEqual([]);
  });

  it('makes every dynamic import behind the Node.js runtime guard', () => {
    const source = parse();
    const unguarded: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (!isUnderNodeGuard(node, source)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          unguarded.push(`line ${line + 1}: ${node.arguments[0]?.getText(source)}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(unguarded).toEqual([]);
  });
});
