/**
 * @jest-environment node
 *
 * The terminal stream's WebSocket upgrade authenticates before it looks at
 * the session: an upgrade that does not pass gets the same policy close
 * whether or not the session exists, and nothing else.
 */

import { handleTerminalUpgrade } from '../ws';
import { authenticateUpgrade } from '@/lib/realtime/upgrade-auth';
import { ptyManager } from '../pty-manager';

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});
jest.mock('@/lib/realtime/upgrade-auth', () => ({
  authenticateUpgrade: jest.fn(),
  WS_CLOSE_POLICY_VIOLATION: 1008,
}));
jest.mock('../pty-manager', () => ({
  ptyManager: { get: jest.fn(), subscribe: jest.fn(), unsubscribe: jest.fn(), write: jest.fn(), resize: jest.fn() },
}));

const mockAuth = authenticateUpgrade as jest.MockedFunction<typeof authenticateUpgrade>;
const mockGet = ptyManager.get as jest.Mock;
const mockSubscribe = ptyManager.subscribe as jest.Mock;

function fakeSocket() {
  return {
    sent: [] as string[],
    closed: [] as Array<[number, string]>,
    on: jest.fn(),
    send(data: string) {
      this.sent.push(data);
    },
    close(code: number, reason: string) {
      this.closed.push([code, reason]);
    },
  };
}

const req = (id: string) => ({ url: `/api/v1/terminals/${id}/stream`, headers: {} }) as never;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('handleTerminalUpgrade', () => {
  it.each([
    ['an existing session', true],
    ['a missing session', false],
  ])('refuses an unauthenticated upgrade for %s the same way, without looking it up', async (_label, exists) => {
    mockAuth.mockResolvedValue({ ok: false, reason: 'cross-origin' } as never);
    mockGet.mockReturnValue(exists ? { meta: { id: 's1' } } : undefined);
    const ws = fakeSocket();

    await handleTerminalUpgrade(ws as never, req('s1'));

    expect(ws.closed).toEqual([[1008, 'Unauthorized']]);
    expect(ws.sent).toEqual([]);
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockSubscribe).not.toHaveBeenCalled();
  });

  it('reports a missing session only after the upgrade is authenticated', async () => {
    mockAuth.mockResolvedValue({ ok: true } as never);
    mockGet.mockReturnValue(undefined);
    const ws = fakeSocket();

    await handleTerminalUpgrade(ws as never, req('gone'));

    expect(mockAuth).toHaveBeenCalledTimes(1);
    expect(ws.closed).toEqual([[1000, 'Session not found']]);
  });

  it('subscribes an authenticated upgrade to a live session', async () => {
    mockAuth.mockResolvedValue({ ok: true } as never);
    mockGet.mockReturnValue({ meta: { id: 's1' } });
    mockSubscribe.mockReturnValue(true);
    const ws = fakeSocket();

    await handleTerminalUpgrade(ws as never, req('s1'));

    expect(mockSubscribe).toHaveBeenCalledWith('s1', ws);
    expect(ws.closed).toEqual([]);
  });
});
