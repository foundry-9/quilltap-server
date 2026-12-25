/**
 * Ending a terminal on Windows, driven through node-pty's own
 * `WindowsTerminal` with only its native agent replaced. That class throws for
 * any signal: at once, or, before the shell's first output, later from its
 * socket's `data` handler, where nothing catches it. This does not show what a
 * real Windows console does.
 */

import { EventEmitter } from 'events';
import path from 'path';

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
jest.mock('../screen', () => ({ TerminalScreen: jest.fn() }));

const mockAgentKill = jest.fn();
const mockTyped = jest.fn();
let mockSocket: EventEmitter & { end?: () => void; destroy?: () => void };
jest.mock('../../../node_modules/node-pty/lib/windowsPtyAgent', () => ({
  WindowsPtyAgent: class {
    outSocket = mockSocket;
    inSocket = { write: mockTyped };
    innerPid = 1;
    fd = 1;
    pty = 1;
    kill = mockAgentKill;
  },
}));

import { ptyManager } from '../pty-manager';

const { WindowsTerminal } = require(path.join(process.cwd(), 'node_modules', 'node-pty', 'lib', 'windowsTerminal'));
const sessions = (ptyManager as unknown as { sessions: Map<string, unknown> }).sessions;
const realPlatform = process.platform;

/** A terminal on node-pty's Windows class; `output` is the shell's first word. */
function openTerminal(id: string): { output: () => void } {
  const socket = Object.assign(new EventEmitter(), { end: () => undefined, destroy: () => undefined });
  mockSocket = socket;
  const pty = new WindowsTerminal('cmd.exe', [], { env: {}, cwd: 'C:\\' });
  socket.emit('ready_datapipe');
  sessions.set(id, {
    pty,
    meta: { id, chatId: 'chat-1', exitedAt: null },
    subscribers: new Set(),
    closed: new Promise(() => undefined),
  });
  return { output: () => { socket.emit('data', 'C:\\>'); } };
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  jest.useFakeTimers();
  mockAgentKill.mockClear();
  mockTyped.mockClear();
  sessions.clear();
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform });
  jest.useRealTimers();
  ptyManager.resume();
});

it('ends a terminal that is killed, once', () => {
  openTerminal('a').output();

  ptyManager.terminate('a', 1000);
  expect(mockAgentKill).toHaveBeenCalledTimes(1);

  jest.advanceTimersByTime(1000);
  expect(mockAgentKill).toHaveBeenCalledTimes(1);
});

it('ends the terminals of a deleted chat, and those a lock finds', async () => {
  openTerminal('a').output();
  expect(ptyManager.disposeChatSessions('chat-1')).toBe(1);
  expect(mockAgentKill).toHaveBeenCalledTimes(1);

  openTerminal('b').output();
  const suspended = ptyManager.suspend(50);
  await jest.advanceTimersByTimeAsync(50);
  await suspended;
  expect(mockAgentKill).toHaveBeenCalledTimes(2);
});

it('ends a terminal killed before its first output when that comes, and nothing throws', () => {
  const terminal = openTerminal('a');

  ptyManager.kill('a', 'SIGHUP');
  expect(mockAgentKill).not.toHaveBeenCalled();

  expect(terminal.output).not.toThrow();
  expect(mockAgentKill).toHaveBeenCalledTimes(1);
});

it('types Ctrl-C for an interrupt, which is not an end', () => {
  openTerminal('a').output();

  ptyManager.kill('a', 'SIGINT');

  expect(mockTyped).toHaveBeenCalledWith('\x03');
  expect(mockAgentKill).not.toHaveBeenCalled();
});
