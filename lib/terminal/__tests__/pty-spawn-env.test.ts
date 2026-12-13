/**
 * @jest-environment node
 *
 * `ptyManager.spawn` hands the shell the server's environment less the
 * variables `childProcessEnv` withholds, with the instance's data directory
 * set.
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
  postArielSessionClosedAnnouncement: jest.fn(),
  postArielTerminalOutputAnnouncement: jest.fn(),
}));
jest.mock('../screen', () => ({ TerminalScreen: jest.fn() }));
jest.mock('../shell-init', () => ({ prepareShellInit: jest.fn() }));
jest.mock('@/lib/paths', () => ({
  getBaseDataDir: jest.fn(),
  getTerminalsDir: jest.fn(),
  getLogsDir: jest.fn(),
}));

import { ptyManager } from '../pty-manager';
import { getRepositories } from '@/lib/repositories/factory';
import { prepareShellInit } from '../shell-init';
import { getBaseDataDir, getLogsDir, getTerminalsDir } from '@/lib/paths';

const TMP = path.join(os.tmpdir(), `pty-spawn-env-${process.pid}`);
const saved = { ...process.env };

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getBaseDataDir).mockReturnValue('/instance');
  jest.mocked(getTerminalsDir).mockReturnValue(TMP);
  jest.mocked(getLogsDir).mockReturnValue(TMP);
  jest.mocked(prepareShellInit).mockReturnValue({ args: [], envOverrides: {} } as never);
  jest.mocked(getRepositories).mockReturnValue({
    terminalSessions: { create: jest.fn(async () => ({})) },
  } as never);
  mockPtySpawn.mockReturnValue({ onData: jest.fn(), onExit: jest.fn(), kill: jest.fn(), pid: 1 });
  process.env.ENCRYPTION_MASTER_PEPPER = 'pepper-value';
  process.env.QUILLTAP_DB_PASSPHRASE = 'passphrase-value';
});

afterEach(async () => {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
  const sessions = (ptyManager as unknown as { sessions: Map<string, { transcriptStream?: NodeJS.WritableStream | null }> }).sessions;
  // Close each session's transcript before the temp dir goes, or its
  // deferred open lands after the rmSync and reports ENOENT after the run.
  await Promise.all(
    [...sessions.values()].map(
      (s) =>
        new Promise<void>((resolve) => {
          const stream = s.transcriptStream;
          if (!stream) return resolve();
          stream.once('close', () => resolve());
          stream.once('error', () => resolve());
          stream.end();
        }),
    ),
  );
  sessions.clear();
});

afterAll(() => {
  require('fs').rmSync(TMP, { recursive: true, force: true });
});

describe('ptyManager.spawn environment', () => {
  it('starts the shell without the withheld variables', async () => {
    await ptyManager.spawn({ chatId: 'chat-1', shell: '/bin/sh', env: { ENCRYPTION_MASTER_PEPPER: 'handed-on', EXTRA: '1' } });
    expect(mockPtySpawn).toHaveBeenCalledTimes(1);
    const env = mockPtySpawn.mock.calls[0][2].env as Record<string, string>;
    expect(env).not.toHaveProperty('ENCRYPTION_MASTER_PEPPER');
    expect(env).not.toHaveProperty('QUILLTAP_DB_PASSPHRASE');
    expect(env.QUILLTAP_DATA_DIR).toBe('/instance');
    expect(env.EXTRA).toBe('1');
    expect(env.PATH).toBe(process.env.PATH);
    // The server keeps its own.
    expect(process.env.ENCRYPTION_MASTER_PEPPER).toBe('pepper-value');
  });
});

describe('ptyManager.spawn working folder (#664)', () => {
  it('starts in the instance terminals folder, outside files/, when no cwd is given', async () => {
    const terminalsDir = path.join(TMP, 'terminals');
    jest.mocked(getTerminalsDir).mockReturnValue(terminalsDir);
    await ptyManager.spawn({ chatId: 'chat-1', shell: '/bin/sh' });
    expect(mockPtySpawn.mock.calls[0][2].cwd).toBe(terminalsDir);
    expect(fs.existsSync(terminalsDir)).toBe(true);
  });

  it('keeps a working folder the caller names', async () => {
    await ptyManager.spawn({ chatId: 'chat-1', shell: '/bin/sh', cwd: TMP });
    expect(mockPtySpawn.mock.calls[0][2].cwd).toBe(TMP);
    expect(getTerminalsDir).not.toHaveBeenCalled();
  });
});
