/**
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
 * The scan is every module the child can load (`childModules`), whatever folder
 * it is in. It fails on a write whose return is tested in an `if`, a `?:`, a
 * loop's condition, or a `&&` / `||` / `??`, directly or through a variable it
 * was assigned to. A write that is the value of a callback counts as the call
 * the callback is given to, so a write inside a lock is seen: as the callback's
 * expression, in its `return`, or in a variable of the callback that it
 * returns. So is one with a `.then`, `.catch` or `.finally` behind it. Logging a
 * returned count is fine. What is not followed is listed under "What a buffered
 * write returns" in docs/developer/BACKGROUND_JOBS_CHILD.md: a named function
 * that returns a write, above all, whose caller is not seen.
 *
 * Much of what the child can load runs only in the server, where a write
 * answers for real. Such a branch is allowed by function, and the reason says
 * what keeps it out of the child.
 */

import ts from 'typescript';
import { childModules } from '../../../helpers/child-modules';
import { defineFence, enclosingFunction, type FenceFile, type Hit } from '../../../helpers/fence';
import { createRepositories } from '@/lib/database/repositories';
import { classifyRepositoryMethod } from '@/lib/repositories/method-classification';

const repoKeys = new Set(Object.keys(createRepositories() as unknown as Record<string, unknown>));

/** What stands around a value and leaves it the same value. */
function isTransparent(node: ts.Node): node is ts.AwaitExpression | ts.ParenthesizedExpression | ts.AsExpression | ts.NonNullExpression | ts.SatisfiesExpression {
  return ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node)
    || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node);
}

/** The write whose return is the value of `node`, as `<repoKey>.<write>`; else null. */
function writeCallName(node: ts.Node): string | null {
  let n: ts.Node = node;
  while (isTransparent(n)) n = n.expression;
  if (!ts.isCallExpression(n)) return null;
  return repositoryWrite(n) ?? writeInCallback(n) ?? writeHandedOn(n);
}

/** The write that `node` answers with, when a function answers with `node`: the call, or a variable that holds it. */
function answeredWrite(node: ts.Node): string | null {
  let n: ts.Node = node;
  while (isTransparent(n)) n = n.expression;
  return ts.isIdentifier(n) ? writeHeldBy(n) : writeCallName(n);
}

/** The write held by the variable that `use` names, declared in the same function, or by the parameter of a `then`. */
function writeHeldBy(use: ts.Identifier): string | null {
  for (let scope: ts.Node = use.parent; scope; scope = scope.parent) {
    if (ts.isBlock(scope) || ts.isCaseClause(scope) || ts.isDefaultClause(scope)) {
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        const held = statement.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === use.text);
        if (held) return held.initializer ? writeCallName(held.initializer) : null;
      }
    }
    if (ts.isFunctionLike(scope)) return settledParameter(scope)?.text === use.text ? writeBefore(scope.parent) : null;
  }
  return null;
}

/** The method of a promise that `call` calls, and the promise; else null. */
function promiseCall(call: ts.Node): { method: string; promise: ts.Expression } | null {
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return null;
  const method = call.expression.name.text;
  return ['then', 'catch', 'finally'].includes(method) ? { method, promise: call.expression.expression } : null;
}

/** The write that `call`, a method of a promise, follows. */
function writeBefore(call: ts.Node): string | null {
  const settled = promiseCall(call);
  return settled && writeCallName(settled.promise);
}

/** The parameter in which the first callback of a `then` gets what the promise answered. */
function settledParameter(callback: ts.Node): ts.Identifier | null {
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return null;
  const call = callback.parent;
  if (promiseCall(call)?.method !== 'then' || (call as ts.CallExpression).arguments[0] !== callback) return null;
  const name = callback.parameters[0]?.name;
  return name && ts.isIdentifier(name) ? name : null;
}

/**
 * The write whose answer `call`, a method of a promise, hands on. `catch` and
 * `finally` do. A `then` does through a function it only names (`Boolean`); one
 * written there answers for itself (`writeInCallback`).
 */
