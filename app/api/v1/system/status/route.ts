/**
 * Server Status API v1
 *
 * GET /api/v1/system/status - Which Quilltap this is, whether it is ready or
 * locked, and which instance-lock record it holds.
 *
 * **Unauthenticated and context-free.** It answers as soon as the HTTP server
 * listens, whatever the start-up phase, and while the database waits for its
 * passphrase: a client (the CLI) calls it to learn whether the server on a
 * port is the one holding an instance's lock. It compares `lock.pid` and
 * `lock.startedAt` with the lock file it read; both equal means this server
 * holds that lock, `lock: null` means no lock is held yet.
 *
 * The body is exactly these six keys. Nothing else goes in it: no path,
 * hostname, port, or job and migration counts.
 */

import { NextResponse } from 'next/server';
import packageJson from '@/package.json';
import { startupState } from '@/lib/startup/startup-state';
import { getInstanceLockOwnership } from '@/lib/database/backends/sqlite/instance-lock';
import { serverError } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { createContextFreeHandler } from '@/lib/api/middleware';

export const dynamic = 'force-dynamic';

/** The body of `GET /api/v1/system/status`. */
interface SystemStatusBody {
  service: 'quilltap';
  version: string;
  uptimeSeconds: number;
  ready: boolean;
  locked: boolean;
  lock: { pid: number; startedAt: string } | null;
}

export const GET = createContextFreeHandler(async () => {
  try {
    const body: SystemStatusBody = {
      service: 'quilltap',
      version: packageJson.version,
      uptimeSeconds: Math.floor(process.uptime()),
      ready: startupState.isReady(),
      locked: startupState.getPepperState() === 'needs-passphrase',
      lock: getInstanceLockOwnership(),
    };

    logger.debug('Server status served', {
      context: 'api.v1.system.status.GET',
      ready: body.ready,
      locked: body.locked,
      lockHeld: body.lock !== null,
    });

    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    logger.error(
      'Error getting server status',
      { context: 'api.v1.system.status.GET' },
      error instanceof Error ? error : new Error(String(error))
    );
    return serverError('Failed to get server status');
  }
});
