/**
 * The reason for a fatal exit reaches the log file (#943). The real logger, the
 * real file transport and the real fatal handlers: the process exits in the
 * same turn as the log call, so the files are read synchronously, at the
 * moment of the exit.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import type { LogData } from '@/lib/logging/transports/base';

type LifecycleModule = typeof import('@/lib/process-lifecycle');
type FileModule = typeof import('@/lib/logging/transports/file');

describe('the log files at a fatal exit', () => {
  const saved = { ...process.env };
  let root: string;
  let dir: string;
  let exitSpy: jest.SpyInstance;
  let lifecycle: LifecycleModule;
  let settled: () => Promise<unknown>;
  /** What each file held when `process.exit` was called. */
  let atExit: { code: number | undefined; combined: LogData[]; error: LogData[] } | undefined;

  function read(name: string): LogData[] {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as LogData);
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-fatal-exit-'));
    dir = path.join(root, 'logs');
    process.env.LOG_OUTPUT = 'file';
    // `npm run test:unit` sets LOG_LEVEL=error, which drops the info lines asserted below.
    process.env.LOG_LEVEL = 'info';
    process.env.LOG_FILE_PATH = dir;
    delete process.env.QUILLTAP_JOB_CHILD;
    globalThis.__quilltapProcessLifecycle = undefined;
    atExit = undefined;
    exitSpy = jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      atExit = { code, combined: read('combined.log'), error: read('error.log') };
    }) as never);

    jest.isolateModules(() => {
      lifecycle = require('@/lib/process-lifecycle') as LifecycleModule;
      const file = require('@/lib/logging/transports/file') as FileModule;
      const transport = file.getFileTransport(dir) as unknown as { queues: Map<string, Promise<void>> };
      settled = () => Promise.all(transport.queues.values());
    });
  });

  afterEach(async () => {
    // Let the directory set-up finish before the temp folder is removed.
    await settled();
    exitSpy.mockRestore();
    globalThis.__quilltapProcessLifecycle = undefined;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('hold an uncaught exception and its stack', () => {
    const failure = new Error('the boiler has burst');

    lifecycle.handleUncaughtException(failure);

    expect(atExit?.code).toBe(1);
    for (const records of [atExit!.error, atExit!.combined]) {
      const found = records.filter((r) => r.message === 'Uncaught exception, closing the databases and exiting');
      expect(found).toHaveLength(1);
      expect(found[0].context).toMatchObject({ error: 'the boiler has burst', stack: failure.stack });
    }
  });

  it('hold an unhandled rejection', () => {
    lifecycle.handleUnhandledRejection(new Error('nobody was listening'));

    expect(atExit?.code).toBe(1);
    expect(atExit!.error.map((r) => r.context?.reason)).toEqual(['nobody was listening']);
  });

  it('hold the last lines of an ordinary shutdown', async () => {
    lifecycle.registerDatabaseTeardown(() => { throw new Error('the hatch is stuck'); });

    await lifecycle.shutDownGracefully('SIGTERM');

    expect(atExit?.code).toBe(0);
    expect(atExit!.combined.map((r) => r.message)).toEqual(
      expect.arrayContaining(['Shutting down', 'Process teardown threw']),
    );
  });
});
