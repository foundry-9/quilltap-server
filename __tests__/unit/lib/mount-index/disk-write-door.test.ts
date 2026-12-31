/**
 * A file of a folder-backed store is written over through one door,
 * `writeOverFile` (`lib/mount-index/disk-write.ts`; refactor 5.1, S8.P12, L162). A
 * bare `fs.writeFile` empties the file first, and a write that then fails loses the
 * person's text.
 *
 * Three rules, over the code that works on the stores' files. The file system goes by
 * one name there, `fs` (`import fs from 'fs/promises'` or `import { promises as fs }
 * from 'fs'`): any other way to hold it, or one of its functions, is a match, so
 * that the second rule can go by the name. The second: every use of a function that
 * can put bytes at a path, or another file in its place, is a match, called or not.
 * A copy that always refuses a held path (`COPYFILE_EXCL`) can lose nothing, and
 * passes. The third: the atomic writers go by their own names too, and every use of
 * one is a match, called or not.
 *
 * It does not see a write that a function of another folder makes, or a file that is
 * deleted and then made anew.
 */

import ts from 'typescript';

import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../../helpers/fence';

const FS_MODULE = /^(?:node:)?fs(?:\/promises)?$/;
const ATOMIC_MODULE = /(?:^|\/)atomic-write(?:-core)?$/;
const WRITERS = /^(?:WriteStream|FileWriteStream|(?:writeFile|appendFile|truncate|createWriteStream|copyFile|cp|rename|open|write|writev|ftruncate)(?:Sync)?)$/;
const ATOMIC = /^(?:writeFileAtomic(?:Sync)?(?:Core)?|writeFileInPlaceSync)$/;

const isFsModule = (node: ts.Node | undefined): boolean => !!node && ts.isStringLiteralLike(node) && FS_MODULE.test(node.text);

const isAtomicModule = (node: ts.Node | undefined): boolean => !!node && ts.isStringLiteralLike(node) && ATOMIC_MODULE.test(node.text);

/** The atomic writers that an import gives another name, one by one or as a whole. */
function renamedWriters(clause: ts.ImportClause | undefined): ts.Node[] {
  const named = clause?.isTypeOnly ? undefined : clause?.namedBindings;
  if (!named) return [];
  if (ts.isNamespaceImport(named)) return [named];
  return named.elements.filter((one) => one.propertyName && ATOMIC.test(one.propertyName.text));
}

/** Whether a copy's flags have `COPYFILE_EXCL` whatever happens: alone, or joined to others by `|`. */
function alwaysRefuses(flags: ts.Expression | undefined): boolean {
  if (!flags) return false;
  if (ts.isParenthesizedExpression(flags)) return alwaysRefuses(flags.expression);
  if (ts.isBinaryExpression(flags)) {
    return flags.operatorToken.kind === ts.SyntaxKind.BarToken && (alwaysRefuses(flags.left) || alwaysRefuses(flags.right));
  }
  return (ts.isPropertyAccessExpression(flags) ? flags.name : flags).getText() === 'COPYFILE_EXCL';
}

/** What an import takes from the module that it may not. `constants` writes nothing, and a type is no value. */
function otherNamesFor(clause: ts.ImportClause | undefined): ts.Node[] {
  if (!clause || clause.isTypeOnly) return [];
  const found: ts.Node[] = [];
  if (clause.name && clause.name.text !== 'fs') found.push(clause.name);
  const named = clause.namedBindings;
  if (named && ts.isNamespaceImport(named)) found.push(named);
  if (named && ts.isNamedImports(named)) {
    for (const one of named.elements) {
      const taken = (one.propertyName ?? one.name).text;
      if (one.isTypeOnly || taken === 'constants' || (taken === 'promises' && one.name.text === 'fs')) continue;
      // A type taken without the word: `BigIntStats`, `Dirent`.
      if (/^[A-Z]/.test(taken) && !WRITERS.test(taken)) continue;
      found.push(one);
    }
  }
  return found;
}

/** `open(path)` and `open(path, 'r')` only read; a flag that is no literal may write. */
const onlyReads = (call: ts.CallExpression): boolean => {
  const flag = call.arguments[1];
  return flag === undefined || (ts.isStringLiteralLike(flag) && flag.text === 'r');
};

/** Whether an expression is the file system itself: `fs`, `fs.promises`. */
const isFs = (node: ts.Expression): boolean =>
  (ts.isIdentifier(node) && node.text === 'fs') || (ts.isPropertyAccessExpression(node) && node.name.text === 'promises' && isFs(node.expression));

