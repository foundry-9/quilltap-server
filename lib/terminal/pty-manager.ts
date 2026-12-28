/**
 * PTY Manager
 *
 * Singleton class managing node-pty sessions, transcript I/O, and WebSocket subscriptions.
 * Handles spawning, killing, resizing, and I/O for terminal sessions.
 * All node-pty interactions are wrapped in try/catch to prevent crashes.
 *
 * @module terminal/pty-manager
 */

import type { IPty } from 'node-pty';
import { createWriteStream, mkdirSync } from 'fs';
import { randomUUID } from 'crypto';
import type { WebSocket } from 'ws';
import { getBaseDataDir, getLogsDir, getTerminalsDir } from '@/lib/paths';
import { logger } from '@/lib/logger';
import { childProcessEnv } from '@/lib/process/child-env';
import { getRepositories } from '@/lib/repositories/factory';
import {
  postArielSessionClosedAnnouncement,
  postArielTerminalOutputAnnouncement,
} from '@/lib/services/ariel-notifications';
import { TerminalScreen, type ScreenRendering } from './screen';
import { prepareShellInit } from './shell-init';
import type { PtySession, PtySessionMeta, WsServerMsg } from './types';
import type { TerminalSession } from '@/lib/schemas/terminal.types';
import { getErrorMessage } from '@/lib/error-utils';

const ptyLogger = logger.child({ module: 'pty-manager' });

const MAX_RING_BUFFER_SIZE = 256 * 1024; // 256 KB

// Ariel periodic-summary tuning.
// Idle: flush after this much quiet time since the last chunk arrived.
// Max-age: flush regardless of activity if the buffer is at least this old —
// guards against a steady drip of output (e.g. a long build) that would
// otherwise never satisfy the idle condition.
const ARIEL_FLUSH_IDLE_MS = 30_000;
const ARIEL_FLUSH_MAX_AGE_MS = 120_000;

// `terminate` sends SIGHUP (an interactive bash ignores SIGTERM), then SIGKILL
// if the process is still running after this long.
const TERMINATE_KILL_GRACE_MS = 3_000;

// How long a lock waits for its terminals to end: the SIGHUP grace, then time
// for a killed shell's last summary and exit state to be written.
const SUSPEND_CLOSE_TIMEOUT_MS = TERMINATE_KILL_GRACE_MS + 2_000;

type SpawnOptions = {
  chatId: string;
  label?: string;
  shell?: string;
  cwd?: string;
  cols?: number;
  rows?: number;
  env?: Record<string, string>;
};

class PtyManager {
  private sessions = new Map<string, PtySession>();
  /** Windows only: the shells already told to end ({@link signalShell}). */
  private endedOnWindows = new WeakSet<IPty>();
  /** Spawns under way, not yet in `sessions`. */
  private pendingSpawns = new Set<Promise<PtySessionMeta>>();
  /**
   * Held for a lock, from the moment it begins ({@link suspend}) until the
   * unlock ({@link resume}). Everything that reaches a shell, by socket or by
   * HTTP, checks it: nothing opens and nothing is typed.
   */
  private suspended = false;

