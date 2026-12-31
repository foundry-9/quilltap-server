/**
 * A write refused because something else has its path is told as that refusal
 * (refactor 5.1, S8.P7): never "it failed", and never "it is saved already".
 *
 * The route middleware says so for an error that reaches it. The danger is a
 * handler that catches for itself and answers its own 500. The fence finds each
 * one: it reads every function of `lib/` and `server/`, follows the calls back
 * from the room check (`lib/mount-index/folder-paths.ts`) for as long as nothing
 * swallows the error, and wants the question asked in every catch they reach
 * that answers for itself. So a new store write is covered without a list of
 * store writes to keep.
 */

import ts from 'typescript';
import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence';
import { listSourceFiles, REPO_ROOT } from '../../../helpers/source-tree';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Where every refusal over a path begins. */
const REFUSERS = ['guardStoreWrite', 'characters.update', 'projects.update', 'groups.update', 'assertRoomInStore', 'assertRoomToSave', 'lib/mount-index/folder-paths.ts#assertRoomForFolder'];

/** Asks for the refusal, hands the error to one of the doors that ask, or lets every refusal through to the middleware (S5.P8). */
const ASKS = /\bisDomainError\(\w+\)[^;{}]*\) throw \w+;?|\b(?:storeWriteErrorResponse|storeRefusalResponse|fileOpFailure|scenarioErrorResponse|saveImageErrorResponse)\s*\(|'PATH_TAKEN'|\bPATH_REFUSAL_CODES\b/;
/** Answers that the server failed. */
const ANSWERS_FAILURE = /\b(?:serverError|serverFailure)\s*\(|\berrorResponse\([^;]*\b500\b/;

/** Not followed: what they write is not in a database store, or their failure is not the answer. */
const NOT_FOLLOWED: Record<string, string> = {
  changeFolderStoreIndex: 'the index of a folder-backed store, where the disk keeps the rule',
  resolveProjectStore: 'finds the store and makes no folder in it',
  getCharacterVaultStore: 'finds the vault and makes no folder in it',
  'lib/inventory/location.ts#resolve': 'a folder that cannot be made is logged, and the store answered (onFolderFailure)',
  resolveDisguiseLocation: 'a folder that cannot be made is logged, and the store answered (onFolderFailure)',
};

interface Call { callee: string; caller: string | null; catches: ts.CatchClause[]; swallowed: boolean }

const parse = (rel: string, text: string) => ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const isMethodOf = (node: ts.Node): node is ts.MethodDeclaration => ts.isMethodDeclaration(node) && ts.isClassLike(node.parent);
/** `CharactersRepository` is reached as `repos.characters`. */
const nameOfClass = (node: ts.ClassLikeDeclaration): string => {
  const name = (node.name?.text ?? '').replace(/Repository$/, '');
  return name.charAt(0).toLowerCase() + name.slice(1);
};

/**
 * What a bare call in the file can mean, by the name it is called under: what the
 * file imports, statically or not, and its own functions. A function that the
 * file does not export is its own, whatever another file calls by that name.
 */
function namesInReach(tree: ts.SourceFile): Map<string, string> {
  const names = new Map<string, string>();
  const exported = new Set<string>();
  for (const statement of tree.statements) {
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const { name, propertyName } of statement.exportClause.elements) exported.add((propertyName ?? name).text);
    }
  }
  const own = (name: string, holder: ts.Node): void => {
    const shared = holder.parent === tree && (exported.has(name)
      || (ts.canHaveModifiers(holder) && !!ts.getModifiers(holder)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)));
    names.set(name, shared ? name : `${tree.fileName}#${name}`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportSpecifier(node)) names.set(node.name.text, (node.propertyName ?? node.name).text);
    else if (ts.isFunctionDeclaration(node) && node.name) own(node.name.text, node);
    else if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isObjectBindingPattern(node.name) && ts.isAwaitExpression(node.initializer)) {
        for (const { name, propertyName } of node.name.elements) {
          if (ts.isIdentifier(name)) names.set(name.text, propertyName && ts.isIdentifier(propertyName) ? propertyName.text : name.text);
        }
      } else if (ts.isIdentifier(node.name) && (ts.isFunctionLike(node.initializer) || node.parent.parent.parent === tree)) {
        own(node.name.text, node.parent.parent);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return names;
}

function calleeOf(call: ts.CallExpression, inReach: ReadonlyMap<string, string>): string | null {
  const { expression } = call;
  if (ts.isIdentifier(expression)) return inReach.get(expression.text) ?? null;
  if (!ts.isPropertyAccessExpression(expression)) return null;
  const on = expression.expression;
  if (on.kind === ts.SyntaxKind.ThisKeyword) {
    let holder: ts.Node | undefined = call;
    while (holder && !ts.isClassLike(holder)) holder = holder.parent;
    return holder ? `${nameOfClass(holder)}.${expression.name.text}` : null;
  }
  const last = ts.isIdentifier(on) ? on.text : ts.isPropertyAccessExpression(on) ? on.name.text : null;
  return last && `${last}.${expression.name.text}`;
}

/** Whether a catch lets some errors through, so that the caller hears of them. */
const rethrows = (clause: ts.CatchClause): boolean => /\bthrow\b/.test(clause.getText());

function callsOf(tree: ts.SourceFile): Call[] {
  const inReach = namesInReach(tree);
  const calls: Call[] = [];
  const visit = (node: ts.Node): void => {
    const callee = ts.isCallExpression(node) ? calleeOf(node, inReach) : null;
    if (callee) {
      const call: Call = { callee, caller: null, catches: [], swallowed: false };
      let inObject = false;
      for (let at: ts.Node = node; at.parent; at = at.parent) {
        const up = at.parent;
        if (ts.isVoidExpression(up)) call.swallowed = true;
        if (ts.isPropertyAccessExpression(up) && up.expression === at && up.name.text === 'catch' && ts.isCallExpression(up.parent)
          && !/\bthrow\b/.test(up.parent.arguments[0]?.getText() ?? '')) call.swallowed = true;
        if (ts.isTryStatement(up) && up.tryBlock === at && up.catchClause && !call.swallowed) {
          call.catches.push(up.catchClause);
          if (!rethrows(up.catchClause)) call.swallowed = true;
        }
        if (call.caller !== null || inObject) continue;
        if (isMethodOf(up)) call.caller = `${nameOfClass(up.parent as ts.ClassLikeDeclaration)}.${up.name.getText()}`;
        // A method of an object that a function answers runs when somebody calls it.
        else if (ts.isFunctionLike(up) && (ts.isPropertyAssignment(up.parent) || ts.isObjectLiteralExpression(up.parent))) inObject = true;
        else if (ts.isFunctionDeclaration(up) && up.name) call.caller = inReach.get(up.name.text) ?? up.name.text;
        else if (ts.isVariableDeclaration(up) && ts.isIdentifier(up.name)
          && (up.parent.parent.parent === tree || (up.initializer && ts.isFunctionLike(up.initializer)))) call.caller = inReach.get(up.name.text) ?? up.name.text;
      }
      calls.push(call);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return calls;
}

/** What a call can throw the refusal out of. The jobs are left out: a job's failure answers no request. */
function findThrowers(): Map<string, string> {
  notNeeded = new Set(Object.keys(NOT_FOLLOWED));
  const callers = new Map<string, Set<string>>();
  for (const rel of listSourceFiles({ roots: ['lib', 'server'], extensions: ['.ts'], exclude: ['lib/background-jobs/', 'lib/startup/'] })) {
    for (const { callee, caller, swallowed } of callsOf(parse(rel, readFileSync(path.join(REPO_ROOT, rel), 'utf8')))) {
      if (!caller || swallowed || /^(?:GET|POST|PUT|PATCH|DELETE)$/.test(caller)) continue;
      callers.set(callee, (callers.get(callee) ?? new Set()).add(caller));
    }
  }
  const throwers = new Map(REFUSERS.map((name) => [name, name]));
  for (const [name, by] of throwers) {
    for (const caller of callers.get(name) ?? []) {
      if (caller in NOT_FOLLOWED) notNeeded.delete(caller);
      else if (!throwers.has(caller)) throwers.set(caller, `${caller} < ${by}`);
    }
  }
  return throwers;
}

let throwers: Map<string, string> | undefined;
/** The entries of {@link NOT_FOLLOWED} that no refusal comes to any more. */
let notNeeded = new Set<string>();

/** The catch, and the functions of its own file that it calls: what it answers may be written there. */
function answerOf(clause: ts.CatchClause, tree: ts.SourceFile): string {
  let text = clause.getText();
  for (const statement of tree.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && new RegExp(`\\b${statement.name.text}\\(`).test(text)) text += statement.getText();
  }
  return text;
}

function catchesThatDoNotAsk(file: FenceFile): Hit[] {
  throwers ??= findThrowers();
  const tree = file.ast();
  const found = new Map<ts.CatchClause, string>();
  for (const { callee, catches } of callsOf(tree)) {
    const how = throwers.get(callee);
    if (how) for (const clause of catches) if (!found.has(clause)) found.set(clause, how);
  }
  return [...found].flatMap(([clause, how]) => {
    const answer = answerOf(clause, tree);
    if (!ANSWERS_FAILURE.test(answer) || ASKS.test(answer)) return [];
    return [{ ...hitAt(file, clause.getStart(), 0), text: how }];
  });
}

defineFence({
  name: 'catches that answer a refused path as a failure',
  door: 'storeWriteErrorResponse (lib/api/responses.ts) before the 500, or let the error go on to the route middleware',
  roots: ['server', 'lib'],
  extensions: ['.ts'],
  sees: ['server/routes/v1/characters/[id]/photos/route.ts', 'lib/mount-index/item-images-route.ts', 'lib/wardrobe/routes/transfer.ts'],
  find: catchesThatDoNotAsk,
  allowed: {},
  catches: [
    "import { saveToUserGallery } from 'x';\nasync function save() { try { await saveToUserGallery({}); } catch (error) { if (isDomainError(error)) logger.warn('Refused'); return serverError('Failed'); } }",
    "import { saveToUserGallery } from 'x';\nasync function save() { try { await saveToUserGallery({}); } catch (error) { return serverError('Failed'); } }",
    "const save = async () => { const { storeMountFile } = await import('x'); try { return await storeMountFile({}); } catch (error) { return told(error); } };\nfunction told(error: unknown) { return serverError(publicErrorMessage(error)); }",
    "async function rename() { try { await repos.characters.addSystemPrompt(id, {}); } catch (error) { if (error instanceof Known) throw error; return errorResponse('Failed', 500); } }",
  ],
  passes: [
    "import { saveToUserGallery } from 'x';\nasync function save() { try { await saveToUserGallery({}); } catch (error) { const noRoom = storeWriteErrorResponse(error); if (noRoom) return noRoom; return serverError('Failed'); } }",
    "import { saveToUserGallery } from 'x';\nasync function save() { try { await saveToUserGallery({}); } catch (error) { throw error; } }",
    "import { saveToUserGallery } from 'x';\nasync function save() { try { await saveToUserGallery({}); } catch (error) { if (isDomainError(error) || isUnreadableError(error)) throw error; return serverError('Failed'); } }",
    "import { saveToUserGallery } from 'x';\nasync function save() { try { await saveToUserGallery({}).catch(() => null); } catch (error) { return serverError('Failed'); } }",
    "async function read() { try { await repos.characters.findById(id); } catch (error) { return serverError('Failed'); } }",
  ],
});

it('every function that is not followed would still be reached', () => {
  throwers ??= findThrowers();
  expect([...notNeeded]).toEqual([]);
});
