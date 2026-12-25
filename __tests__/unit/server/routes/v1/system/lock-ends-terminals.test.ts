/**
 * Locking the instance ends its terminals.
 *
 * The lock used to be checked only when a terminal's socket connected, so a
 * socket opened before the lock went on running commands and streaming their
 * output on a locked instance. Here the real unlock route, the real socket
 * handler and the real PTY manager run together; only the shell, the key file
 * and the databases are stand-ins.
 */

import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';

const mockPtySpawn = jest.fn();

jest.unmock('@/lib/startup/startup-state');
jest.mock('node-pty', () => ({ spawn: (...args: unknown[]) => mockPtySpawn(...args) }), { virtual: true });
jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/services/ariel-notifications', () => ({
  postArielSessionClosedAnnouncement: jest.fn(),
  postArielTerminalOutputAnnouncement: jest.fn(),
}));
jest.mock('@/lib/terminal/shell-init', () => ({ prepareShellInit: jest.fn(() => ({ args: [], envOverrides: {} })) }));
jest.mock('@/lib/paths', () => ({
  getBaseDataDir: jest.fn(),
  getTerminalsDir: jest.fn(),
  getLogsDir: jest.fn(),
}));
jest.mock('@/lib/background-jobs', () => ({
  ensureProcessorRunning: jest.fn(),
  suspendProcessor: jest.fn(async () => undefined),
  resumeProcessor: jest.fn(),
  suspendIntervalSchedulers: jest.fn(async () => undefined),
  resumeIntervalSchedulers: jest.fn(),
}));
let mockKeyState = 'resolved';
jest.mock('@/lib/startup/dbkey', () => ({
  getDbKeyState: jest.fn(() => mockKeyState),
  getHasUserPassphrase: jest.fn(() => true),
  lockDbKey: jest.fn(() => { mockKeyState = 'needs-passphrase'; }),
  unlockDbKey: jest.fn(() => { mockKeyState = 'resolved'; return true; }),
}));

import { POST } from '@/server/routes/v1/system/unlock/route';
import { getServerSession } from '@/lib/auth/session';
import { resumeDatabase, suspendDatabase } from '@/lib/database/manager';
import { getBaseDataDir, getLogsDir, getTerminalsDir } from '@/lib/paths';
import { attachRealtimeSocket, publishRealtime } from '@/lib/realtime/bus';
import { getRepositories } from '@/lib/repositories/factory';
import { postArielSessionClosedAnnouncement, postArielTerminalOutputAnnouncement } from '@/lib/services/ariel-notifications';
import { getHasUserPassphrase } from '@/lib/startup/dbkey';
import { startupState } from '@/lib/startup/startup-state';
import { ptyManager } from '@/lib/terminal/pty-manager';
import { handleTerminalUpgrade } from '@/lib/terminal/ws';

const TMP = path.join(os.tmpdir(), `lock-ends-terminals-${process.pid}`);

/** A shell that echoes what it is sent, and exits on the signals it honours. */
class FakeShell {
  readonly input: string[] = [];
  readonly signals: string[] = [];
  alive = true;
  private data: (chunk: string) => void = () => undefined;
  private exit: (e: { exitCode: number; signal?: number }) => void = () => undefined;

  constructor(private readonly honours: string[] = ['SIGHUP', 'SIGKILL']) {}

  onData = (cb: (chunk: string) => void) => { this.data = cb; };
  onExit = (cb: (e: { exitCode: number; signal?: number }) => void) => { this.exit = cb; };
  resize = jest.fn();
  write = (text: string) => {
    this.input.push(text);
    this.data(`ran: ${text}`);
  };
  kill = (signal: string) => {
    this.signals.push(signal);
    if (!this.alive || !this.honours.includes(signal)) return;
    this.alive = false;
    setImmediate(() => this.exit({ exitCode: 0, signal: 1 }));
  };
}

class FakeSocket extends EventEmitter {
  readyState = 1;
  readonly sent: Array<Record<string, unknown>> = [];
  readonly closed: Array<[number, string]> = [];
  send(frame: string) { this.sent.push(JSON.parse(frame)); }
  close(code: number, reason: string) {
    this.readyState = 2;
    this.closed.push([code, reason]);
  }
  type(text: string) { this.emit('message', Buffer.from(JSON.stringify({ type: 'input', data: text }))); }
}

const sessionUpdate = jest.fn();

function post(action: string, body: Record<string, unknown> = {}) {
  return POST({
    method: 'POST',
    url: `http://localhost/api/v1/system/unlock?action=${action}`,
    json: async () => body,
  } as unknown as Parameters<typeof POST>[0]);
}

async function openTerminal(shell: FakeShell) {
  mockPtySpawn.mockReturnValueOnce(shell);
  const meta = await ptyManager.spawn({ chatId: 'chat-1', shell: '/bin/sh' });
  const ws = new FakeSocket();
  await handleTerminalUpgrade(
    ws as never,
    { url: `/api/v1/terminals/${meta.id}/stream`, headers: { host: 'localhost:3000' } } as never,
  );
  return { id: meta.id, ws };
}

