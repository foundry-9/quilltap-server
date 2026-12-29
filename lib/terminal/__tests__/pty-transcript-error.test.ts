/**
 * A transcript file that cannot be opened or written costs the transcript, not
 * the server: the stream's error arrives after `createWriteStream` and `write`
 * have returned, and unheard it would be an uncaught exception.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

const mockPtySpawn = jest.fn();

jest.mock('node-pty', () => ({ spawn: (...args: unknown[]) => mockPtySpawn(...args) }), { virtual: true });
jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/services/ariel-notifications', () => ({
  postArielSessionClosedAnnouncement: jest.fn(async () => undefined),
  postArielTerminalOutputAnnouncement: jest.fn(async () => undefined),
}));
jest.mock('../screen', () => ({
  TerminalScreen: jest.fn(() => ({ write: jest.fn(), takeSummary: jest.fn(async () => null), dispose: jest.fn() })),
}));
jest.mock('../shell-init', () => ({ prepareShellInit: jest.fn(() => ({ args: [], envOverrides: {} })) }));
jest.mock('@/lib/paths', () => ({
  getBaseDataDir: jest.fn(() => '/instance'),
  getTerminalsDir: jest.fn(),
  getLogsDir: jest.fn(),
}));

import { logger } from '@/lib/logger';
import { getLogsDir, getTerminalsDir } from '@/lib/paths';
import { getRepositories } from '@/lib/repositories/factory';
import { ptyManager } from '../pty-manager';

const TMP = path.join(os.tmpdir(), `pty-transcript-error-${process.pid}`);
const NOT_WRITTEN = '[PTY] The transcript cannot be written; the terminal goes on without it';

const log = jest.mocked(logger);
const warnings = () => log.warn.mock.calls.filter(([message]) => message === NOT_WRITTEN);

/** Longer than a loaded machine needs to open a file; less than the test's own limit. */
const WAIT_MS = 10_000;
jest.setTimeout(3 * WAIT_MS);

/** Wait for the fact itself, however long the disk takes over it. */
async function until(what: string, happened: () => boolean): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!happened()) {
    if (Date.now() > deadline) throw new Error(`Never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// Passes through: it says how often a transcript was opened.
const opened = jest.spyOn(fs, 'createWriteStream');

const session = (id: string) => ptyManager.get(id)!;
const transcript = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

/**
 * Wait until the failed stream has said all it will. Its `closed` flag is read,
 * because `events.once` would listen for `error` too, and so hide a manager that
 * does not.
 */
const streamClosed = (id: string) => until('the transcript stream closed', () => session(id).transcriptStream!.closed);

/** A shell whose output and exit the test drives. */
async function openTerminal() {
  let print: (data: string) => void = () => undefined;
  let exit: (e: { exitCode: number }) => void = () => undefined;
  mockPtySpawn.mockReturnValue({
    onData: (listener: typeof print) => { print = listener; },
    onExit: (listener: typeof exit) => { exit = listener; },
    kill: jest.fn(),
    pid: 1,
  });
  const meta = await ptyManager.spawn({ chatId: 'chat-1', shell: '/bin/sh' });
  return { meta, print: (data: string) => print(data), exit: () => exit({ exitCode: 0 }) };
}

beforeEach(() => {
  jest.clearAllMocks();
  fs.mkdirSync(TMP, { recursive: true });
  jest.mocked(getTerminalsDir).mockReturnValue(TMP);
  jest.mocked(getRepositories).mockReturnValue({
    terminalSessions: { create: jest.fn(async () => ({})), update: jest.fn(async () => ({})) },
  } as never);
});

afterEach(() => {
  (ptyManager as unknown as { sessions: Map<string, unknown> }).sessions.clear();
  fs.rmSync(TMP, { recursive: true, force: true });
});

it('keeps the terminal working when the transcript cannot be opened, and says so once', async () => {
  // `logs` is a file, so `logs/terminals/<id>.log` cannot be opened.
  const logs = path.join(TMP, 'logs');
  fs.writeFileSync(logs, 'a file, not a folder');
  jest.mocked(getLogsDir).mockReturnValue(logs);

  const terminal = await openTerminal();
  const { id } = terminal.meta;
  await until('the failed open was logged', () => warnings().length > 0);
  await streamClosed(id);
  terminal.print('hello\r\n');
  terminal.exit();
  await session(id).closed;

  expect(warnings()).toEqual([[NOT_WRITTEN, expect.objectContaining({ sessionId: id, error: expect.any(String) })]]);
  expect(ptyManager.getRingBuffer(id)).toBe('hello\r\n');
  expect(session(id).meta.exitCode).toBe(0);
});

it('stops the transcript when a write fails, and the terminal goes on', async () => {
  jest.mocked(getLogsDir).mockReturnValue(TMP);
  const terminal = await openTerminal();
  const { id, transcriptPath } = terminal.meta;
  terminal.print('kept\r\n');
  await until('the first line reached the file', () => transcript(transcriptPath!) === 'kept\r\n');

  const stream = session(id).transcriptStream!;
  stream.destroy(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));
  await until('the failed write was logged', () => warnings().length > 0);
  await streamClosed(id);
  terminal.print('not in the transcript\r\n');
  terminal.print('nor this\r\n');
  terminal.exit();
  await session(id).closed;

  expect(warnings()).toHaveLength(1);
  expect(opened).toHaveBeenCalledTimes(1);
  expect(ptyManager.getRingBuffer(id)).toBe('kept\r\nnot in the transcript\r\nnor this\r\n');
  expect(transcript(transcriptPath!)).toBe('kept\r\n');
});