function writeHandedOn(call: ts.CallExpression): string | null {
  const callback = call.arguments[0];
  if (promiseCall(call)?.method === 'then' && callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return null;
  return writeBefore(call);
}

/** `repos.<repoKey>.<write>(…)`, named. */
function repositoryWrite(call: ts.CallExpression): string | null {
  if (!ts.isPropertyAccessExpression(call.expression)) return null;
  const method = call.expression.name.text;
  const holder = call.expression.expression;
  if (!ts.isPropertyAccessExpression(holder)) return null;
  const repoKey = holder.name.text;
  if (!repoKeys.has(repoKey)) return null;
  if (classifyRepositoryMethod(repoKey, method) !== 'write') return null;
  // These two hand back a shaped echo carrying the id the parent will use.
  if (/^(create|upsert)/.test(method)) return null;
  return `${repoKey}.${method}`;
}

/** The write a callback given to `call` answers with: `withLock(id, () => repos.x.update(…))`. */
function writeInCallback(call: ts.CallExpression): string | null {
  for (const argument of call.arguments) {
    if (!ts.isArrowFunction(argument) && !ts.isFunctionExpression(argument)) continue;
    const write = ts.isBlock(argument.body) ? returnedWrite(argument.body) : answeredWrite(argument.body);
    if (write) return write;
  }
  return null;
}

/** The first write a function's own `return` statements answer with. */
function returnedWrite(body: ts.Node): string | null {
  return ts.forEachChild(body, (node): string | undefined => {
    if (ts.isFunctionLike(node)) return undefined;
    if (ts.isReturnStatement(node)) return (node.expression && answeredWrite(node.expression)) || undefined;
    return returnedWrite(node) ?? undefined;
  }) ?? null;
}

const LOGICAL = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

const COMPARISON = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.LessThanEqualsToken,
]);

