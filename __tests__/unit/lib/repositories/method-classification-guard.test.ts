/**
 * Every public repository method must be one the job child can classify.
 *
 * Job handlers and autonomous-room turns run in a forked child whose
 * repositories are a proxy: reads pass through, writes are buffered and applied
 * by the parent. `lib/repositories/method-classification.ts` tells the two
 * apart by name. A method it cannot place THROWS in the child ("is not
 * classified for child execution") and is silently discarded in a dry scope,
 * so a new method with an unusual verb (`can…`, `open…`, `close…`, `rename…`,
 * `record…`) works everywhere except inside a job. That is how
 * `projects.canCharacterParticipate` broke doc tools in a project's
 * autonomous room, and `chatDocuments.openDocument` broke `doc_open_document`
 * in every one.
 *
 * This suite walks every repository the container hands out, own and
 * inherited methods alike, and fails on any public method that classifies as
 * unknown and is not on the parent-only list below. It also holds the shape
 * `syntheticWriteResult` assumes of a buffered `create*`.
 */

import path from 'node:path';
import ts from 'typescript';
import { readSourceFiles } from '../../../helpers/source-tree';
import { createRepositories, getRepositories } from '@/lib/database/repositories';
import {
  METHOD_OVERRIDES,
  classifyRepositoryMethod,
  syntheticWriteResult,
} from '@/lib/repositories/method-classification';
import {
  __resetProxyCacheForTesting,
  flushPendingWrites,
  getChildRepositoriesProxy,
  runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';

const REPOSITORY_DIR = path.join(process.cwd(), 'lib/database/repositories');

/**
 * Methods that stay unclassified on purpose: each runs only in the parent, so
 * the child's loud throw is the right answer if one is ever called from a job.
 * Give a new entry one line saying where the method runs. A method a job can
 * reach belongs in `METHOD_OVERRIDES` instead.
 */
const PARENT_ONLY_METHODS: Record<string, string> = {
  'backgroundJobs.claimNextJob': "the parent's claim loop; the child proxy forbids it by name",
  'backgroundJobs.makeDueNow': 'enqueueWholeChatCatchups only (the SillyTavern import and queue-memories routes); returns whether the row changed',
  'backgroundJobs.pause': 'the jobs route only; returns the row it changed',
  'backgroundJobs.resume': 'the jobs route only; returns the row it changed',
  'backgroundJobs.returnToQueue': "the parent's processor, for a development restart of the job child; the child proxy forbids it by name",
  'characters.patchMetadata': 'the character PUT route only; returns the patched character',
  'characters.provisionOfficialStore': "restore and the repository's own create, both in the parent",
  'projects.provisionOfficialStore': "restore and the repository's own create, both in the parent",
  'groups.provisionOfficialStore': "restore and the repository's own create, both in the parent",
  'chats.replaceInMessages': 'the search-and-replace services only (through replaceInChatMessages); returns the counts they report',
  // The one door for a kind's default (refactor 4.17 profile kernel, §5.2): the
  // profile routes only, writing through the raw main connection, which is
  // read-only in the child.
  'connections.makeDefault': 'the connection-profile routes only; one raw statement on the main connection',
  'imageProfiles.makeDefault': 'the image-profile routes only; one raw statement on the main connection',
  'embeddingProfiles.makeDefault': 'the embedding-profile routes only; one raw statement on the main connection',
  'promptTemplates.seedSamplePrompts': 'start-up seeding',
  'roleplayTemplates.seedBuiltInTemplates': 'start-up seeding',
  'users.migrateUserId': 'the start-up move of a legacy user id to the single user',
  'docMountPoints.beginConversion': 'store administration (the convert and deconvert routes); reports whether the claim took',
  'docMountPoints.beginScan': 'store administration (the scan route); reports whether the claim took',
  'docMountFileLinks.bindLinkGroup': 'the hard-link route and import only; reads and writes in one raw transaction',
  'docMountFileLinks.linkFilesystemFile': 'refused in the child by name: its callers consume the ids it mints',
  'docMountFileLinks.keepMovedByConversion': 'conversions, scans and start-up, in the parent',
  'docMountFileLinks.moveFolderTree': 'moveDatabaseFolder, in the parent; in the child it buffers the single moves, which jobMoves counts',
  'docMountFileLinks.returnToDisk': 'conversions, scans and start-up, in the parent',
  'docMountFileLinks.sweepOrphanedFiles': 'scheduled maintenance, in the parent',
  'docMountFileLinks.sweepOrphanedStoreChildren': 'scheduled maintenance, in the parent',
  'projectDocMountLinks.link': 'the mount-points routes, import and the owner-store ensure; returns the link row',
  'projectDocMountLinks.unlink': 'the mount-points routes only; returns whether a row went',
  'groupDocMountLinks.link': 'the mount-points routes, import and the owner-store ensure; returns the link row',
  'groupDocMountLinks.unlink': 'the mount-points routes only; returns whether a row went',
  'terminalSessions.sweepOrphanedTranscripts': 'scheduled maintenance, in the parent; takes a live-PTY callback',
};

/** Parent-only on whichever repository carries it. */
const PARENT_ONLY_ON_EVERY_REPOSITORY: Record<string, string> = {
  verifyStructure: 'the boot-time table check (lib/startup/verify-structural-tables.ts)',
};

/**
 * `create*` methods whose second argument is not an options object the
 * buffering proxy can fill. `syntheticWriteResult` writes `{ id }` into an
 * absent or object `args[1]` of a buffered `create*` (bar `createBatch*`) so
 * the parent's insert uses the id the caller was handed. A second argument of
 * another kind is left alone (#416), but then no id the caller is handed can
 * reach the insert; an object one the method ignores, or overrides, gets the
 * same result. A new entry says why the method is safe as it stands, or where
 * it runs.
 */
const CREATE_SECOND_ARGUMENT_EXCEPTIONS: Record<string, string> = {
  'characters.createBoundToStore': 'second argument is the mount point id, left alone in the child, where no id can reach the insert; restore only, in the parent',
  'projects.createBoundToStore': 'second argument is the mount point id, left alone in the child, where no id can reach the insert; restore only, in the parent',
  'groups.createBoundToStore': 'second argument is the mount point id, left alone in the child, where no id can reach the insert; restore only, in the parent',
  'connections.createApiKey': 'takes the row alone and mints its own id; API-key routes only, in the parent',
  'docMountBlobs.create': 'takes one input object and ignores a second argument; linkBlobContent mints the ids',
  'memoryExtractionCursors.create': 'derives its id from (chat, pass), and a filled-in id would replace it; jobs move cursors with setCursor',
};

// ---------------------------------------------------------------------------
// Source facts: which members are private or protected, and each method's
// parameters. A syntactic parse — runtime prototypes cannot tell a private
// helper from a public method.
// ---------------------------------------------------------------------------

interface ParameterFact {
  name: string;
  type: string;
}

interface ClassFacts {
  file: string;
  nonPublic: Set<string>;
  parameters: Map<string, ParameterFact[]>;
}

function readClassFacts(): Map<string, ClassFacts> {
  const classes = new Map<string, ClassFacts>();
  // The repositories sit directly in the directory; its subfolders are not scanned.
  const repositoryFiles = readSourceFiles({
    roots: ['lib/database/repositories'],
    extensions: ['.ts'],
    exclude: [/^lib\/database\/repositories\/[^/]+\//],
  });
  for (const { rel, abs, text } of repositoryFiles) {
    const file = path.basename(rel);
    const source = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node) && node.name) {
        const className = node.name.text;
        const earlier = classes.get(className);
        if (earlier) {
          throw new Error(`Class ${className} is declared in both ${earlier.file} and ${file}`);
        }
        const facts: ClassFacts = { file, nonPublic: new Set(), parameters: new Map() };
        for (const member of node.members) {
          if (!ts.isMethodDeclaration(member) && !ts.isPropertyDeclaration(member) && !ts.isAccessor(member)) continue;
          if (!member.name || !ts.isIdentifier(member.name)) continue;
          const memberName = member.name.text;
          const flags = ts.getCombinedModifierFlags(member);
          if (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) {
            facts.nonPublic.add(memberName);
          }
          if (ts.isMethodDeclaration(member) && member.body) {
            facts.parameters.set(
              memberName,
              member.parameters.map((p) => ({
                name: p.name.getText(source),
                type: p.type ? p.type.getText(source) : '',
              })),
            );
          }
        }
        classes.set(className, facts);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return classes;
}

interface PublicMethod {
  repoKey: string;
  name: string;
  fqn: string;
  declaredIn: string;
  parameters: ParameterFact[] | undefined;
}

/** Every public method reachable on every repository in the container. */
function listPublicMethods(): PublicMethod[] {
  const classes = readClassFacts();
  const repos = createRepositories() as unknown as Record<string, object>;
  const methods: PublicMethod[] = [];
  for (const [repoKey, repo] of Object.entries(repos)) {
    const seen = new Set<string>();
    for (
      let proto = Object.getPrototypeOf(repo);
      proto && proto !== Object.prototype;
      proto = Object.getPrototypeOf(proto)
    ) {
      const className = proto.constructor.name as string;
      const facts = classes.get(className);
      if (!facts) {
        throw new Error(
          `Repository "${repoKey}" inherits from ${className}, which is not declared in lib/database/repositories. ` +
          'Teach this test where it lives.',
        );
      }
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor' || seen.has(name)) continue;
        const descriptor = Object.getOwnPropertyDescriptor(proto, name);
        if (!descriptor || typeof descriptor.value !== 'function') continue;
        // The most-derived declaration decides both visibility and shape.
        seen.add(name);
        if (facts.nonPublic.has(name)) continue;
        methods.push({
          repoKey,
          name,
          fqn: `${repoKey}.${name}`,
          declaredIn: className,
          parameters: facts.parameters.get(name),
        });
      }
    }
  }
  return methods;
}

const publicMethods = listPublicMethods();
const byFqn = new Map(publicMethods.map((m) => [m.fqn, m]));

function isParentOnly(method: PublicMethod): boolean {
  return method.fqn in PARENT_ONLY_METHODS || method.name in PARENT_ONLY_ON_EVERY_REPOSITORY;
}

describe('repository method classification guard', () => {
  it('finds the repositories and their inherited methods', () => {
    // A walk that silently found nothing would pass every check below.
    expect(publicMethods.length).toBeGreaterThan(400);
    expect(byFqn.has('chats.findById')).toBe(true);
    expect(byFqn.get('chats.findByIds')?.declaredIn).toBe('TaggableBaseRepository');
    expect(byFqn.has('chats.safeQuery')).toBe(false);
  });

  it('classifies every public method as a read or a write, or names it parent-only', () => {
    const unclassified = publicMethods
      .filter((m) => classifyRepositoryMethod(m.repoKey, m.name) === 'unknown' && !isParentOnly(m))
      .map((m) => `${m.fqn} (${m.declaredIn})`);
    // Each of these throws in the job child. Give it an entry in
    // METHOD_OVERRIDES (lib/repositories/method-classification.ts), or, if it
    // can only ever run in the parent, in PARENT_ONLY_METHODS above.
    expect(unclassified).toEqual([]);
  });

  it('keeps the parent-only list to methods that exist and are still unclassified', () => {
    const stale = Object.keys(PARENT_ONLY_METHODS).filter((fqn) => {
      const method = byFqn.get(fqn);
      return !method || classifyRepositoryMethod(method.repoKey, method.name) !== 'unknown';
    });
    expect(stale).toEqual([]);
    for (const name of Object.keys(PARENT_ONLY_ON_EVERY_REPOSITORY)) {
      const carriers = publicMethods.filter((m) => m.name === name);
      expect(carriers.length).toBeGreaterThan(0);
      for (const m of carriers) expect(classifyRepositoryMethod(m.repoKey, m.name)).toBe('unknown');
    }
    for (const reason of [...Object.values(PARENT_ONLY_METHODS), ...Object.values(PARENT_ONLY_ON_EVERY_REPOSITORY)]) {
      expect(reason.trim().length).toBeGreaterThan(0);
    }
  });

  it('walks the link meta repository (refactor 4.17 Phase 7), whose writes a job reaches', () => {
    const own = publicMethods.filter((m) => m.repoKey === 'docMountLinkMeta').map((m) => m.name).sort();
    expect(own).toEqual(expect.arrayContaining([
      'addLinkMeta', 'addRows', 'addSubject', 'addSubjects', 'addTag',
      'findByGenerationKey', 'findByLinkIds', 'findLinksBySubject', 'findLinksBySubjects',
      'removeTag', 'upsertLinkMeta', 'verifyStructure',
    ]));
    // The finalizer, tool execution and the Lantern writer add subjects and
    // tags from the job child: buffered writes there, never reads.
    for (const name of ['addSubject', 'addSubjects', 'addTag', 'removeTag', 'addLinkMeta', 'addRows', 'upsertLinkMeta']) {
      expect(classifyRepositoryMethod('docMountLinkMeta', name)).toBe('write');
    }
    for (const name of ['findByLinkIds', 'findByGenerationKey', 'findLinksBySubject', 'findLinksBySubjects']) {
      expect(classifyRepositoryMethod('docMountLinkMeta', name)).toBe('read');
    }
  });

  it('keeps METHOD_OVERRIDES to methods that exist', () => {
    const missing = Object.keys(METHOD_OVERRIDES).filter((fqn) => !byFqn.has(fqn));
    expect(missing).toEqual([]);
  });

  it('keeps METHOD_OVERRIDES to names the prefix rule would not classify the same way', () => {
    // A repo key no override names: what the prefix rule alone answers.
    const redundant = Object.entries(METHOD_OVERRIDES)
      .filter(([fqn, kind]) => classifyRepositoryMethod('__prefix-rule-only__', fqn.split('.')[1]) === kind)
      .map(([fqn]) => fqn);
    expect(redundant).toEqual([]);
  });
});

describe('the methods a job reaches through an unusual verb', () => {
  it.each([
    ['projects', 'canCharacterParticipate', 'read'],
    ['docMountFileLinks', 'scanForResearch', 'read'],
    ['chatDocuments', 'openDocument', 'write'],
    ['chatDocuments', 'closeDocumentById', 'write'],
    ['chatDocuments', 'closeDocument', 'write'],
    ['chatDocuments', 'renameFilePath', 'write'],
    ['docMountFileLinks', 'moveLink', 'write'],
    ['storytellerRounds', 'recordBid', 'write'],
    ['connections', 'recordApiKeyUsage', 'write'],
  ])('%s.%s is a %s', (repoKey, method, kind) => {
    expect(classifyRepositoryMethod(repoKey, method)).toBe(kind);
  });

  describe('in the job child', () => {
    beforeEach(() => {
      __resetProxyCacheForTesting();
    });

    afterEach(() => {
      jest.restoreAllMocks();
      __resetProxyCacheForTesting();
    });

    it('answers the roster gate from the real repository instead of throwing', async () => {
      const real = getRepositories();
      const gate = jest.spyOn(real.projects, 'canCharacterParticipate').mockResolvedValue(true);

      const allowed = await runWithJobScope('job-roster', async () =>
        getChildRepositoriesProxy().projects.canCharacterParticipate('project-1', 'character-1'),
      );

      expect(allowed).toBe(true);
      expect(gate).toHaveBeenCalledWith('project-1', 'character-1');
    });

    it('buffers a document open and close for the parent, running neither on the read-only connection', async () => {
      const real = getRepositories();
      const open = jest.spyOn(real.chatDocuments, 'openDocument');
      const close = jest.spyOn(real.chatDocuments, 'closeDocumentById');

      const writes = await runWithJobScope('job-documents', async () => {
        const proxied = getChildRepositoriesProxy();
        await proxied.chatDocuments.openDocument('chat-1', { filePath: 'notes.md', scope: 'general' });
        await proxied.chatDocuments.closeDocumentById('chat-1', 'doc-1');
        return flushPendingWrites();
      });

      expect(writes).toEqual([
        { method: 'chatDocuments.openDocument', args: ['chat-1', { filePath: 'notes.md', scope: 'general' }] },
        { method: 'chatDocuments.closeDocumentById', args: ['chat-1', 'doc-1'] },
      ]);
      expect(open).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    });
  });
});

describe('buffered create shape', () => {
  // Mirrors the test in syntheticWriteResult.
  const creates = publicMethods.filter((m) => m.name.startsWith('create') && !m.name.startsWith('createBatch'));

  it('finds the create methods', () => {
    expect(creates.length).toBeGreaterThan(40);
  });

  it('takes an options object second, where the buffering proxy writes the id', () => {
    const offenders = creates
      .filter((m) => !(m.fqn in CREATE_SECOND_ARGUMENT_EXCEPTIONS))
      .filter((m) => {
        const second = m.parameters?.[1];
        return !second || !/CreateOptions$/.test(second.type);
      })
      .map((m) => `${m.fqn}(${(m.parameters ?? []).map((p) => `${p.name}: ${p.type}`).join(', ')})`);
    // A buffered create has `{ id }` written into its second argument. Take
    // `options?: CreateOptions` there, or list the method above with the
    // reason it can never be buffered.
    expect(offenders).toEqual([]);
  });

  it('keeps the exception list to methods that exist', () => {
    const missing = Object.keys(CREATE_SECOND_ARGUMENT_EXCEPTIONS).filter((fqn) => !byFqn.has(fqn));
    expect(missing).toEqual([]);
  });

  describe('syntheticWriteResult', () => {
    it('writes the id it hands back into an options object, or supplies one', () => {
      const withOptions: unknown[] = [{ name: 'Lore' }, { skipValidation: true }];
      const made = syntheticWriteResult('create', withOptions) as { id: string };
      expect(withOptions[1]).toEqual({ skipValidation: true, id: made.id });

      const without: unknown[] = [{ name: 'Lore' }];
      const minted = syntheticWriteResult('create', without) as { id: string };
      expect(without[1]).toEqual({ id: minted.id });
    });

    it('leaves a second argument that is not an options object exactly as given (#416)', () => {
      // createBoundToStore(data, mountPointId, options): overwriting the mount
      // point id with `{ id }` would have buffered a different call.
      const args: unknown[] = [{ name: 'Ada' }, 'mount-1', { id: 'char-1' }];
      const result = syntheticWriteResult('createBoundToStore', args) as Record<string, unknown>;
      expect(args).toEqual([{ name: 'Ada' }, 'mount-1', { id: 'char-1' }]);
      // No id is minted: none the caller saw could reach the parent's insert.
      expect(result.id).toBeUndefined();
      expect(result.name).toBe('Ada');
    });

    it('returns nothing for a write that is neither a create nor an upsert', () => {
      expect(syntheticWriteResult('deleteAnnotation', ['chat-1', 3, 'Ada'])).toBeUndefined();
      expect(syntheticWriteResult('openDocument', ['chat-1', { filePath: 'a.md', scope: 'general' }])).toBeUndefined();
    });
  });
});
