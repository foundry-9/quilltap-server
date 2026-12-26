/**
 * File transport for persistent logging with rotation
 *
 * Writes JSON log entries to combined.log (everything) and error.log
 * (errors only). When a file exceeds maxFileSize it rotates into
 * `<stem>.0.log` (newest backup) through `<stem>.<maxFiles-1>.log` (oldest).
 *
 * On initialization, sweeps the log directory of any stray files in the
 * combined/error family that don't match the active or rotated name —
 * leftovers from older `<stem>.log.<N>` rotations, iCloud sync conflicts
 * (`combined 2.log`, `combined.log.9 2`), and Finder duplicates
 * (`combined(2).log`). User-owned files (terminal transcripts,
 * quilltap-stdout/stderr, embedded-server, startup, etc.) are left alone.
 *
 * One transport per directory per process (#475): the logger asks for it
 * through {@link getFileTransport}, which keeps it in a `processSingleton`, so
 * every bundle copy of this module shares one byte counter. Writes to a file
 * go through one serial queue per stem, so a burst of lines logged without
 * awaiting cannot start several rotations at once, and lines land in the
 * order they were logged. Only the server process writes these files; the
 * job child sends its records to the parent instead.
 *
 * The queue is asynchronous, so a line logged in the same turn as
 * `process.exit` would never reach the disk. The ways out of the process
 * (`lib/process-lifecycle.ts`) call {@link flushFileTransportsSync} last, which
 * writes everything still queued before it returns (#943). The migration
 * logger, whose next step may be `process.exit`, does not queue at all: it
 * writes each line with {@link FileTransport.appendSync} (#1073).
 *
 * This module never logs through the logger (it is the logger's sink); its
 * own failures go to `console.error`.
 */

import {
  appendFileSync,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  promises as fs,
  readSync,
} from 'fs';
import path, { join } from 'path';
import { processSingleton } from '@/lib/utils/process-singleton';
import { LogLevel } from '@/lib/logging/level';
import { LogTransport, LogData } from './base';
import { getErrorMessage } from '@/lib/error-utils';

const STEMS = ['combined', 'error'] as const;
type Stem = (typeof STEMS)[number];

/** One queued line, until it is on disk. */
interface PendingLine {
  line: string;
  /** Its asynchronous append has begun, so it may already be in the file. */
  appending: boolean;
  /** A synchronous flush wrote it: its queued step has nothing left to do. */
  flushed: boolean;
}

function activeLogName(stem: Stem): string {
  return `${stem}.log`;
}

function rotatedLogName(stem: Stem, rotation: number): string {
  return `${stem}.${rotation}.log`;
}

/**
 * True if `entry` looks like it belongs to a log stem's family — either an
 * exact match for the stem (`combined`), or the stem followed by a
 * non-alphanumeric separator (`.`, ` `, `(`, `-`). Returning true here means
 * the file is a candidate for the allowlist check; words like `errors.log`
 * or `embedded-server.log` fall through and are never touched.
 */
function belongsToStemFamily(entry: string): boolean {
  for (const stem of STEMS) {
    if (!entry.startsWith(stem)) continue;
    if (entry.length === stem.length) return true;
    const next = entry[stem.length];
    if (!/[a-zA-Z0-9]/.test(next)) return true;
  }
  return false;
}