function writesOf(file: FenceFile): Hit[] {
  const hits: Hit[] = [];
  const add = (node: ts.Node): void => {
    hits.push({ ...hitAt(file, node.getStart(), node.getWidth()), within: enclosingFunction(file, node.getStart()) });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (isFsModule(node.moduleSpecifier)) otherNamesFor(node.importClause).forEach(add);
      if (isAtomicModule(node.moduleSpecifier)) renamedWriters(node.importClause).forEach(add);
      if (/\bcreateRequire\b/.test(node.importClause?.getText() ?? '')) add(node);
      return;
    }
    if (ts.isExportDeclaration(node) && (isFsModule(node.moduleSpecifier) || isAtomicModule(node.moduleSpecifier))) add(node);
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && isFsModule(node.moduleReference.expression)) add(node);
    if (ts.isCallExpression(node) && (isFsModule(node.arguments[0]) || isAtomicModule(node.arguments[0]))
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === 'require')) add(node);
    if (ts.isIdentifier(node) && ATOMIC.test(node.text)) add(ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : node);
    // Two more ways to a module that no import shows.
    if (ts.isIdentifier(node) && /^(?:getBuiltinModule|createRequire)$/.test(node.text)) add(node);
    if (ts.isExpression(node) && isFs(node)) {
      const user = node.parent;
      if (ts.isPropertyAccessExpression(user) && user.expression === node) {
        const call = ts.isCallExpression(user.parent) && user.parent.expression === user ? user.parent : null;
        const refusesHeldPath = call !== null && /^copyFile/.test(user.name.text) && alwaysRefuses(call.arguments[2]);
        const reads = call !== null && /^open/.test(user.name.text) && onlyReads(call);
        if (WRITERS.test(user.name.text) && !refusesHeldPath && !reads) add(call ?? user);
      } else if (!ts.isTypeQueryNode(user) && !ts.isQualifiedName(user) && !ts.isPropertyAccessExpression(user)) {
        // Given another name, taken apart, handed on, or asked by a computed name.
        add(user);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(file.ast(), visit);
  return hits;
}

defineFence({
  name: 'a write over a file of a folder-backed store',
  door: '`writeOverFile(path, bytes, { createOnly?, onEntry?, check?, expectSha256? })` (`lib/mount-index/disk-write.ts`), with the file system imported as `fs` and as nothing else',
  roots: ['lib/mount-index', 'lib/doc-edit', 'lib/documents', 'lib/tools/handlers/doc-edit'],
  sees: ['lib/mount-index/disk-write.ts', 'lib/mount-index/file-ops.ts', 'lib/doc-edit/path-resolver.ts', 'lib/documents/core/write.ts'],
  find: writesOf,
  allowed: {
    'lib/mount-index/disk-write.ts': { matches: 4, reason: 'the door: the atomic replacement, a new file, the safety copy, and the write in place behind it' },
    'lib/mount-index/conversion.ts': { matches: 2, reason: 'fills a folder that was checked to be empty, and reads every file back before the database lets go' },
    'lib/mount-index/sync/apply-disk.ts': { matches: 1, reason: 'the sync has its own atomic writer, which checks what the walk read before the rename' },
    'lib/mount-index/sync/manifest.ts': { matches: 1, reason: 'the manifest of a sync is a file of its own, and is replaced atomically' },
    'lib/mount-index/move-file-on-disk.ts': { matches: 4, reason: 'the door for a move: a rename only where nothing can be replaced, or of a link made to take the place of a link' },
  },
  catches: [
    "await fs.writeFile(absolutePath, content, { encoding: 'utf-8', flag: opts.createOnly ? 'wx' : 'w' })",
    'fs.promises.writeFile(abs, bytes)',
    "const file = await fs.open(abs, 'r+')",
    'const file = await fs.open(abs, flags)',
    'await fs.copyFile(from, to)',
    'await fs.truncate(abs, 0)',
    'await fs.rename(temp, abs)',
    'await writeFileAtomic(abs, bytes, { fsync: false })',
    'await writeFileAtomicCore(abs, bytes)',
    'const put = fs.writeFile',
    "await fs['writeFile'](abs, bytes)",
    'const disk = fs.promises; disk.writeFile(abs, bytes)',
    'const { writeFile } = fs.promises',
    'const { writeFile } = fs',
    "import { promises as disk } from 'fs'",
    "import nodeFs from 'node:fs'",
    "import * as fsSync from 'fs'",
    "import * as fs from 'fs'",
    "import { writeFile } from 'fs/promises'",
    "import { open } from 'fs/promises'",
    "const { writeFile } = await import('fs/promises')",
    "const disk = require('fs')",
    "export { writeFile } from 'node:fs/promises'",
    "import { writeFileAtomic as put } from '@/lib/files/atomic-write'",
    "import * as atomic from '@/lib/files/atomic-write'",
    "import * as atomic from '../files/atomic-write-core'",
    "const atomic = await import('@/lib/files/atomic-write')",
    "export { writeFileAtomic } from '@/lib/files/atomic-write'",
    'const put = writeFileAtomic',
    'await saveWith(writeFileAtomic, abs, bytes)',
    "import { WriteStream } from 'fs'",
    'const stream = new fs.WriteStream(abs)',
    "const disk = process.getBuiltinModule('fs')",
    "const { getBuiltinModule } = process",
    "import { createRequire } from 'module'",
    "const disk = createRequire(import.meta.url)('fs')",
    'await fs.copyFile(from, to, force ? 0 : fsConstants.COPYFILE_EXCL)',
    'await fs.copyFile(from, to, isNew && fsConstants.COPYFILE_EXCL)',
  ],
  passes: [
    'await writeOverFile(abs, bytes, { createOnly: true })',
    'await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL | fsConstants.COPYFILE_FICLONE)',
    "const file = await fs.open(abs, 'r')",
    'await writeFile({ mountPointId, relativePath, data })',
    "import fs from 'fs/promises'",
    "import { constants as fsConstants, promises as fs, type Stats } from 'fs'",
    "import type { BigIntStats } from 'fs'",
    "import { AtomicWriteChecksumError, writeFileAtomic } from '@/lib/files/atomic-write'",
    'await fs.copyFile(from, to, (constants.COPYFILE_EXCL))',
    "function born(stat: import('fs').Stats) { return stat.birthtime }",
    'const stat = await fs.stat(abs)',
  ],
});
