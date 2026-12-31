/**
 * `deriveMountCapabilities` is the single server-side source of truth for which
 * verbs the file-manager UI may offer per mount. These tests pin the derivation
 * across the `enabled × conversionStatus × scanStatus` matrix so the heavy and
 * light costumes can't drift apart, and so a mount mid-conversion (or scanning,
 * for the convert action) correctly refuses the mutating verbs.
 *
 * Pure function — no DB, no logging. The route handler does the logging.
 */

import {
  assertStoreWritable,
  deriveMountCapabilities,
  storeWriteRefusal,
  type StoreWriteVerb,
} from '@/lib/mount-index/capabilities';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

function makeMount(overrides: Partial<DocMountPoint> = {}): DocMountPoint {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    name: 'Test mount',
    formerNames: [],
    basePath: '/tmp/mount',
    mountType: 'filesystem',
    storeType: 'documents',
    includePatterns: ['*.md'],
    excludePatterns: ['.git'],
    enabled: true,
    scanStatus: 'idle',
    conversionStatus: 'idle',
    fileCount: 0,
    chunkCount: 0,
    totalSizeBytes: 0,
    createdAt: '2026-06-10T00:00:00.000Z',
    updatedAt: '2026-06-10T00:00:00.000Z',
    ...overrides,
  };
}

describe('deriveMountCapabilities', () => {
  it('grants everything on an enabled, idle mount', () => {
    expect(deriveMountCapabilities(makeMount())).toEqual({
      canWrite: true,
      canDelete: true,
      canCreateFolder: true,
      canMoveIn: true,
      canMoveOut: true,
      canConvert: true,
    });
  });

  it('denies everything on a disabled mount', () => {
    expect(deriveMountCapabilities(makeMount({ enabled: false }))).toEqual({
      canWrite: false,
      canDelete: false,
      canCreateFolder: false,
      canMoveIn: false,
      canMoveOut: false,
      canConvert: false,
    });
  });

  it.each(['converting', 'deconverting'] as const)(
    'quiesces all verbs while %s',
    (conversionStatus) => {
      const caps = deriveMountCapabilities(makeMount({ conversionStatus }));
      expect(caps).toEqual({
        canWrite: false,
        canDelete: false,
        canCreateFolder: false,
        canMoveIn: false,
        canMoveOut: false,
        canConvert: false,
      });
    }
  );

  it('keeps mutating verbs but refuses convert while scanning', () => {
    const caps = deriveMountCapabilities(makeMount({ scanStatus: 'scanning' }));
    expect(caps.canWrite).toBe(true);
    expect(caps.canDelete).toBe(true);
    expect(caps.canCreateFolder).toBe(true);
    expect(caps.canMoveIn).toBe(true);
    expect(caps.canMoveOut).toBe(true);
    // The convert/deconvert action is the only verb gated on scan state.
    expect(caps.canConvert).toBe(false);
  });

  it('treats a scan-error mount as convertible (error ≠ in-progress)', () => {
    // scanStatus 'error' is a resting state, not an in-flight scan, so it does
    // not block conversion — only an active 'scanning' does.
    expect(deriveMountCapabilities(makeMount({ scanStatus: 'error' })).canConvert).toBe(true);
  });

  it('derives identically regardless of mountType (policy is timing, not backend)', () => {
    for (const mountType of ['filesystem', 'obsidian', 'database'] as const) {
      expect(deriveMountCapabilities(makeMount({ mountType })).canConvert).toBe(true);
    }
  });

  it('a conversion-error mount is idle again, so verbs return', () => {
    // conversionStatus 'error' is terminal/resting (not converting/deconverting),
    // so the mount is quiescent and accepts verbs (the user can retry).
    const caps = deriveMountCapabilities(makeMount({ conversionStatus: 'error' }));
    expect(caps.canWrite).toBe(true);
    expect(caps.canConvert).toBe(true);
  });
});

/**
 * `assertStoreWritable` is what the server's writers obey (#424): the same
 * flags the UI greys its controls by, turned into a refusal that names the
 * store and says why.
 */
