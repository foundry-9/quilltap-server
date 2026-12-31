/**
 * Held mail is released once (#451). A release asked for in the forked job
 * child goes to the parent by host-RPC, where every release for a disguise is
 * serialised and strikes what it delivered before the next one reads the
 * queue. A parent release and a child release racing on the same held letters
 * therefore leave one copy of each in the wearer's postbox.
 */

jest.mock('@/lib/mount-index/store-write-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn());
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({
  callHost: jest.fn(),
}));
jest.mock('@/lib/mount-index/character-vault', () => ({
  ensureCharacterVault: jest.fn(async () => ({ mountPointId: 'vault-1', created: false })),
}));
jest.mock('@/lib/mount-index/item-folder-ops', () => {
  const { createKeyedLock } = jest.requireActual('@/lib/utils/keyed-lock');
  return { runSerialized: createKeyedLock('held-mail-release-test') };
});
jest.mock('../mailbox', () => ({
  deliverLetter: jest.fn(),
}));

import { releaseHeldMail, releaseHeldMailOnHost } from '../held-mail';
import { deliverLetter } from '../mailbox';
import { callHost } from '@/lib/background-jobs/child/host-rpc-client';
import { getRepositories } from '@/lib/repositories/factory';
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher';
import type { HeldMailRow } from '@/lib/schemas/held-mail.types';

const DISGUISE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const wearer = { id: 'char-w', name: 'Wendell', characterDocumentMountPointId: 'vault-1' };

const tick = () => new Promise((resolve) => setImmediate(resolve));

function letter(n: number): HeldMailRow {
  return {
    id: `held-${n}`,
    createdAt: `2026-12-02T10:0${n}:00.000Z`,
    disguiseId: DISGUISE,
    disguiseName: 'The Grey Envoy',
    fromName: 'Odile',
    fromPostalId: 'char-o',
    sentAt: `2026-12-02T10:0${n}:00.000Z`,
    body: `Letter ${n}`,
    inReplyTo: null,
  } as HeldMailRow;
}

/** An in-memory held queue and postbox; every step yields so callers interleave. */
function wire(initial: HeldMailRow[]) {
  let held = [...initial];
  const postbox: { sentAt: string; body: string; forDisguiseId: string }[] = [];
  jest.mocked(getRepositories).mockReturnValue({
    heldMail: {
      findByDisguise: jest.fn(async (id: string) => {
        await tick();
        return held.filter((h) => h.disguiseId === id);
      }),
      deleteByIds: jest.fn(async (ids: string[]) => {
        await tick();
        held = held.filter((h) => !ids.includes(h.id));
      }),
    },
  } as never);
  jest.mocked(deliverLetter).mockImplementation(async (p) => {
    await tick();
    postbox.push({ sentAt: p.sentAt, body: p.body, forDisguiseId: p.forDisguise!.disguiseId });
    return { path: `Mail/${postbox.length}.md` } as never;
  });
  return { postbox, held: () => held };
}

const ORIGINAL_ENV = process.env.QUILLTAP_JOB_CHILD;

afterEach(() => {
  if (ORIGINAL_ENV === undefined) delete process.env.QUILLTAP_JOB_CHILD;
  else process.env.QUILLTAP_JOB_CHILD = ORIGINAL_ENV;
  jest.clearAllMocks();
});

describe('releaseHeldMail — one copy per letter', () => {
  it('a child release goes to the parent by host-RPC, never touching the queue itself', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1';
    jest.mocked(callHost).mockResolvedValueOnce(2);
    const count = await releaseHeldMail(DISGUISE, { ...wearer, description: 'a long row' } as never);
    expect(count).toBe(2);
    expect(callHost).toHaveBeenCalledWith('releaseHeldMail', { disguiseId: DISGUISE, wearer });
    expect(getRepositories).not.toHaveBeenCalled();
    expect(deliverLetter).not.toHaveBeenCalled();
  });

  it('a parent and a child releasing the same held letters together leave one copy of each', async () => {
    const box = wire([letter(1), letter(2)]);
    // The parent's dispatcher answers the child's host-RPC, as processor-host does.
    jest.mocked(callHost).mockImplementation(async (method, ...args) => {
      const response = await dispatchHostRpcUnsafe({ type: 'host-rpc', requestId: 'r1', method, args });
      if (!response.ok) throw new Error(response.error?.message);
      return response.result as never;
    });

    process.env.QUILLTAP_JOB_CHILD = '1';
    const fromChild = releaseHeldMail(DISGUISE, wearer);
    delete process.env.QUILLTAP_JOB_CHILD;
    const fromParent = releaseHeldMail(DISGUISE, wearer);
    const counts = await Promise.all([fromChild, fromParent]);

    expect(box.postbox.map((l) => l.body).sort()).toEqual(['Letter 1', 'Letter 2']);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(2);
    expect(box.held()).toHaveLength(0);
  });

  it('two releases in the parent at once deliver each letter once', async () => {
    const box = wire([letter(1), letter(2), letter(3)]);
    await Promise.all([
      releaseHeldMailOnHost({ disguiseId: DISGUISE, wearer }),
      releaseHeldMailOnHost({ disguiseId: DISGUISE, wearer }),
      releaseHeldMail(DISGUISE, wearer),
    ]);
    expect(box.postbox).toHaveLength(3);
    expect(new Set(box.postbox.map((l) => l.sentAt)).size).toBe(3);
  });

  it('a failed host-RPC leaves the letters held and returns 0', async () => {
    process.env.QUILLTAP_JOB_CHILD = '1';
    jest.mocked(callHost).mockRejectedValueOnce(new Error('ipc closed'));
    await expect(releaseHeldMail(DISGUISE, wearer)).resolves.toBe(0);
  });
});