/** True when the file at `filePath` ends with exactly `line`; false when it cannot be read. */
function fileEndsWith(filePath: string, line: string): boolean {
  const expected = Buffer.from(line, 'utf-8');
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    const { size } = fstatSync(fd);
    if (size < expected.length) return false;
    const tail = Buffer.alloc(expected.length);
    const read = readSync(fd, tail, 0, tail.length, size - tail.length);
    return read === expected.length && tail.equals(expected);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export class FileTransport implements LogTransport {
  private logDir: string;
  private maxFileSize: number;
  private maxFiles: number;
  private fileSizes: Map<Stem, number> = new Map();
  private initPromise: Promise<void>;
  /** The tail of each stem's write queue; every append and rotation waits on it. */
  private queues: Map<Stem, Promise<void>> = new Map();
  /** Each stem's lines not yet known to be on disk, oldest first. */
  private pending: Map<Stem, PendingLine[]> = new Map();
  /** Stems rotated with nothing appended since: a rotation request for one does nothing. */
  private justRotated: Set<Stem> = new Set();

  /**
   * @param logDir Directory where log files will be stored
   * @param maxFileSize Maximum size of an active log file in bytes (default: 10MB)
   * @param maxFiles Number of rotated backups to keep per stem (default: 10 → `.0.log` through `.9.log`)
   */
  constructor(
    logDir: string,
    maxFileSize: number = 10485760,
    maxFiles: number = 10
  ) {
    this.logDir = logDir;
    this.maxFileSize = maxFileSize;
    this.maxFiles = maxFiles;
    this.initPromise = this.initializeDirectory();
    for (const stem of STEMS) this.queues.set(stem, this.initPromise);
  }

  private async initializeDirectory(): Promise<void> {
    try {
      await fs.mkdir(this.logDir, { recursive: true });
      await this.purgeStrayLogs();

      for (const stem of STEMS) {
        try {
          const stats = await fs.stat(join(this.logDir, activeLogName(stem)));
          // A synchronous write may have landed while this was awaited, before
          // or after the stat: count it. Counting it twice is harmless, since
          // the real size is checked before a rotation.
          this.fileSizes.set(stem, stats.size + (this.fileSizes.get(stem) ?? 0));
        } catch {
          this.fileSizes.set(stem, this.fileSizes.get(stem) ?? 0);
        }
      }
    } catch (error) {
      console.error(
        'Failed to initialize logging directory:',
        getErrorMessage(error)
      );
    }
  }

  private async purgeStrayLogs(): Promise<void> {
    const allowed = new Set<string>();
    for (const stem of STEMS) {
      allowed.add(activeLogName(stem));
      for (let i = 0; i < this.maxFiles; i++) {
        allowed.add(rotatedLogName(stem, i));
      }
    }

    let entries: string[];
    try {
      entries = await fs.readdir(this.logDir);
    } catch {
      return;
    }

    await Promise.all(
      entries.map(async (entry) => {
        if (allowed.has(entry)) return;
        if (!belongsToStemFamily(entry)) return;
        try {
          await fs.unlink(join(this.logDir, entry));
        } catch {
          // best effort — sync-locked or already gone is fine
        }
      })
    );
  }

  /**
   * Queue one record. The returned promise settles when the line is in
   * every file it belongs in; the logger does not wait for it, and need not
   * for order, which each stem's queue keeps.
   */
  write(logData: LogData): Promise<void> {
    const line = JSON.stringify(logData) + '\n';

    const done = [this.enqueue('combined', line)];
    if (logData.level === LogLevel.ERROR) {
      done.push(this.enqueue('error', line));
    }
    return Promise.all(done).then(() => undefined);
  }

  /** Append `line` to a stem after everything queued for it before. */
  private enqueue(stem: Stem, line: string): Promise<void> {
    const entry: PendingLine = { line, appending: false, flushed: false };
    const waiting = this.pending.get(stem);
    if (waiting) waiting.push(entry);
    else this.pending.set(stem, [entry]);

    const previous = this.queues.get(stem) ?? this.initPromise;
    // writeToFile never rejects, so one failed write cannot stall the queue.
    const next = previous.then(async () => {
      if (entry.flushed) return;
      await this.writeToFile(stem, entry);
      // The queue is serial, so the entry is the oldest unless a flush
      // emptied the list while it was being written.
      const current = this.pending.get(stem);
      if (current?.[0] === entry) current.shift();
    });
    this.queues.set(stem, next);
    return next;
  }

  /**
   * Write every queued line now, in order, before returning. For the way out
   * of the process, where no asynchronous append can finish. Never throws. It
   * does not rotate: a file may go over its limit once, and the next line
   * after a restart rotates it.
   */
  flushSync(): void {
    for (const stem of STEMS) {
      const waiting = this.pending.get(stem);
      if (!waiting || waiting.length === 0) continue;
      try {
        // The constructor's own asynchronous mkdir may not have run yet.
        mkdirSync(this.logDir, { recursive: true });
        const filePath = join(this.logDir, activeLogName(stem));
        // Only the oldest line can have an append under way. If that append
        // has already landed the line is the file's tail; if it lands later the
        // line appears twice, which is better than not at all.
        const landed = waiting[0].appending && fileEndsWith(filePath, waiting[0].line);
        const content = waiting.slice(landed ? 1 : 0).map((entry) => entry.line).join('');
        if (content) {
          this.appendNow(stem, content);
        }
        for (const entry of waiting) entry.flushed = true;
        this.pending.set(stem, []);
      } catch (error) {
        console.error(
          `Failed to flush ${activeLogName(stem)}:`,
          getErrorMessage(error)
        );
      }
    }
  }

  /**
   * Write one record now, past the queue: the line is on disk when this
   * returns. For the migration logger, which may be followed by `process.exit`
   * in the same turn. Never throws; answers false when a file it belongs in
   * could not be written, so the caller can report the line elsewhere. It
   * leaves the queue alone (a flush here could write a line whose append is
   * under way twice) and does not rotate: the next queued line does that.
   */
  appendSync(logData: LogData): boolean {
    const stems: Stem[] = logData.level === LogLevel.ERROR ? ['combined', 'error'] : ['combined'];
    let written = true;
    for (const stem of stems) {
      try {
        // The constructor's own asynchronous mkdir may not have run yet.
        mkdirSync(this.logDir, { recursive: true });
        this.appendNow(stem, JSON.stringify(logData) + '\n');
      } catch (error) {
        written = false;
        console.error(
          `Failed to write to ${activeLogName(stem)}:`,
          getErrorMessage(error)
        );
      }
    }
    return written;
  }

  /** Append synchronously and count the bytes. Throws when the write fails. */
  private appendNow(stem: Stem, content: string): void {
    appendFileSync(join(this.logDir, activeLogName(stem)), content, 'utf-8');
    this.justRotated.delete(stem);
    this.fileSizes.set(
      stem,
      (this.fileSizes.get(stem) ?? 0) + Buffer.byteLength(content, 'utf-8')
    );
  }

  private async writeToFile(stem: Stem, entry: PendingLine): Promise<void> {
    const content = entry.line;
    try {
      const filePath = join(this.logDir, activeLogName(stem));
      const contentSize = Buffer.byteLength(content, 'utf-8');

      const currentSize = this.fileSizes.get(stem) ?? 0;
      if (currentSize + contentSize > this.maxFileSize) {
        // The counter may be stale (the file was rotated, truncated or
        // removed outside this transport): trust the file before rotating it.
        const realSize = await this.activeFileSize(stem);
        if (realSize !== null && realSize + contentSize <= this.maxFileSize) {
          this.fileSizes.set(stem, realSize);
        } else {
          await this.rotateFile(stem);
        }
      }

      // A flush may have run while the checks above were awaited.
      if (entry.flushed) return;
      entry.appending = true;
      await fs.appendFile(filePath, content, 'utf-8');
      this.justRotated.delete(stem);
      this.fileSizes.set(stem, (this.fileSizes.get(stem) ?? 0) + contentSize);
    } catch (error) {
      console.error(
        `Failed to write to ${activeLogName(stem)}:`,
        getErrorMessage(error)
      );
    }
  }

  /** The active file's size on disk, 0 if it is absent, null if it cannot be read. */
  private async activeFileSize(stem: Stem): Promise<number | null> {
    try {
      const stats = await fs.stat(join(this.logDir, activeLogName(stem)));
      return stats.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return 0;
      return null;
    }
  }

  /**
   * Rotate a stem: drop the oldest backup, shift each existing backup one
   * slot older (.0 → .1, .1 → .2, …), then rename the active file to .0.
   */
  private async rotateFile(stem: Stem): Promise<void> {
    // Nothing has been written since the last rotation: rotating again would
    // only push the newest backup one slot older for nothing.
    if (this.justRotated.has(stem)) return;
    try {
      const oldestPath = join(
        this.logDir,
        rotatedLogName(stem, this.maxFiles - 1)
      );
      try {
        await fs.unlink(oldestPath);
      } catch {
        // not present is fine
      }

      for (let i = this.maxFiles - 2; i >= 0; i--) {
        const oldPath = join(this.logDir, rotatedLogName(stem, i));
        const newPath = join(this.logDir, rotatedLogName(stem, i + 1));
        try {
          await fs.rename(oldPath, newPath);
        } catch {
          // not present is fine
        }
      }

      const activePath = join(this.logDir, activeLogName(stem));
      const firstBackup = join(this.logDir, rotatedLogName(stem, 0));
      try {
        await fs.rename(activePath, firstBackup);
      } catch {
        // not present is fine
      }

      this.fileSizes.set(stem, 0);
      this.justRotated.add(stem);
    } catch (error) {
      console.error(
        `Failed to rotate ${activeLogName(stem)}:`,
        getErrorMessage(error)
      );
    }
  }
}

/**
 * The process's file transport for `logDir`. Every bundle copy of this module
 * that asks for the same directory gets the same transport, so one byte
 * counter and one write queue per file stand behind every logger in the
 * process. The first caller's size and backup limits win.
 */
export function getFileTransport(
  logDir: string,
  maxFileSize?: number,
  maxFiles?: number
): FileTransport {
  const transport = processSingleton(
    'logging.fileTransport:' + path.resolve(logDir),
    () => new FileTransport(logDir, maxFileSize, maxFiles)
  );
  liveFileTransports().add(transport);
  return transport;
}

/** Every transport {@link getFileTransport} has handed out in this process. */
function liveFileTransports(): Set<FileTransport> {
  return processSingleton('logging.fileTransports', () => new Set<FileTransport>());
}

/**
 * Write every line still queued in the process's file transports, before
 * returning. The last step before `process.exit` (`lib/process-lifecycle.ts`):
 * a line logged after it may be lost. Never throws. Does nothing in the job
 * child, which has no file transport.
 */
export function flushFileTransportsSync(): void {
  for (const transport of liveFileTransports()) transport.flushSync();
}
