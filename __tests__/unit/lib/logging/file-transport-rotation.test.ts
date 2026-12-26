/**
 * One file transport per log directory per process, and rotation that a
 * burst of un-awaited writes cannot race (#475).
 *
 * The logger does not await `transport.write`, so a burst of lines arrives at
 * the transport all at once; and Next evaluates `file.ts` once per bundle, so
 * each copy used to build its own transport with its own byte counter. These
 * tests drive the transport the way the server does: many un-awaited writes,
 * through two copies of the module, into one directory.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import type { LogData } from '@/lib/logging/transports/base';

type FileModule = typeof import('@/lib/logging/transports/file');
type LoggerModule = typeof import('@/lib/logger');

/** A fresh copy of a module, as a second bundle would evaluate it. */
function freshCopy<T>(modulePath: string): T {
  let loaded: T | undefined;
  jest.isolateModules(() => {
    loaded = require(modulePath) as T;
  });
  return loaded as T;
}

interface Writer {
  write(data: LogData): Promise<void> | void;
}

/** The process's transport for `dir`, as the logger asks for it. */
function transportFrom(mod: FileModule, dir: string, maxFileSize: number, maxFiles: number): Writer {
  const shared = (mod as { getFileTransport?: (d: string, s: number, f: number) => Writer }).getFileTransport;
  return shared ? shared(dir, maxFileSize, maxFiles) : new mod.FileTransport(dir, maxFileSize, maxFiles);
}

function lines(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
}

function record(n: number, level: 'info' | 'error'): LogData {
  return {
    timestamp: '2026-12-07T00:00:00.000Z',
    level: level as LogData['level'],
    message: `line ${n}`,
    context: { n, pad: 'x'.repeat(60) },
  };
}

describe('file transport rotation', () => {
  let root: string;
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-file-transport-'));
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('rotates once, near the limit, keeping every line once, across two module copies', async () => {
    const dir = path.join(root, 'logs');
    const total = 300;
    const records = Array.from({ length: total }, (_, n) => record(n, n % 50 === 0 ? 'error' : 'info'));
    const sizes = records.map((data) => Buffer.byteLength(JSON.stringify(data) + '\n'));
    const longest = Math.max(...sizes);
    // Room for about two thirds of the burst: exactly one rotation.
    const maxFileSize = Math.ceil(sizes.reduce((a, b) => a + b, 0) * 0.65);

    const startupBundle = transportFrom(freshCopy<FileModule>('@/lib/logging/transports/file'), dir, maxFileSize, 10);
    const routeBundle = transportFrom(freshCopy<FileModule>('@/lib/logging/transports/file'), dir, maxFileSize, 10);

    // Not awaited one by one, as the logger does not await.
    const pending = records.map((data, n) => (n % 2 === 0 ? startupBundle : routeBundle).write(data));
    await Promise.all(pending);

    const entries = fs.readdirSync(dir).sort();
    expect(entries).toEqual(['combined.0.log', 'combined.log', 'error.log']);

    const backupSize = fs.statSync(path.join(dir, 'combined.0.log')).size;
    expect(backupSize).toBeLessThanOrEqual(maxFileSize);
    expect(backupSize).toBeGreaterThan(maxFileSize - longest);
    expect(fs.statSync(path.join(dir, 'combined.log')).size).toBeLessThanOrEqual(maxFileSize);

    const seen = [...lines(path.join(dir, 'combined.0.log')), ...lines(path.join(dir, 'combined.log'))]
      .map((l) => (JSON.parse(l) as LogData).context.n as number);
    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total);
    // Order within the file is the order the lines were logged.
    expect(seen).toEqual([...seen].sort((a, b) => a - b));

    const errors = lines(path.join(dir, 'error.log')).map((l) => (JSON.parse(l) as LogData).context.n);
    expect(errors).toEqual([0, 50, 100, 150, 200, 250]);
  });

  it('gives every copy of the module the same transport for one directory', async () => {
    const dir = path.join(root, 'shared');
    const a = freshCopy<FileModule>('@/lib/logging/transports/file');
    const b = freshCopy<FileModule>('@/lib/logging/transports/file');
    expect(typeof a.getFileTransport).toBe('function');
    const transport = a.getFileTransport(dir, 1024, 3);
    expect(transport).toBe(b.getFileTransport(path.join(dir, '.'), 1024, 3));
    // The constructor creates the directory without waiting; let it finish so
    // afterEach's removal does not race it (ENOTEMPTY).
    await (transport as unknown as { initPromise: Promise<void> }).initPromise;
  });

  it('does nothing on a second rotate request for a file it has just rotated', async () => {
    const dir = path.join(root, 'twice');
    const mod = freshCopy<FileModule>('@/lib/logging/transports/file');
    const transport = new mod.FileTransport(dir, 1024 * 1024, 5);
    await transport.write(record(1, 'info'));
    await transport.write(record(2, 'info'));

    const rotate = (transport as unknown as { rotateFile(stem: 'combined'): Promise<void> }).rotateFile.bind(transport);
    await rotate('combined');
    await rotate('combined');

    expect(fs.readdirSync(dir).sort()).toEqual(['combined.0.log']);
    expect(lines(path.join(dir, 'combined.0.log'))).toHaveLength(2);
  });

  it('resyncs from the real file size instead of rotating a file that still has room', async () => {
    const dir = path.join(root, 'resync');
    const mod = freshCopy<FileModule>('@/lib/logging/transports/file');
    const transport = new mod.FileTransport(dir, 4096, 5);
    await transport.write(record(1, 'info'));

    // Something else emptied the file; the counter still says it is nearly full.
    fs.truncateSync(path.join(dir, 'combined.log'), 0);
    (transport as unknown as { fileSizes: Map<string, number> }).fileSizes.set('combined', 4090);

    await transport.write(record(2, 'info'));

    expect(fs.readdirSync(dir).sort()).toEqual(['combined.log']);
    expect(lines(path.join(dir, 'combined.log')).map((l) => (JSON.parse(l) as LogData).context.n)).toEqual([2]);
  });
});

