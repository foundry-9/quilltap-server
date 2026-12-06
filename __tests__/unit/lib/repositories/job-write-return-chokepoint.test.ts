/**
 * @jest-environment node
 *
 * Code a job reaches must not branch on what a repository write returns.
 *
 * In the forked job child a write is buffered for the parent and hands back a
 * synthetic result (`syntheticWriteResult`): an id-bearing echo for `create*`
 * and `upsert*`, and `undefined` for everything else. A handler that asks
 * `if (!(await repos.x.deleteThing(...)))` therefore reports a failure for a
 * write the parent goes on to apply — `delete_annotation` said "No annotation
 * found" for an annotation it deleted (#416). Read first, and decide from the
 * read.
 *
 * This walks the tool handlers (which an autonomous room's turn runs in the
 * child) and the job handlers, and fails on a write whose return is tested in
 * an `if`, a `?:`, a `while`, or a `&&` / `||` / `??`, directly or through a
 * variable it was assigned to. Logging a returned count is fine.
 */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createRepositories } from '@/lib/database/repositories';
import { classifyRepositoryMethod } from '@/lib/repositories/method-classification';

const ROOTS = ['lib/tools/handlers', 'lib/background-jobs/handlers'];

const repoKeys = new Set(Object.keys(createRepositories() as unknown as Record<string, unknown>));

/** `repos.<repoKey>.<write>(…)` (through `await` and parentheses), named; else null. */
function writeCallName(node: ts.Node): string | null {
  let n: ts.Node = node;
  while (ts.isAwaitExpression(n) || ts.isParenthesizedExpression(n)) n = n.expression;
  if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return null;
  const method = n.expression.name.text;
  const holder = n.expression.expression;
  if (!ts.isPropertyAccessExpression(holder)) return null;
  const repoKey = holder.name.text;
  if (!repoKeys.has(repoKey)) return null;
  if (classifyRepositoryMethod(repoKey, method) !== 'write') return null;
  // These two hand back a shaped echo carrying the id the parent will use.
  if (/^(create|upsert)/.test(method)) return null;
  return `${repoKey}.${method}`;
}

const LOGICAL = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

/** Whether `node`'s value decides a branch: it is, or feeds, a condition. */
function decidesBranch(node: ts.Node): boolean {
  let child = node;
  let parent = node.parent;
  while (parent) {
    if (ts.isParenthesizedExpression(parent) || ts.isAwaitExpression(parent)) {
      // look through
    } else if (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) {
      // `!x` is still x deciding
    } else if (ts.isPropertyAccessExpression(parent) && parent.expression === child) {
      // `x.ok`, `x.length`
    } else if (ts.isBinaryExpression(parent)) {
      if (LOGICAL.has(parent.operatorToken.kind) && parent.left === child) return true;
      const op = parent.operatorToken.kind;
      const comparison = op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken
        || op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken
        || op === ts.SyntaxKind.GreaterThanToken || op === ts.SyntaxKind.LessThanToken
        || op === ts.SyntaxKind.GreaterThanEqualsToken || op === ts.SyntaxKind.LessThanEqualsToken;
      if (!comparison) return false;
    } else if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) {
      return parent.expression === child;
    } else if (ts.isConditionalExpression(parent)) {
      return parent.condition === child;
    } else {
      return false;
    }
    child = parent;
    parent = parent.parent;
  }
  return false;
}

interface Offence {
  file: string;
  line: number;
  call: string;
}

/** Every place in `source` that branches on a repository write's return. */
function findWriteReturnBranches(file: string, text: string): Offence[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const offences: Offence[] = [];
  const lineOf = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;

  const visit = (node: ts.Node): void => {
    const direct = writeCallName(node);
    if (direct && ts.isCallExpression(node) && decidesBranch(node)) {
      offences.push({ file, line: lineOf(node), call: direct });
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const call = writeCallName(node.initializer);
      if (call) {
        const name = node.name.text;
        // The block the variable lives in: every later mention of the name.
        let block: ts.Node = node;
        while (block.parent && !ts.isBlock(block) && !ts.isSourceFile(block)) block = block.parent;
        const scan = (n: ts.Node): void => {
          if (ts.isIdentifier(n) && n.text === name && n !== node.name && n.getStart(source) > node.getStart(source)
            && decidesBranch(n)) {
            offences.push({ file, line: lineOf(n), call });
          }
          ts.forEachChild(n, scan);
        };
        scan(block);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return offences;
}

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...listSources(full));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('the detector', () => {
  it('catches the shape #416 had, through a variable and directly', () => {
    const offences = findWriteReturnBranches('fixture.ts', `
      async function handler(repos) {
        const deleted = await repos.conversationAnnotations.deleteAnnotation(chatId, 1, 'Ada');
        if (!deleted) return { success: false };
        if (!(await repos.chatDocuments.closeDocumentById(chatId, id))) return null;
        return (await repos.chats.update(chatId, {})) ? 'ok' : 'missing';
      }
    `);
    expect(offences.map((o) => o.call)).toEqual([
      'conversationAnnotations.deleteAnnotation',
      'chatDocuments.closeDocumentById',
      'chats.update',
    ]);
  });

  it('lets a read decide, a create echo its id, and a count be logged', () => {
    const offences = findWriteReturnBranches('fixture.ts', `
      async function handler(repos) {
        const existing = await repos.conversationAnnotations.findByMessageIndex(chatId, 1, 'Ada');
        if (!existing) return null;
        const made = await repos.memories.create({ content: 'x' });
        if (made.id) log(made.id);
        const removed = await repos.backgroundJobs.deleteByTypesAndStatuses(['A'], ['PENDING']);
        logger.debug('removed', { removed });
        await repos.conversationAnnotations.deleteAnnotation(chatId, 1, 'Ada');
      }
    `);
    expect(offences).toEqual([]);
  });
});

describe('handlers a job reaches', () => {
  const files = ROOTS.flatMap((root) => listSources(path.join(process.cwd(), root)));

  it('finds the handlers', () => {
    expect(files.length).toBeGreaterThan(50);
    expect(repoKeys.has('conversationAnnotations')).toBe(true);
  });

  it('never branch on a repository write\'s return', () => {
    const offences = files.flatMap((file) =>
      findWriteReturnBranches(path.relative(process.cwd(), file), fs.readFileSync(file, 'utf8')),
    );
    // In the job child that return is the synthetic `undefined` (or an echo
    // for create*/upsert*). Read what you need first and decide from the read.
    expect(offences.map((o) => `${o.file}:${o.line} ${o.call}`)).toEqual([]);
  });
});