/** Whether `node`'s value decides a branch: it is, or feeds, a condition. */
function decidesBranch(node: ts.Node): boolean {
  let child = node;
  let parent = node.parent;
  while (parent) {
    if (isTransparent(parent)) {
      // look through
    } else if (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) {
      // `!x` is still x deciding
    } else if (ts.isPropertyAccessExpression(parent) && parent.expression === child) {
      // `x.ok`, `x.length`
    } else if (ts.isBinaryExpression(parent)) {
      if (LOGICAL.has(parent.operatorToken.kind) && parent.left === child) return true;
      if (!COMPARISON.has(parent.operatorToken.kind)) return false;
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

/** Every place in `file` that branches on a repository write's return. */
function findWriteReturnBranches(file: FenceFile): Hit[] {
  const source = file.ast();
  const hits: Hit[] = [];
  const hit = (node: ts.Node, write: string) => {
    const start = node.getStart(source);
    hits.push({
      line: source.getLineAndCharacterOfPosition(start).line + 1,
      text: write,
      within: enclosingFunction(file, start),
    });
  };

  /** Every later mention of `name` within `scope` that decides a branch. */
  const hitUses = (scope: ts.Node, name: ts.Identifier, write: string): void => {
    const scan = (n: ts.Node): void => {
      if (ts.isIdentifier(n) && n.text === name.text && n.getStart(source) > name.getStart(source) && decidesBranch(n)) hit(n, write);
      ts.forEachChild(n, scan);
    };
    scan(scope);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const write = writeCallName(node);
      if (write && decidesBranch(node)) hit(node, write);
    }
    const settled = settledParameter(node);
    if (settled) {
      const write = writeBefore(node.parent);
      if (write) hitUses(node, settled, write);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const write = writeCallName(node.initializer);
      if (write) {
        // The block the variable lives in: every later mention of the name.
        let block: ts.Node = node;
        while (block.parent && !ts.isBlock(block) && !ts.isSourceFile(block)) block = block.parent;
        hitUses(block, node.name, write);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** What keeps each branch right: it never runs in the job child, it takes `undefined` for done, or it only reports the answer. */
const ALLOWED: Readonly<Record<string, string>> = {
  // ── Only the server runs it ────────────────────────────────────────────────
  'lib/background-jobs/embedding-key-hold.ts#releaseEmbeddingJobsAwaitingKey':
    'server only: called by the API-key routes and the profile routes (lib/profiles/routes/), which the child does not load',
  'lib/background-jobs/handlers/autonomous-run-start.ts#beginAutonomousRun':
    'server only: the scheduled start asks for it over host-RPC (startScheduledAutonomousRun)',
  'lib/background-jobs/host/job-dispatcher.ts#resetOrphanedJobs':
    'server only: the dispatcher starts after processor-host.ts has returned for the child, whose proxy also refuses resetAllProcessingJobs',
  'lib/background-jobs/host/job-dispatcher.ts#resetStuckJobs':
    "server only: the dispatcher's own timer, and the child's proxy refuses backgroundJobs.resetStuckJobs",
  'lib/background-jobs/queue-service.ts#cancelJob':
    'server only: its one caller is convertAutonomousRoomForOperator, which only the participants route calls',
  'lib/chat/context-summary.ts#storeFoldedSummaryOnHost':
    'server only: the child asks for it over host-RPC (storeFoldedSummary)',
  'lib/chat/opening/run.ts#reconcileStaleOpeningsAtStartup':
    'server only: a start-up phase (lib/startup/phases/server.ts), which the child does not load',
  'lib/database/repositories/wardrobe-wear.repository.ts#commitEquippedOutfit':
    'server only: the child buffers commitEquippedOutfit whole, so its body runs when the parent applies it',
  'lib/disguises/arrival.ts#applyDisguiseSelections':
    'server only: reached by casting, by a merge and by the participants route; an opening passes chat-start, which skips it, and a scheduled start opens the room in the parent (startScheduledAutonomousRun)',
  'lib/file-storage/wardrobe-image-bridge.ts#deleteWardrobeItemImageLink':
    'server only: it throws in the child (refuseInJobChild) before it reads or writes',
  'lib/files/dissociate-stored-file.ts#clear':
    'server only: every caller of the stored-file delete is a route, a cascade or a folder delete with `recursive`, which no tool or job asks for',
  'lib/files/dissociate-stored-file.ts#dissociateStoredFile':
    'server only: every caller of the stored-file delete is a route, a cascade or a folder delete with `recursive`, which no tool or job asks for',
  'lib/history/standing.ts#acceptStandingProposal':
    'server only: called by lib/history/routes/owner-history-actions.ts, which the child does not load',
  'lib/memory/admission/admit.ts#applyAction':
    'server only: admitPrepared throws in the child, which admits over host-RPC (admitMemory)',
  'lib/memory/admission/apply.ts#applyFold': 'server only: it throws on isJobChild() before it writes',
  'lib/memory/admission/apply.ts#raiseImportance':
    'server only: its one caller is applyAction, under admitPrepared, which throws in the child',
  'lib/memory/extraction/cursors.ts#advanceUnderLock':
    'server only: the child asks for it over host-RPC (advanceFoldCursor)',
  'lib/mount-index/database-store.ts#copyDatabaseFile':
    "server only: called by copyFile and linkFile of file-ops.ts, which only the mount-point routes reach; doc_copy_file writes the bytes",
  'lib/mount-index/link-groups.ts#unlinkFileFromGroup': 'server only: called by the mount-point route alone',
  'lib/photos/avatar-rolls-service.ts#setAvatarRollAsPortrait':
    'server only: called by the avatar-rolls route alone',
  'lib/services/chat-message/autonomous-room.service.ts#pauseAutonomousRoom':
    'server only: called by the autonomous-room route alone',
  'lib/services/chat-message/autonomous-room.service.ts#resumeAutonomousRoom':
    'server only: called by the autonomous-room route alone',
  'lib/services/chat-message/autonomous-room.service.ts#stopAutonomousRoom':
    'server only: called by the autonomous-room route and by the conversion that the participants route asks for',
  'lib/services/chat-message/autonomous-room.service.ts#updateAutonomousRoomSettings':
    'server only: called by the autonomous-room route alone',
  'lib/services/chat-message/stop-pause.ts#pauseForStop':
    'server only: called by the Stop route, and by the lock for an open turn stream',
  'lib/services/chat-message/autonomous-room.service.ts#convertAutonomousRoomForOperator':
    'server only: called by the participants route alone',
  'lib/services/dangerous-content/manual-flip.ts#applyConciergeFlip':
    "server only: the Concierge's own flip is refused on isJobChild(), and the operator's comes from a route",
  'lib/storyteller/round.service.ts#recordCard':
    "server only: a round opens on the operator's post, and an autonomous turn is sent with continueMode, which opens none",
  'lib/storyteller/round.service.ts#runStorytellerRound':
    'server only: called by handleStorytellerRun, which the storyteller route alone calls',
  'lib/themes/drafts/service.ts#deleteDraftConversations':
    'server only: called by deleteDraft, which the theme-drafts route alone calls',
  'lib/mount-index/svg-blob-conversion.ts#restoreLastModified':
    'server only: beside a stored blob, which the child asks for over host-RPC, and in the Console, a restore, an import and a migration',

  // ── The child runs it, and `undefined` is done, or only reported ──────────────
  'lib/background-jobs/queue-service.ts#replaceWaitingPayload':
    'runs in the child: only an explicit `false` queues a new job, so a buffered replace counts as done, and one that misses at commit is lost (L074, which S4.P13 closes)',
  'lib/background-jobs/queue-service.ts#raiseWaitingLane':
    'runs in the child: only an explicit `false` is reported as kept, and nothing else depends on it',
  'lib/chat/auto-title.ts#save':
    'runs in the child: only an explicit `null`, a chat that has gone, is a failure',
  'lib/chat/context-summary.ts#rewriteUnderLock':
    'only an explicit `null`, a chat that has gone, is a failure',
  'lib/photos/avatar-rolls-service.ts#scrubChatAvatars':
    'only an explicit `null`, a chat that has gone, is left out of the count',
  'lib/memory/retire.ts#retireMemories':
    'runs in the child: the counts are for the report and its debug line (the neighbours read 0 there); the parent logs the real one, and warns of a large scrub, when it applies the write',
  'lib/mount-index/database-store.ts#writeDatabaseDocument':
    'runs in the child: only an answer that names a conflict throws, and the parent checks again when it applies the write (#869, #1007)',
  'lib/mount-index/database-store.ts#deleteDatabaseDocument':
    'runs in the child: only an answer that says nothing was deleted counts, and the parent asks `onlyIf` when it applies the delete',
  'lib/tools/handlers/doc-edit/document-ui-handlers.ts#handleOpenDocument':
    'runs in the child: only an explicit `null`, a chat that has gone, is a failure',
  'lib/tools/handlers/request-full-context-handler.ts#executeRequestFullContextTool':
    'runs in the child: only an explicit `null`, a chat that has gone, is a failure',
  'lib/tools/handlers/upsert-annotation-handler.ts#executeUpsertAnnotationTool':
    'runs in the child: only an explicit `null`, a note that has gone, is a failure',
};

defineFence({
  name: 'what a buffered write returns',
  door: 'a read before the write, and decide from the read: in the job child the return is `undefined`',
  roots: [...childModules()].filter((rel) => /\.tsx?$/.test(rel)).sort(),
  sees: [
    'lib/background-jobs/child/child-entry.ts',
    'lib/background-jobs/handlers/child-handlers.ts',
    'lib/tools/handlers/inventory-archive-handler.ts',
    'lib/inventory/equip.ts',
  ],
  find: findWriteReturnBranches,
  allowed: ALLOWED,
  catches: [
    // The shape #416 had, through a variable and directly.
    `async function handler(repos) {
       const deleted = await repos.conversationAnnotations.deleteAnnotation(chatId, 1, 'Ada')
       if (!deleted) return { success: false }
     }`,
    `async function handler(repos) {
       if (!(await repos.chatDocuments.closeDocumentById(chatId, id))) return null
     }`,
    `async function handler(repos) {
       return (await repos.chats.update(chatId, {})) ? 'ok' : 'missing'
     }`,
    // A write inside a lock (L303): the callback's value, its \`return\`, a function, one more wrapper.
    `async function drop(repos) {
       const wrote = await withChatInventoryLock(chatId, () => repos.chats.removeEquippedInventoryId(chatId, ada, ring))
       if (wrote) changed++
     }`,
    `async function drop(repos) {
       if (await withLock(chatId, async () => { log('dropping'); return await repos.chats.removeEquippedInventoryId(chatId, ada, ring) })) changed++
     }`,
    `async function drop(repos) {
       const wrote = await withLock(chatId, async function () { if (chatId) { return repos.chats.update(chatId, {}) } })
       if (wrote) changed++
     }`,
    `async function drop(repos) {
       const wrote = await outer(() => withLock(chatId, async () => { return repos.chats.removeEquippedInventoryId(chatId, ada, ring) }))
       if (wrote) changed++
     }`,
    // The callback answers with a variable that holds the write, one of an outer block of it too.
    `async function drop(repos) {
       const done = await withLock(chatId, async () => { const wrote = await repos.chats.update(chatId, {}); return wrote })
       if (done) changed++
     }`,
    `async function drop(repos) {
       if (await withLock(chatId, async () => {
         const wrote = repos.chats.update(chatId, {})
         try { return (await wrote) } finally { log('done') }
       })) changed++
     }`,
    // A promise's own methods hand the answer on.
    `async function drop(repos) {
       const wrote = await repos.chats.update(chatId, {}).catch(() => null)
       if (wrote) changed++
     }`,
    `async function drop(repos) {
       if (!(await repos.chats.update(chatId, {}).finally(() => log('done')))) return
     }`,
    `async function drop(repos) {
       if (await repos.chats.update(chatId, {}).then(Boolean)) changed++
     }`,
    `async function drop(repos) {
       const done = await repos.chats.update(chatId, {}).then((wrote) => wrote)
       if (done) changed++
     }`,
    `async function drop(repos) {
       await repos.chats.update(chatId, {}).then((wrote) => { if (wrote) changed++ })
     }`,
    // A type said over the value changes nothing.
    `async function drop(repos) {
       const count = (await repos.backgroundJobs.deleteByTypesAndStatuses(['A'], ['PENDING'])) as number
       if (count! > 0) announce()
     }`,
  ],
  passes: [
    // A read decides.
    `async function handler(repos) {
       const existing = await repos.conversationAnnotations.findByMessageIndex(chatId, 1, 'Ada')
       if (!existing) return null
       await repos.conversationAnnotations.deleteAnnotation(chatId, 1, 'Ada')
     }`,
    // A create echoes its id.
    `async function handler(repos) {
       const made = await repos.memories.create({ content: 'x' })
       if (made.id) log(made.id)
     }`,
    // A count is logged.
    `async function handler(repos) {
       const removed = await repos.backgroundJobs.deleteByTypesAndStatuses(['A'], ['PENDING'])
       logger.debug('removed', { removed })
     }`,
    // A lock around a write whose answer is something read.
    `async function drop(repos) {
       const had = await withLock(chatId, async () => {
         const chat = await repos.chats.findById(chatId)
         await repos.chats.update(chatId, {})
         return !!chat
       })
       if (had) changed++
     }`,
    // The \`return\` of a function inside the callback is not the callback's.
    `async function drop(repos) {
       const done = await withLock(chatId, async () => {
         const save = async () => { return repos.chats.update(chatId, {}) }
         await save()
         return true
       })
       if (done) changed++
     }`,
    // A name that an inner block, or a function inside the callback, gives to something else.
    `async function drop(repos) {
       const done = await withLock(chatId, async () => {
         const wrote = await repos.chats.update(chatId, {})
         log(wrote)
         { const wrote = await repos.chats.findById(chatId); return wrote }
       })
       if (done) changed++
     }`,
    `async function drop(repos) {
       const done = await withLock(chatId, async () => {
         const save = async () => { const wrote = await repos.chats.update(chatId, {}); return wrote }
         const wrote = await repos.chats.findById(chatId)
         await save()
         return wrote
       })
       if (done) changed++
     }`,
    // What follows a write in its \`then\` answers for itself.
    `async function drop(repos) {
       const done = await repos.chats.update(chatId, {}).then(() => true)
       if (done) changed++
     }`,
  ],
});