// #943: the process exits in the same turn as its last log call, so whatever
// is queued has to be on disk when the flush returns.
describe('file transport synchronous flush', () => {
  let root: string;
  let consoleError: jest.SpyInstance;

  const numbers = (file: string) => lines(file).map((l) => (JSON.parse(l) as LogData).context.n);

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-file-flush-'));
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes every queued line once, in order, before the directory exists', async () => {
    const dir = path.join(root, 'not', 'there', 'yet');
    const mod = freshCopy<FileModule>('@/lib/logging/transports/file');
    const transport = new mod.FileTransport(dir);
    const queued = [0, 1, 2, 3].map((n) => transport.write(record(n, n === 2 ? 'error' : 'info')));

    transport.flushSync();
    expect(numbers(path.join(dir, 'combined.log'))).toEqual([0, 1, 2, 3]);
    expect(numbers(path.join(dir, 'error.log'))).toEqual([2]);

    // The queued steps still run if the process does not exit: no line twice.
    await Promise.all(queued);
    transport.flushSync();
    await transport.write(record(4, 'info'));
    expect(numbers(path.join(dir, 'combined.log'))).toEqual([0, 1, 2, 3, 4]);
    expect(numbers(path.join(dir, 'error.log'))).toEqual([2]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it.each([
    ['has landed', true, [0, 1, 2]],
    ['has not landed', false, [0, 1, 2]],
  ])('keeps the line whose append is under way when it %s', async (_name, landed, expected) => {
    const dir = path.join(root, 'in-flight');
    const mod = freshCopy<FileModule>('@/lib/logging/transports/file');
    const transport = new mod.FileTransport(dir);
    await transport.write(record(0, 'info'));

    let finish!: () => void;
    let begun!: () => void;
    const started = new Promise<void>((resolve) => { begun = resolve; });
    jest.spyOn(fs.promises, 'appendFile').mockImplementationOnce(async (file, data) => {
      if (landed) fs.appendFileSync(file as string, data as string);
      begun();
      await new Promise<void>((resolve) => { finish = resolve; });
    });
    const queued = [transport.write(record(1, 'info')), transport.write(record(2, 'info'))];
    await started;

    transport.flushSync();
    expect(numbers(path.join(dir, 'combined.log'))).toEqual(expected);

    finish();
    await Promise.all(queued);
    await transport.write(record(3, 'info'));
    expect(numbers(path.join(dir, 'combined.log'))).toEqual([...expected, 3]);
  });

  it('reports a directory it cannot write to, and does not throw', async () => {
    const blocked = path.join(root, 'a-file');
    fs.writeFileSync(blocked, '');
    const mod = freshCopy<FileModule>('@/lib/logging/transports/file');
    const transport = new mod.FileTransport(path.join(blocked, 'logs'));
    const queued = transport.write(record(1, 'info'));

    expect(() => transport.flushSync()).not.toThrow();
    expect(consoleError).toHaveBeenCalledWith('Failed to flush combined.log:', expect.any(String));
    await queued;
  });

  it('reaches a transport made through another copy of the module', async () => {
    const dir = path.join(root, 'shared');
    const routeCopy = freshCopy<FileModule>('@/lib/logging/transports/file');
    const mainCopy = freshCopy<FileModule>('@/lib/logging/transports/file');
    const queued = routeCopy.getFileTransport(dir).write(record(7, 'error'));

    mainCopy.flushFileTransportsSync();

    expect(numbers(path.join(dir, 'combined.log'))).toEqual([7]);
    expect(numbers(path.join(dir, 'error.log'))).toEqual([7]);
    await queued;
  });
});

// #1073: the migration logger writes past the queue, since its caller may exit next.
describe('file transport synchronous append', () => {
  let root: string;

  const numbers = (file: string) => lines(file).map((l) => (JSON.parse(l) as LogData).context.n);
  const counted = (transport: object) => (transport as { fileSizes: Map<string, number> }).fileSizes.get('combined');

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-file-append-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes nothing twice while a queued append is under way, and counts every byte', async () => {
    const dir = path.join(root, 'logs');
    const mod = freshCopy<FileModule>('@/lib/logging/transports/file');
    const transport = new mod.FileTransport(dir);
    await transport.write(record(0, 'info'));

    let finish!: () => void;
    let begun!: () => void;
    const started = new Promise<void>((resolve) => { begun = resolve; });
    jest.spyOn(fs.promises, 'appendFile').mockImplementationOnce(async (file, data) => {
      begun();
      await new Promise<void>((resolve) => { finish = resolve; });
      fs.appendFileSync(file as string, data as string);
    });
    const queued = [transport.write(record(1, 'info')), transport.write(record(2, 'info'))];
    await started;

    expect(transport.appendSync(record(3, 'error'))).toBe(true);
    expect(numbers(path.join(dir, 'combined.log'))).toEqual([0, 3]);
    expect(numbers(path.join(dir, 'error.log'))).toEqual([3]);

    finish();
    await Promise.all(queued);
    expect(numbers(path.join(dir, 'combined.log'))).toEqual([0, 3, 1, 2]);
    expect(counted(transport)).toBe(fs.statSync(path.join(dir, 'combined.log')).size);
  });

  it('counts lines written before the directory set-up has finished, so the next line rotates', async () => {
    const dir = path.join(root, 'not', 'there', 'yet');
    const mod = freshCopy<FileModule>('@/lib/logging/transports/file');
    const size = Buffer.byteLength(JSON.stringify(record(0, 'info')) + '\n');
    const transport = new mod.FileTransport(dir, size * 2, 3);

    for (const n of [0, 1, 2]) expect(transport.appendSync(record(n, 'info'))).toBe(true);
    expect(numbers(path.join(dir, 'combined.log'))).toEqual([0, 1, 2]);

    await transport.write(record(3, 'info'));
    expect(numbers(path.join(dir, 'combined.0.log'))).toEqual([0, 1, 2]);
    expect(numbers(path.join(dir, 'combined.log'))).toEqual([3]);
  });

  it('answers false, and does not throw, when the folder cannot be written', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const blocked = path.join(root, 'a-file');
    fs.writeFileSync(blocked, '');
    const mod = freshCopy<FileModule>('@/lib/logging/transports/file');
    const transport = new mod.FileTransport(path.join(blocked, 'logs'));
    expect(transport.appendSync(record(1, 'info'))).toBe(false);
    await (transport as unknown as { initPromise: Promise<void> }).initPromise;
  });
});

