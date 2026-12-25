/**
 * The migration logger writes to the log files (#1073). It used to need a call
 * to `initialize()` that nothing made, so `LOG_OUTPUT=file` put every line on
 * the console and none in a file. The real logger and the real file transport:
 * each file is read straight after the log call, because `process.exit` may be
 * the next thing the caller does.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import type { LogData } from '@/lib/logging/transports/base';

type MigrationLoggerModule = typeof import('@/migrations/lib/logger');
type FileModule = typeof import('@/lib/logging/transports/file');

describe('migration logger output', () => {
  const saved = { ...process.env };
  let root: string;
  let dir: string;
  let consoleLog: jest.SpyInstance;
  let consoleError: jest.SpyInstance;
  let logger: MigrationLoggerModule['logger'];
  let file: FileModule;
  let usedDirs: string[];

  function read(name: string, from = dir): LogData[] {
    const target = path.join(from, name);
    if (!fs.existsSync(target)) return [];
    return fs.readFileSync(target, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as LogData);
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-migration-logger-'));
    dir = path.join(root, 'logs');
    usedDirs = [];
    for (const key of ['LOG_OUTPUT', 'LOG_FILE_PATH', 'LOG_FILE_MAX_SIZE', 'LOG_FILE_MAX_FILES', 'QUILLTAP_JOB_CHILD']) {
      delete process.env[key];
    }
    process.env.QUILLTAP_DATA_DIR = root;
    process.env.LOG_LEVEL = 'info';
    consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.isolateModules(() => {
      logger = (require('@/migrations/lib/logger') as MigrationLoggerModule).logger;
      file = require('@/lib/logging/transports/file') as FileModule;
    });
  });

  afterEach(async () => {
    // Let a transport's directory set-up finish before the folder is removed.
    for (const used of usedDirs) {
      await (file.getFileTransport(used) as unknown as { initPromise: Promise<void> }).initPromise;
    }
    consoleLog.mockRestore();
    consoleError.mockRestore();
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes to the files only, at once, with LOG_OUTPUT=file', () => {
    // Set after the module loaded: the setting is read per line.
    process.env.LOG_OUTPUT = 'file';
    usedDirs.push(dir);
    const child = logger.child({ context: 'migration.polish-the-brass' });

    child.info('Polishing', { rows: 3 });
    expect(read('combined.log')).toEqual([
      expect.objectContaining({
        level: 'info',
        message: 'Polishing',
        context: expect.objectContaining({ service: 'quilltap', context: 'migration.polish-the-brass', rows: 3 }),
      }),
    ]);
    expect(read('error.log')).toEqual([]);

    child.error('The brass is tarnished', {}, new Error('no polish'));
    expect(read('combined.log').map((r) => r.message)).toEqual(['Polishing', 'The brass is tarnished']);
    expect(read('error.log').map((r) => r.context.error.message)).toEqual(['no polish']);
    expect(consoleLog).not.toHaveBeenCalled();
  });

  it('writes to both with LOG_OUTPUT=both', () => {
    process.env.LOG_OUTPUT = 'both';
    usedDirs.push(dir);
    logger.warn('Mind the step');
    expect(read('combined.log').map((r) => r.message)).toEqual(['Mind the step']);
    expect(consoleLog).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 'console', 'gramophone'])('writes to the console only with LOG_OUTPUT=%s', (output) => {
    if (output) process.env.LOG_OUTPUT = output;
    logger.error('Mind the step');
    expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('[ERROR] Mind the step'));
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('keeps the line on the console when the folder cannot be written', () => {
    const blocked = path.join(root, 'a-file');
    fs.writeFileSync(blocked, '');
    process.env.LOG_OUTPUT = 'file';
    process.env.LOG_FILE_PATH = path.join(blocked, 'logs');
    usedDirs.push(process.env.LOG_FILE_PATH);

    expect(() => logger.error('The reason for it all')).not.toThrow();
    expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('The reason for it all'));
  });

  it('opens no file in the job child', () => {
    process.env.LOG_OUTPUT = 'file';
    process.env.QUILLTAP_JOB_CHILD = '1';
    logger.info('From below stairs');
    expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('From below stairs'));
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('honours LOG_FILE_PATH, and hands the main logger limits to the shared transport', () => {
    const elsewhere = path.join(root, 'elsewhere');
    process.env.LOG_OUTPUT = 'file';
    process.env.LOG_FILE_PATH = elsewhere;
    process.env.LOG_FILE_MAX_SIZE = '4096';
    process.env.LOG_FILE_MAX_FILES = 'several';
    usedDirs.push(elsewhere);
    logger.info('Over here');
    expect(read('combined.log', elsewhere).map((r) => r.message)).toEqual(['Over here']);
    expect(fs.existsSync(dir)).toBe(false);
    expect(file.getFileTransport(elsewhere)).toMatchObject({ maxFileSize: 4096, maxFiles: 10 });
  });
});
