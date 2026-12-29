/**
 * The Almanack — Phase 1, the server itself.
 *
 * Quilltap is one Node process that answers the API and serves the pages, with
 * a forked child that runs the background jobs. This collector reports what a
 * bug report most often needs to know about that arrangement: the address the
 * server listens on (and so who can reach an instance that has no login),
 * whether the job child is up, how many browser tabs are connected, the
 * SQLite library the encrypted driver carries, and the longest time the one
 * thread was held.
 *
 * Each fact is read from the door that decided it (`resolveBindAddress`,
 * `resolveListeningPort`, `getProcessorStatus`, `realtimeListenerCount`,
 * `heldLoopRecord`), so the report cannot disagree with the running server.
 *
 * @module lib/tools/almanack/phase1-server
 */

import { logger } from '@/lib/logger';
import { resolveBindAddress } from '@/lib/net/bind-address';
import { resolveListeningPort } from '@/lib/database/backends/sqlite/instance-lock';
import { getProcessorStatus } from '@/lib/background-jobs/processor';
import { realtimeListenerCount } from '@/lib/realtime/bus';
import { heldLoopRecord } from '@/lib/process/event-loop-delay';
import { mainRow } from './db';
import type { ServerInfo } from './types';

const moduleLogger = logger.child({ module: 'almanack:server' });

/** A server about which nothing could be learned: the defaults of a fresh start. */
export function emptyServerInfo(): ServerInfo {
  return {
    bindAddress: '127.0.0.1',
    bindSource: 'default',
    loopbackOnly: true,
    port: null,
    jobChild: { running: false, crashed: false, inFlight: 0 },
    liveConnections: 0,
    sqliteVersion: null,
    heldLoop: { measured: false, longest: null, longestWait: null },
  };
}

/** Where the server listens, the state of its job child, and its SQLite library. */
export async function collectServerInfo(): Promise<ServerInfo> {
  moduleLogger.debug('Collecting server information');

  // The same call, on the same two variables, that `server/main.ts` makes
  // before it listens.
  const bind = resolveBindAddress({
    quilltapHost: process.env.QUILLTAP_HOST,
    hostname: process.env.HOSTNAME,
  });

  const processor = getProcessorStatus();

  const sqlite = await mainRow<{ version: string }>(
    `SELECT sqlite_version() AS version`,
    [],
    'server.sqliteVersion',
  );

  const info: ServerInfo = {
    bindAddress: bind.address,
    bindSource: bind.source,
    loopbackOnly: bind.loopback,
    port: resolveListeningPort() ?? null,
    jobChild: {
      running: processor.running,
      crashed: processor.childCrashed,
      inFlight: processor.inFlight,
    },
    liveConnections: realtimeListenerCount(),
    sqliteVersion: typeof sqlite?.version === 'string' ? sqlite.version : null,
    heldLoop: heldLoopRecord(),
  };

  moduleLogger.debug('Collected server information', {
    loopbackOnly: info.loopbackOnly,
    bindSource: info.bindSource,
    jobChildRunning: info.jobChild.running,
    liveConnections: info.liveConnections,
    longestHoldMs: info.heldLoop.longest?.heldMs ?? null,
    longestWaitMs: info.heldLoop.longestWait?.heldMs ?? null,
  });
  return info;
}