describe('logger transports in the job child', () => {
  const saved = { ...process.env };
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-child-logger-'));
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('holds no file transport and never touches the log directory', () => {
    const dir = path.join(root, 'logs');
    process.env.LOG_OUTPUT = 'both';
    process.env.LOG_FILE_PATH = dir;
    process.env.QUILLTAP_JOB_CHILD = '1';

    let loggerModule: LoggerModule | undefined;
    let fileModule: FileModule | undefined;
    jest.isolateModules(() => {
      loggerModule = require('@/lib/logger') as LoggerModule;
      fileModule = require('@/lib/logging/transports/file') as FileModule;
    });

    const transports = (loggerModule!.logger as unknown as { transports: object[] }).transports;
    expect(transports.some((t) => t instanceof fileModule!.FileTransport)).toBe(false);
    expect(transports.map((t) => t.constructor.name)).toEqual(['ParentChannelTransport']);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('still builds the file transport in the server', async () => {
    const dir = path.join(root, 'server-logs');
    process.env.LOG_OUTPUT = 'file';
    process.env.LOG_FILE_PATH = dir;
    delete process.env.QUILLTAP_JOB_CHILD;

    let loggerModule: LoggerModule | undefined;
    let fileModule: FileModule | undefined;
    jest.isolateModules(() => {
      loggerModule = require('@/lib/logger') as LoggerModule;
      fileModule = require('@/lib/logging/transports/file') as FileModule;
    });

    const transports = (loggerModule!.logger as unknown as { transports: object[] }).transports;
    expect(transports.map((t) => t.constructor.name)).toEqual(['FileTransport']);
    expect(transports[0]).toBe(fileModule!.getFileTransport(dir, 10485760, 10));
    // Let the directory set-up finish before the temp folder is removed.
    await (transports[0] as unknown as { initPromise: Promise<void> }).initPromise;
  });
});