  /** Tell a session's sockets that its shell has ended, and close them. */
  private endSubscribers(session: PtySession, code: number, signal: string | null): void {
    const msg: WsServerMsg = { type: 'exit', code, signal };
    session.subscribers.forEach((ws) => {
      try {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify(msg));
          ws.close(1000, 'Session exited');
        }
      } catch (closeErr) {
        ptyLogger.debug('[PTY] Failed to close subscriber socket', {
          sessionId: session.meta.id,
          error: getErrorMessage(closeErr),
        });
      }
    });
    session.subscribers.clear();
  }

  /**
   * Flush a summary of the session's recent output to the chat.
   *
   * Clears both timers and, when output has arrived since the last flush,
   * asks the session's screen model what to post (`TerminalScreen.takeSummary`):
   * a snapshot of the screen while a full-screen program owns the terminal,
   * otherwise the lines written since the last summary. Flushes are chained
   * per session, so they post in order and the returned promise settles after
   * this one has landed.
   *
   * Errors are swallowed — terminal I/O must not fail because chat persistence
   * had a hiccup.
   */
  private flushArielBuffer(session: PtySession, reason: 'idle' | 'max-age' | 'session-closed'): Promise<void> {
    if (session.arielIdleTimer) {
      clearTimeout(session.arielIdleTimer);
      session.arielIdleTimer = null;
    }
    if (session.arielMaxAgeTimer) {
      clearTimeout(session.arielMaxAgeTimer);
      session.arielMaxAgeTimer = null;
    }

    if (!session.arielPending) return session.arielFlush;
    session.arielPending = false;

    session.arielFlush = session.arielFlush.then(() => this.postArielSummary(session, reason));
    return session.arielFlush;
  }

  private async postArielSummary(session: PtySession, reason: 'idle' | 'max-age' | 'session-closed'): Promise<void> {
    let summary;
    try {
      summary = await session.screen.takeSummary();
    } catch (err) {
      ptyLogger.warn('[PTY] Failed to render terminal summary', {
        sessionId: session.meta.id,
        reason,
        error: getErrorMessage(err),
      });
      return;
    }
    ptyLogger.debug('[PTY] Ariel summary taken', {
      sessionId: session.meta.id,
      reason,
      kind: summary?.kind ?? null,
      chars: summary?.text.length ?? 0,
    });
    if (!summary) return;

    await postArielTerminalOutputAnnouncement({
      chatId: session.meta.chatId,
      sessionId: session.meta.id,
      cleanedOutput: summary.text,
      kind: summary.kind,
      reason,
    })
      .then((posted) => {
        // Only nudge the client if the writer actually wrote something —
        // empty/whitespace flushes return null and there's nothing new to
        // refresh.
        if (!posted) return;
        const msg: WsServerMsg = {
          type: 'chat-update',
          chatId: session.meta.chatId,
          reason: 'ariel-terminal-output',
        };
        const payload = JSON.stringify(msg);
        session.subscribers.forEach((ws) => {
          try {
            if (ws.readyState === 1) {
              ws.send(payload);
            }
          } catch (sendErr) {
            ptyLogger.debug('[PTY] Failed to broadcast chat-update', {
              sessionId: session.meta.id,
              error: getErrorMessage(sendErr),
            });
          }
        });
      })
      .catch((err: Error) => {
        ptyLogger.warn('[PTY] Failed to post Ariel terminal-output announcement', {
          sessionId: session.meta.id,
          reason,
          error: err.message,
        });
      });
  }

  private scheduleArielFlush(session: PtySession): void {
    if (session.arielIdleTimer) {
      clearTimeout(session.arielIdleTimer);
    }
    session.arielIdleTimer = setTimeout(() => {
      session.arielIdleTimer = null;
      this.flushArielBuffer(session, 'idle');
    }, ARIEL_FLUSH_IDLE_MS);

    if (!session.arielMaxAgeTimer) {
      session.arielMaxAgeTimer = setTimeout(() => {
        session.arielMaxAgeTimer = null;
        this.flushArielBuffer(session, 'max-age');
      }, ARIEL_FLUSH_MAX_AGE_MS);
    }
  }

  async spawn(opts: SpawnOptions): Promise<PtySessionMeta> {
    const run = this.startSession(opts);
    this.pendingSpawns.add(run);
    try {
      return await run;
    } finally {
      this.pendingSpawns.delete(run);
    }
  }

  private async startSession(opts: SpawnOptions): Promise<PtySessionMeta> {
    // Lazy import of node-pty at spawn time (not module load)
    let ptySpawn: any;
    try {
      const ptyModule = await import('node-pty');
      ptySpawn = ptyModule.spawn;
    } catch (importErr) {
      ptyLogger.error('[PTY] Failed to import node-pty', {
        error: getErrorMessage(importErr),
      });
      throw new Error('node-pty module not available');
    }

    if (this.suspended) {
      ptyLogger.debug('[PTY] Spawn refused: the instance is locked or locking', { chatId: opts.chatId });
      throw new Error('Terminals cannot be opened while Quilltap is locked');
    }

    const id = randomUUID();
    const now = new Date().toISOString();

    const shell =
      opts.shell ||
      (process.platform === 'win32'
        ? process.env.COMSPEC ?? 'powershell.exe'
        : process.env.SHELL ?? '/bin/bash');

    // The default folder is the instance's own `terminals/`, not `files/`:
    // anything loose in `files/` is a stray the Files page offers to discard (#664).
    const cwd = opts.cwd || getTerminalsDir();
    if (!opts.cwd) {
      try {
        mkdirSync(cwd, { recursive: true });
        ptyLogger.debug('[PTY] Using the default terminal folder', { cwd });
      } catch (dirErr) {
        ptyLogger.warn('[PTY] Failed to create the default terminal folder', {
          cwd,
          error: getErrorMessage(dirErr),
        });
      }
    }
    const cols = opts.cols ?? 80;
    const rows = opts.rows ?? 24;
    // Every terminal carries QUILLTAP_DATA_DIR for the current instance (set authoritatively,
    // after any caller-provided env) so the in-shell `quilltap` CLI targets the same instance
    // the server is using — e.g. /app/quilltap under Docker.
    const dataDir = getBaseDataDir();
    // The server's environment less its secrets (`childProcessEnv`): a shell
    // never holds the database key.
    const env = childProcessEnv({
      ...(opts.env ?? {}),
      QUILLTAP_DATA_DIR: dataDir,
    });

    // Transcripts live under logs/, not files/, so the user-content file watcher doesn't try
    // to index them. The general log rotator only touches combined.log/error.log by name, so
    // per-session transcripts here are safe from auto-rotation.
    const transcriptsDir = `${getLogsDir()}/terminals`;
    const transcriptPath = `${transcriptsDir}/${id}.log`;

    // Per-session shell bootstrap: QUILLTAP_DATA_DIR (above), a version-matched `quilltap`
    // alias, and (bash) completions + a cwd-aware prompt. Failures degrade gracefully to a
    // plain shell; init artifacts are removed by `cleanupInit` on exit.
    const shellInit = prepareShellInit({ shell, sessionId: id, dir: transcriptsDir, dataDir });
    Object.assign(env, shellInit.envOverrides);
    const shellArgs = shellInit.args;
    ptyLogger.debug('[PTY] Shell bootstrap prepared', {
      sessionId: id,
      shell,
      dataDir,
      shellArgs,
      envOverrideKeys: Object.keys(shellInit.envOverrides),
    });

    let transcriptStream: any = null;
    let pty: IPty | undefined;
    let ringBuffer = '';

    try {
      // Ensure transcript directory exists
      try {
        mkdirSync(transcriptsDir, { recursive: true });
      } catch (dirErr) {
        ptyLogger.warn('[PTY] Failed to create transcript directory', {
          transcriptsDir,
          error: getErrorMessage(dirErr),
        });
      }

      // Open transcript file
      try {
        const stream = createWriteStream(transcriptPath, { flags: 'a' });
        transcriptStream = stream;
        // The file is opened, and every write lands, after these calls have
        // returned, so a failure (a full disk, a folder that cannot be
        // written) arrives here and not in the `catch`. It costs the
        // transcript from here on; the terminal goes on without it.
        stream.on('error', (streamErr) => {
          if (transcriptStream !== stream) return;
          transcriptStream = null;
          ptyLogger.warn('[PTY] The transcript cannot be written; the terminal goes on without it', {
            sessionId: id,
            transcriptPath,
            error: getErrorMessage(streamErr),
          });
        });
      } catch (streamErr) {
        ptyLogger.warn('[PTY] Failed to open transcript stream', {
          transcriptPath,
          error: getErrorMessage(streamErr),
        });
        transcriptStream = null;
      }

      // Spawn PTY (throws on failure; caught by outer try/catch)
      pty = ptySpawn(shell, shellArgs, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env,
      });
      const ptyHandle = pty!;

      const meta: PtySessionMeta = {
        id,
        chatId: opts.chatId,
        label: opts.label ?? null,
        shell,
        cwd,
        startedAt: now,
        exitedAt: null,
        exitCode: null,
        transcriptPath: transcriptStream ? transcriptPath : null,
        cols,
        rows,
      };

      let markClosed!: () => void;
      const closed = new Promise<void>((resolve) => { markClosed = resolve; });

      const session: PtySession = {
        pty: ptyHandle,
        meta,
        ringBuffer,
        subscribers: new Set(),
        transcriptStream,
        screen: new TerminalScreen(cols, rows),
        arielPending: false,
        arielFlush: Promise.resolve(),
        arielIdleTimer: null,
        arielMaxAgeTimer: null,
        closed,
        cleanupInit: shellInit.cleanup ?? null,
      };

      // Wire data handler
      try {
        ptyHandle.onData((data: string) => {
          ringBuffer = (ringBuffer + data).slice(
            Math.max(0, (ringBuffer + data).length - MAX_RING_BUFFER_SIZE)
          );
          session.ringBuffer = ringBuffer;

          session.screen.write(data);
          session.arielPending = true;
          this.scheduleArielFlush(session);

          if (transcriptStream && (transcriptStream as any).writable !== false) {
            try {
              transcriptStream.write(data);
            } catch (writeErr) {
              ptyLogger.warn('[PTY] Transcript write failed', {
                sessionId: id,
                error: getErrorMessage(writeErr),
              });
            }
          }

          const msg: WsServerMsg = { type: 'output', data };
          session.subscribers.forEach((ws) => {
            try {
              if (ws.readyState === 1) {
                ws.send(JSON.stringify(msg));
              }
            } catch (sendErr) {
              ptyLogger.debug('[PTY] Failed to send output to subscriber', {
                sessionId: id,
                error: getErrorMessage(sendErr),
              });
            }
          });
        });
      } catch (handlerErr) {
        ptyLogger.error('[PTY] Failed to wire onData handler', {
          sessionId: id,
          error: getErrorMessage(handlerErr),
        });
      }

      // Wire exit handler
      try {
        ptyHandle.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
          session.meta.exitedAt = new Date().toISOString();
          session.meta.exitCode = exitCode;

          // Drain any remaining output so trailing bytes (and the final
          // prompt right before exit) make it into the chat before the
          // session-closed announcement lands; the screen model goes after.
          const finalFlush = this.flushArielBuffer(session, 'session-closed');

          this.endSubscribers(session, exitCode, signal ? String(signal) : null);

          if (transcriptStream && (transcriptStream as any).writable !== false) {
            try {
              transcriptStream.end();
            } catch (endErr) {
              ptyLogger.warn('[PTY] Failed to close transcript stream', {
                sessionId: id,
                error: getErrorMessage(endErr),
              });
            }
          }

          // Remove per-session shell-init artifacts (bash rcfile / zsh ZDOTDIR).
          if (session.cleanupInit) {
            try {
              session.cleanupInit();
              ptyLogger.debug('[PTY] Cleaned up shell-init artifacts', { sessionId: id });
            } catch (cleanupErr) {
              ptyLogger.debug('[PTY] Failed to clean up shell-init artifacts', {
                sessionId: id,
                error: getErrorMessage(cleanupErr),
              });
            }
          }

          const repos = getRepositories();
          // Geometry is stored at spawn and again here, at its final value, so
          // `terminal_read` can replay the transcript of an exited session at
          // the size it was drawn for. (A session orphaned by a restart keeps
          // its spawn-time geometry.)
          const exitStored = repos.terminalSessions.update(id, {
            exitedAt: session.meta.exitedAt,
            exitCode: session.meta.exitCode,
            cols: session.meta.cols,
            rows: session.meta.rows,
          })
            .catch((err: Error) => {
              ptyLogger.error('[PTY] Failed to persist exit state', {
                sessionId: id,
                error: err.message,
              });
            });

          const announced = finalFlush
            .then(() =>
              postArielSessionClosedAnnouncement({
                chatId: session.meta.chatId,
                sessionId: id,
                exitCode,
              }),
            )
            .catch((err: Error) => {
              ptyLogger.warn('[PTY] Failed to post close announcement', {
                sessionId: id,
                error: err.message,
              });
            })
            .finally(() => session.screen.dispose());

          void Promise.allSettled([exitStored, announced]).then(markClosed);

          ptyLogger.info('[PTY] Session exited', {
            sessionId: id,
            exitCode,
            signal,
          });
        });
      } catch (handlerErr) {
        ptyLogger.error('[PTY] Failed to wire onExit handler', {
          sessionId: id,
          error: getErrorMessage(handlerErr),
        });
      }

      // Persist to database. BaseRepository.create takes data minus id/createdAt/updatedAt
      // and stamps them itself; we pass our pre-generated id via options to keep PtyManager's
      // in-memory map and the DB row in sync.
      try {
        const repos = getRepositories();
        const { id: metaId, ...createData } = meta;
        await repos.terminalSessions.create(createData, { id: metaId });
      } catch (dbErr) {
        ptyLogger.error('[PTY] Failed to persist session to database', {
          sessionId: id,
          error: getErrorMessage(dbErr),
        });
        throw dbErr;
      }

      this.sessions.set(id, session);
      if (this.suspended) {
        // A lock began while the row was being written; it waits for this spawn.
        ptyLogger.debug('[PTY] Ending a session that opened as the instance locked', { sessionId: id });
        this.terminate(id);
      }

      ptyLogger.info('[PTY] Session spawned', {
        sessionId: id,
        chatId: opts.chatId,
        shell,
        cwd,
        cols,
        rows,
      });

      return meta;
    } catch (error) {
      ptyLogger.error('[PTY] Failed to spawn session', {
        chatId: opts.chatId,
        shell,
        cwd,
        error: getErrorMessage(error),
      });

      if (pty) {
        try {
          pty.kill();
        } catch {
          // Ignore cleanup errors
        }
      }
      if (transcriptStream && (transcriptStream as any).writable !== false) {
        try {
          transcriptStream.end();
        } catch {
          // Ignore cleanup errors
        }
      }
      // The onExit handler never runs when spawning itself fails, so drop the init artifact here.
      if (shellInit.cleanup) {
        try {
          shellInit.cleanup();
        } catch {
          // Ignore cleanup errors
        }
      }

      throw error;
    }
  }

  get(id: string): PtySession | undefined {
    return this.sessions.get(id);
  }

  list(): PtySessionMeta[] {
    return Array.from(this.sessions.values()).map((session) => session.meta);
  }

  /**
   * Send a shell a signal: the one place that does. May throw.
   *
   * Windows has no signals, and node-pty throws for any it is given there,
   * from here or later from its own socket handler, where nothing can catch
   * it. What it has is `kill()` with no argument, which ends the shell and
   * what runs in it outright, and once is enough. An interrupt is not an end:
   * it is typed, as Ctrl-C is.
   */
  private signalShell(pty: IPty, signal: NodeJS.Signals): void {
    if (process.platform !== 'win32') {
      pty.kill(signal);
      return;
    }
    if (signal === 'SIGINT') {
      pty.write('\x03');
      return;
    }
    if (this.endedOnWindows.has(pty)) {
      ptyLogger.debug('[PTY] Shell already told to end', { signal });
      return;
    }
    this.endedOnWindows.add(pty);
    pty.kill();
  }

  kill(id: string, signal: NodeJS.Signals = 'SIGTERM'): void {
    const session = this.sessions.get(id);
    if (!session) {
      ptyLogger.debug('[PTY] Kill requested for unknown session', { sessionId: id });
      return;
    }

    try {
      this.signalShell(session.pty, signal);
      ptyLogger.debug('[PTY] Kill signal sent', { sessionId: id, signal });
    } catch (err) {
      ptyLogger.warn('[PTY] Failed to send kill signal', {
        sessionId: id,
        signal,
        error: getErrorMessage(err),
      });
    }
  }

  subscribe(id: string, ws: WebSocket): boolean {
    if (this.suspended) {
      ptyLogger.debug('[PTY] Subscribe refused: the instance is locked or locking', { sessionId: id });
      return false;
    }

    const session = this.sessions.get(id);
    if (!session) {
      ptyLogger.debug('[PTY] Subscribe to unknown session', { sessionId: id });
      return false;
    }

    if (session.meta.exitedAt !== null) {
      ptyLogger.debug('[PTY] Subscribe to exited session', { sessionId: id });
      return false;
    }

    session.subscribers.add(ws);

    try {
      const ringBufferMsg: WsServerMsg = { type: 'output', data: session.ringBuffer };
      ws.send(JSON.stringify(ringBufferMsg));

      const metaMsg: WsServerMsg = { type: 'meta', meta: session.meta };
      ws.send(JSON.stringify(metaMsg));

      ptyLogger.debug('[PTY] Subscriber added', {
        sessionId: id,
        subscriberCount: session.subscribers.size,
      });
    } catch (err) {
      ptyLogger.warn('[PTY] Failed to send initial messages to subscriber', {
        sessionId: id,
        error: getErrorMessage(err),
      });
      session.subscribers.delete(ws);
      return false;
    }

    return true;
  }

  unsubscribe(id: string, ws: WebSocket): void {
    const session = this.sessions.get(id);
    if (!session) return;

    session.subscribers.delete(ws);

    ptyLogger.debug('[PTY] Subscriber removed', {
      sessionId: id,
      subscriberCount: session.subscribers.size,
    });

    if (session.meta.exitedAt !== null && session.subscribers.size === 0) {
      this.sessions.delete(id);
      ptyLogger.debug('[PTY] Exited session cleaned up', { sessionId: id });
    }
  }

  write(id: string, data: string): boolean {
    if (this.suspended) {
      ptyLogger.debug('[PTY] Write refused: the instance is locked or locking', { sessionId: id });
      return false;
    }

    const session = this.sessions.get(id);
    if (!session) {
      ptyLogger.debug('[PTY] Write to unknown session', { sessionId: id });
      return false;
    }

    try {
      session.pty.write(data);
      return true;
    } catch (err) {
      ptyLogger.warn('[PTY] Failed to write to PTY', {
        sessionId: id,
        error: getErrorMessage(err),
      });
      return false;
    }
  }

  resize(id: string, cols: number, rows: number): void {
    if (this.suspended) {
      ptyLogger.debug('[PTY] Resize refused: the instance is locked or locking', { sessionId: id });
      return;
    }

    const session = this.sessions.get(id);
    if (!session) {
      ptyLogger.debug('[PTY] Resize unknown session', { sessionId: id });
      return;
    }

    try {
      session.pty.resize(cols, rows);
      session.screen.resize(cols, rows);
      session.meta.cols = cols;
      session.meta.rows = rows;
      ptyLogger.debug('[PTY] Resized', { sessionId: id, cols, rows });
    } catch (err) {
      ptyLogger.warn('[PTY] Failed to resize PTY', {
        sessionId: id,
        cols,
        rows,
        error: getErrorMessage(err),
      });
    }
  }

  /**
   * Render a live session's screen through its emulator: the full-screen
   * program's current screen, or the shell's scrollback. Null for an unknown
   * session.
   */
  async renderScreen(id: string): Promise<ScreenRendering | null> {
    const session = this.sessions.get(id);
    if (!session) return null;
    return session.screen.render();
  }

  getRingBuffer(id: string): string | null {
    const session = this.sessions.get(id);
    if (!session) return null;
    return session.ringBuffer;
  }

  /**
   * End a session the way closing a terminal window does: SIGHUP, which an
   * interactive shell honours and passes on to its jobs (it ignores SIGTERM),
   * then SIGKILL if the process has not exited after `graceMs`. The session's
   * own onExit handler does the rest (transcript close, exit state, Ariel's
   * announcement). On Windows the first step ends it outright
   * ({@link signalShell}).
   */
  terminate(id: string, graceMs: number = TERMINATE_KILL_GRACE_MS): void {
    const session = this.sessions.get(id);
    if (!session) {
      ptyLogger.debug('[PTY] Terminate requested for unknown session', { sessionId: id });
      return;
    }

    this.kill(id, 'SIGHUP');

    const escalate = setTimeout(() => {
      if (session.meta.exitedAt !== null) return;
      ptyLogger.warn('[PTY] Session ignored SIGHUP; sending SIGKILL', { sessionId: id, graceMs });
      try {
        this.signalShell(session.pty, 'SIGKILL');
      } catch (err) {
        ptyLogger.warn('[PTY] Failed to send SIGKILL', {
          sessionId: id,
          error: getErrorMessage(err),
        });
      }
    }, graceMs);
    escalate.unref?.();
  }

  /**
   * Terminate every live session belonging to a chat that has been deleted,
   * and drop them from the map (their sockets are closed by onExit, so nothing
   * would unsubscribe them). Called by `ChatsRepository.delete` after the row
   * is gone, so the exit handlers' announcements and exit-state writes find no
   * chat and no row, and skip. The transcripts are left for the maintenance
   * tick's orphan sweep.
   */
  disposeChatSessions(chatId: string): number {
    const count = this.disposeSessions((session) => session.meta.chatId === chatId);
    if (count > 0) {
      ptyLogger.info('[PTY] Terminated sessions of deleted chat', { chatId, count });
    } else {
      ptyLogger.debug('[PTY] No live sessions for deleted chat', { chatId });
    }
    return count;
  }

  /**
   * Terminate every live session and drop them from the map: a wipe is about
   * to delete every chat. Unlike {@link suspend} it neither waits for the
   * shells nor refuses new ones. Answers how many there were.
   */
  disposeAllSessions(): number {
    const count = this.disposeSessions(() => true);
    if (count > 0) ptyLogger.info('[PTY] Terminated every session for a wipe', { count });
    return count;
  }

  private disposeSessions(which: (session: PtySession) => boolean): number {
    const sessionIds = Array.from(this.sessions.entries())
      .filter(([, session]) => which(session))
      .map(([id]) => id);
    for (const id of sessionIds) {
      this.terminate(id);
      this.sessions.delete(id);
    }
    return sessionIds.length;
  }

  /**
   * End every terminal for a lock, and hold new ones off until {@link resume}.
   *
   * Call it BEFORE the databases are suspended: a shell's exit writes its last
   * summary, its exit state and Ariel's announcement. From the first moment
   * nothing typed reaches a shell and nothing opens. Resolves once every shell
   * has exited and its writes have landed, or after `timeoutMs`, when whatever
   * is left is killed outright and its sockets are closed regardless.
   */
  async suspend(timeoutMs: number = SUSPEND_CLOSE_TIMEOUT_MS): Promise<void> {
    this.suspended = true;

    // An exited session leaves the map when its last socket closes, which can
    // be before its exit is written, so keep hold of each one from here.
    const ending = new Set(this.sessions.values());
    ptyLogger.info('[PTY] Ending every terminal for a lock', {
      sessions: ending.size,
      pendingSpawns: this.pendingSpawns.size,
    });
    for (const session of ending) {
      if (session.meta.exitedAt === null) this.terminate(session.meta.id);
    }

    const allClosed = (async () => {
      // A spawn under way ends its own session when it sees the hold.
      await Promise.allSettled([...this.pendingSpawns]);
      for (const session of this.sessions.values()) ending.add(session);
      await Promise.all([...ending].map((session) => session.closed));
    })();

    let timer: ReturnType<typeof setTimeout> | null = null;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      timer.unref?.();
    });
    const outcome = await Promise.race([allClosed.then(() => 'closed' as const), timedOut]);
    if (timer) clearTimeout(timer);

    if (outcome === 'timeout') {
      ptyLogger.warn('[PTY] Not every terminal had ended when the lock stopped waiting', { timeoutMs });
    }
    for (const session of ending) {
      if (session.meta.exitedAt === null) {
        this.kill(session.meta.id, 'SIGKILL');
        this.endSubscribers(session, -1, null);
      }
      this.sessions.delete(session.meta.id);
    }
    ptyLogger.debug('[PTY] Terminals ended for a lock', { sessions: ending.size, outcome });
  }

  /** End a {@link suspend}: terminals may be opened again. A no-op when none was in force. */
  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    ptyLogger.debug('[PTY] Terminals may be opened again after an unlock');
  }
}

// Pin the singleton on globalThis so a second copy of this module (the
// development server re-runs a changed one) sees the same in-memory session
// map. Without this, a session spawned via the API route is invisible to the
// WebSocket upgrade handler and every connect reports session_not_found.
const globalForPty = globalThis as unknown as { __quilltapPtyManager?: PtyManager };
export const ptyManager = globalForPty.__quilltapPtyManager ?? (globalForPty.__quilltapPtyManager = new PtyManager());