beforeEach(() => {
  fs.mkdirSync(TMP, { recursive: true });
  jest.mocked(getBaseDataDir).mockReturnValue(TMP);
  jest.mocked(getTerminalsDir).mockReturnValue(TMP);
  jest.mocked(getLogsDir).mockReturnValue(TMP);
  sessionUpdate.mockReset().mockResolvedValue({});
  jest.mocked(getRepositories).mockReturnValue({
    terminalSessions: { create: jest.fn(async () => ({})), update: sessionUpdate },
  } as never);
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' } } as never);
  jest.mocked(getHasUserPassphrase).mockReturnValue(true);
  jest.mocked(suspendDatabase).mockReset().mockResolvedValue({ suspended: true, closeFailures: [] });
  jest.mocked(resumeDatabase).mockReset().mockResolvedValue({} as never);
  jest.mocked(postArielSessionClosedAnnouncement).mockReset().mockResolvedValue(null);
  jest.mocked(postArielTerminalOutputAnnouncement).mockReset().mockResolvedValue(null);
  startupState.setPepperState('resolved');
  startupState.setPhase('complete');
});

afterEach(async () => {
  await post('unlock', { passphrase: 'a made-up passphrase' });
  // Some cases suspend the manager with no lock, so no unlock undoes it.
  ptyManager.resume();
});

afterAll(async () => {
  // The transcripts open lazily; let them close before the folder goes.
  await new Promise((resolve) => setTimeout(resolve, 100));
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('locking with a terminal open', () => {
  it('ends the shell, tells its socket, and closes it before the databases close', async () => {
    const shell = new FakeShell();
    const { id, ws } = await openTerminal(shell);
    ws.type('echo before\n');
    expect(shell.input).toEqual(['echo before\n']);

    let atSuspend: unknown;
    jest.mocked(suspendDatabase).mockImplementation(async () => {
      atSuspend = {
        alive: shell.alive,
        closed: ws.closed.length,
        exitStored: sessionUpdate.mock.calls.length,
        announced: jest.mocked(postArielSessionClosedAnnouncement).mock.calls.length,
      };
      return { suspended: true, closeFailures: [] };
    });

    expect((await post('lock')).status).toBe(200);

    expect(startupState.isLockedMode()).toBe(true);
    expect(atSuspend).toEqual({ alive: false, closed: 1, exitStored: 1, announced: 1 });
    expect(ws.sent.at(-1)).toMatchObject({ type: 'exit' });
    expect(ws.closed).toEqual([[1000, 'Session exited']]);
    expect(ptyManager.get(id)).toBeUndefined();
  });

  it('runs nothing sent through the old socket once locked', async () => {
    const shell = new FakeShell();
    const { ws } = await openTerminal(shell);

    await post('lock');
    const framesAtLock = ws.sent.length;
    ws.type('echo after\n');

    expect(shell.input).toEqual([]);
    expect(ws.sent).toHaveLength(framesAtLock);
  });

  it('says nothing on a realtime socket opened before the lock, until the unlock', async () => {
    const socket = new FakeSocket();
    const detach = attachRealtimeSocket(socket as never);
    await post('lock');
    publishRealtime('chats', 'chat-1');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(socket.sent).toEqual([]);

    await post('unlock', { passphrase: 'a made-up passphrase' });
    expect(socket.sent).toEqual([expect.objectContaining({ topic: 'chats', id: 'chat-1' })]);
    detach();
  });

  it('takes nothing typed while the lock is still under way', async () => {
    const shell = new FakeShell();
    const { id, ws } = await openTerminal(shell);

    const locking = ptyManager.suspend();
    ws.type('echo during\n');
    expect(ptyManager.write(id, 'echo by http\n')).toBe(false);
    await locking;

    expect(shell.input).toEqual([]);
  });

  it('kills a shell that ignores the hang-up, and closes its socket', async () => {
    const shell = new FakeShell(['SIGKILL']);
    const { ws } = await openTerminal(shell);

    await ptyManager.suspend(20);

    expect(shell.signals).toEqual(['SIGHUP', 'SIGKILL']);
    expect(ws.sent.at(-1)).toMatchObject({ type: 'exit' });
    expect(ws.closed).toHaveLength(1);
    expect(ptyManager.list()).toEqual([]);
  });

  it('ends a terminal that was still opening when the lock began', async () => {
    const shell = new FakeShell();
    let rowWritten!: () => void;
    jest.mocked(getRepositories).mockReturnValue({
      terminalSessions: {
        create: jest.fn(() => new Promise<void>((resolve) => { rowWritten = resolve; })),
        update: sessionUpdate,
      },
    } as never);
    mockPtySpawn.mockReturnValueOnce(shell);
    const opening = ptyManager.spawn({ chatId: 'chat-1', shell: '/bin/sh' });
    while (!rowWritten) await new Promise((resolve) => setImmediate(resolve));

    const locking = ptyManager.suspend();
    rowWritten();
    await Promise.all([opening, locking]);

    expect(shell.alive).toBe(false);
    expect(ptyManager.list()).toEqual([]);
  });

  it('opens nothing until the unlock, and then opens again', async () => {
    await post('lock');
    mockPtySpawn.mockClear();
    await expect(ptyManager.spawn({ chatId: 'chat-1', shell: '/bin/sh' })).rejects.toThrow('locked');
    expect(mockPtySpawn).not.toHaveBeenCalled();

    expect((await post('unlock', { passphrase: 'a made-up passphrase' })).status).toBe(200);
    const shell = new FakeShell();
    const { ws } = await openTerminal(shell);
    ws.type('echo again\n');
    expect(shell.input).toEqual(['echo again\n']);
    await ptyManager.suspend();
  });

  it('leaves terminals running when the lock is refused', async () => {
    jest.mocked(getHasUserPassphrase).mockReturnValue(false);
    const shell = new FakeShell();
    const { ws } = await openTerminal(shell);

    expect((await post('lock')).status).toBe(400);
    ws.type('echo still here\n');

    expect(shell.alive).toBe(true);
    expect(shell.input).toEqual(['echo still here\n']);
    await ptyManager.suspend();
  });
});