describe('assertStoreWritable', () => {
  const VERBS: StoreWriteVerb[] = ['write', 'delete', 'createFolder', 'moveIn', 'moveOut', 'sync'];

  function refusalOf(mount: DocMountPoint, verb: StoreWriteVerb, opts?: { allowDisabled?: boolean }): FileOpError {
    try {
      assertStoreWritable(mount, verb, opts);
    } catch (err) {
      return err as FileOpError;
    }
    throw new Error(`expected ${verb} to be refused`);
  }

  it.each(VERBS)('lets %s through on an enabled, idle store', (verb) => {
    expect(() => assertStoreWritable(makeMount(), verb)).not.toThrow();
    expect(storeWriteRefusal(makeMount(), verb)).toBeNull();
  });

  it.each(VERBS)('refuses %s on a disabled store with CONFLICT, naming the store and the reason', (verb) => {
    const err = refusalOf(makeMount({ name: 'Lore', enabled: false }), verb);
    expect(err).toBeInstanceOf(FileOpError);
    expect(err.code).toBe('CONFLICT');
    expect(err.message).toContain('"Lore"');
    expect(err.message).toContain('the store is disabled');
  });

  it.each(VERBS)('refuses %s while the store is being converted to the database', (verb) => {
    const err = refusalOf(makeMount({ name: 'Lore', conversionStatus: 'converting' }), verb);
    expect(err.code).toBe('CONFLICT');
    expect(err.message).toContain('"Lore"');
    expect(err.message).toContain('being converted to a database-backed store');
  });

  it.each(VERBS)('refuses %s while the store is being written back to a folder', (verb) => {
    const err = refusalOf(makeMount({ name: 'Lore', mountType: 'database', conversionStatus: 'deconverting' }), verb);
    expect(err.code).toBe('CONFLICT');
    expect(err.message).toContain('"Lore"');
    expect(err.message).toContain('being written back to a folder');
  });

  it('says what was being attempted', () => {
    const mount = makeMount({ enabled: false });
    expect(refusalOf(mount, 'write').message).toMatch(/^Cannot write to /);
    expect(refusalOf(mount, 'delete').message).toMatch(/^Cannot delete from /);
    expect(refusalOf(mount, 'createFolder').message).toMatch(/^Cannot create a folder in /);
    expect(refusalOf(mount, 'moveIn').message).toMatch(/^Cannot move or copy a file into /);
    expect(refusalOf(mount, 'moveOut').message).toMatch(/^Cannot move a file out of /);
    expect(refusalOf(mount, 'sync').message).toMatch(/^Cannot sync the document store /);
  });

  it('names the conversion, not the switch, when a disabled store is also mid-conversion', () => {
    const err = refusalOf(makeMount({ enabled: false, conversionStatus: 'deconverting' }), 'write');
    expect(err.message).toContain('being written back to a folder');
  });

  it('does not refuse for a scan, or for a conversion that ended in an error', () => {
    expect(() => assertStoreWritable(makeMount({ scanStatus: 'scanning' }), 'write')).not.toThrow();
    expect(() => assertStoreWritable(makeMount({ conversionStatus: 'error' }), 'write')).not.toThrow();
  });

  it('never words a refusal as a stale-save conflict', () => {
    // The document core reads "mtime mismatch" / "modified by another process"
    // in a message as "reload and try again"; a refused store is not that.
    for (const mount of [makeMount({ enabled: false }), makeMount({ conversionStatus: 'converting' }), makeMount({ conversionStatus: 'deconverting' })]) {
      for (const verb of VERBS) {
        expect(refusalOf(mount, verb).message).not.toMatch(/mtime mismatch|modified by another process/);
      }
    }
  });

  describe('allowDisabled (Quilltap\'s own record-keeping)', () => {
    it.each(VERBS)('lets %s through on a disabled store', (verb) => {
      expect(() => assertStoreWritable(makeMount({ enabled: false }), verb, { allowDisabled: true })).not.toThrow();
    });

    it.each(['converting', 'deconverting'] as const)('still refuses while %s', (conversionStatus) => {
      for (const verb of VERBS) {
        const err = refusalOf(makeMount({ conversionStatus }), verb, { allowDisabled: true });
        expect(err.code).toBe('CONFLICT');
        expect(refusalOf(makeMount({ conversionStatus, enabled: false }), verb, { allowDisabled: true }).code).toBe('CONFLICT');
      }
    });
  });
});
