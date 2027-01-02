/**
 * Health check endpoint for monitoring
 * Checks connectivity for JSON store and file storage, and reports any
 * damaged table found by the boot-time structural check (bug 176)
 * Returns 200 OK if start-up has finished and everything is healthy; 423 while
 * locked; 409 for an instance-lock conflict, a version block or a file of the
 * instance that is missing or empty; 503 otherwise
 * (start-up running, or run again after an unlock; start-up failed; a check
 * degraded or unhealthy)
 *
 * IMPORTANT: This route uses dynamic imports for database and file storage
 * modules to avoid crashing the route handler if native modules (e.g.,
 * better-sqlite3) fail to load. This ensures the health endpoint always
 * returns valid JSON, even during startup or when modules are unavailable.
 */

import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage, withoutDiskPaths } from '@/lib/public-error-text';

type HealthStatus = 'healthy' | 'degraded' | 'unhealthy';

interface ServiceHealth {
  status: HealthStatus;
  message: string;
  latencyMs?: number;
  mode?: string;
}

interface HealthResponse {
  status: HealthStatus;
  timestamp: string;
  uptime: number;
  environment: string | undefined;
  services: {
    json?: ServiceHealth;
    fileStorage?: ServiceHealth;
    structure?: ServiceHealth & { problems?: string[] };
  };
}

/**
 * Check JSON store health (uses dynamic import to avoid crashing on native module issues)
 */
async function checkJsonStoreHealth(
  services: HealthResponse['services'],
  serviceStatuses: HealthStatus[]
): Promise<void> {

  try {
    const { getRepositories } = await import('@/lib/repositories/factory');
    const repos = getRepositories();
    // The strict read: `getCurrentUser()` and `count()` answer null and 0 when
    // the database fails, which reads as healthy (#921).
    await repos.users.countOrThrow();

    services.json = {
      status: 'healthy',
      message: 'JSON store is operational',
    };
    serviceStatuses.push('healthy');

  } catch (error) {
    const errorMessage = getErrorMessage(error);
    services.json = {
      status: 'unhealthy',
      message: `JSON store check failed: ${publicErrorMessage(error)}`,
    };
    serviceStatuses.push('unhealthy');
    try {
      const { logger } = await import('@/lib/logger');
      logger.child({ module: 'health' }).warn('JSON store health check failed', { error: errorMessage });
    } catch { /* logger unavailable */ }
  }
}

/**
 * Check file storage health (uses dynamic import to avoid crashing on native module issues)
 */
async function checkFileStorageHealth(
  services: HealthResponse['services'],
  serviceStatuses: HealthStatus[]
): Promise<void> {

  try {
    const { fileStorageManager } = await import('@/lib/file-storage/manager');
    if (!fileStorageManager.isInitialized()) {
      await fileStorageManager.initialize();
    }

    services.fileStorage = {
      status: 'healthy',
      message: 'Local file storage operational',
      mode: 'local',
    };
    serviceStatuses.push('healthy');

  } catch (error) {
    const errorMessage = getErrorMessage(error);
    services.fileStorage = {
      status: 'unhealthy',
      message: `File storage health check error: ${publicErrorMessage(error)}`,
    };
    serviceStatuses.push('unhealthy');
    try {
      const { logger } = await import('@/lib/logger');
      logger.child({ module: 'health' }).error('File storage health check error', { error: errorMessage });
    } catch { /* logger unavailable */ }
  }
}

/**
 * Report the boot-time structural check (`lib/startup/verify-structural-tables.ts`).
 * A damaged table is degraded, not unhealthy: the server runs, but reads
 * through that table answer empty until it is repaired.
 */
async function checkStructuralHealth(
  services: HealthResponse['services'],
  serviceStatuses: HealthStatus[]
): Promise<void> {
  try {
    const { startupState } = await import('@/lib/startup/startup-state');
    const problems = startupState.getStructuralProblems();
    if (problems.length === 0) {
      services.structure = {
        status: 'healthy',
        message: 'All structural tables verified',
      };
      serviceStatuses.push('healthy');
      return;
    }
    services.structure = {
      status: 'degraded',
      message: `${problems.length} damaged table${problems.length === 1 ? '' : 's'}; reads through ${problems.length === 1 ? 'it' : 'them'} answer empty`,
      problems,
    };
    serviceStatuses.push('degraded');
  } catch (error) {
    try {
      const { logger } = await import('@/lib/logger');
      logger.child({ module: 'health' }).warn('Structural health check unavailable', { error: getErrorMessage(error) });
    } catch { /* logger unavailable */ }
  }
}

/**
 * Determine overall health status from service statuses
 */
function getOverallStatus(serviceStatuses: HealthStatus[]): HealthStatus {
  if (serviceStatuses.includes('unhealthy')) {
    return 'unhealthy';
  }
  if (serviceStatuses.includes('degraded')) {
    return 'degraded';
  }
  return 'healthy';
}

/**
 * Get HTTP status code based on overall health status
 */
function getStatusCode(status: HealthStatus): number {
  return status === 'healthy' ? 200 : 503;
}

/** The 409 of a start-up that stopped for good. Its details name places on disk, so its words may too. */
function stoppedResponse(
  status: 'lock-conflict' | 'version-blocked' | 'file-unavailable',
  details: Record<string, unknown>,
  stop: { errorMessage: string | null } | null,
): Response {
  return Response.json({
    status,
    ...details,
    startupPhase: 'failed',
    ...(stop?.errorMessage ? { errorMessage: stop.errorMessage } : {}),
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  }, { status: 409 });
}

export async function GET() {
  const startTime = Date.now();

  // Locked mode: return 423 without touching the database
  try {
    const { startupState } = await import('@/lib/startup/startup-state');
    if (startupState.isLockedMode()) {
      return Response.json({
        status: 'locked',
        dbKeyState: startupState.getPepperState(),
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
      }, { status: 423 });
    }

    // A start-up that stopped for one of these: each with its own details, and
    // with the phase and the reason in words, as the 503 of a failed one has them.
    const lockConflict = startupState.getInstanceLockConflict();
    if (lockConflict) return stoppedResponse('lock-conflict', { lockConflict }, startupState.getStartupStop());

    // Running an older version against a newer database
    const versionBlock = startupState.getVersionGuardBlock();
    if (versionBlock) return stoppedResponse('version-blocked', { versionBlock }, startupState.getStartupStop());

    // A file the instance cannot start without
    const fileProblem = startupState.getFileProblem();
    if (fileProblem) return stoppedResponse('file-unavailable', { fileProblem }, startupState.getStartupStop());

    // Until start-up has finished, return a minimal response so the health
    // checker gets valid JSON. `isReady()` rather than a list of phases: it
    // also covers `failed`, and the time after an unlock, when the phase stays
    // `locked` until the migrations begin (#921). It stays true when a running
    // instance locks itself and is unlocked again.
    if (!startupState.isReady()) {
      const phase = startupState.getPhase();
      const stop = startupState.getStartupStop();
      try {
        const { logger } = await import('@/lib/logger');
        logger.child({ module: 'health' }).debug('Health check: start-up has not finished', {
          phase,
          stopReason: stop?.reason ?? null,
        });
      } catch { /* logger unavailable */ }
      return Response.json({
        status: 'unhealthy',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        environment: process.env.NODE_ENV,
        services: {},
        startupPhase: phase,
        ...(stop?.errorMessage ? { errorMessage: withoutDiskPaths(stop.errorMessage) } : {}),
      }, { status: 503 });
    }
  } catch {
    // startupState not yet initialized — return minimal response
    return Response.json({
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      environment: process.env.NODE_ENV,
      services: {},
      startupPhase: 'initializing',
    }, { status: 503 });
  }

  try {
    const timestamp = new Date().toISOString();
    const uptime = process.uptime();
    const environment = process.env.NODE_ENV;

    const services: HealthResponse['services'] = {};
    const serviceStatuses: HealthStatus[] = [];

    // Check JSON store (always available as fallback)
    await checkJsonStoreHealth(services, serviceStatuses);

    // Check file storage
    await checkFileStorageHealth(services, serviceStatuses);

    // Report the boot-time structural table check
    await checkStructuralHealth(services, serviceStatuses);

    // Determine overall status
    const overallStatus = getOverallStatus(serviceStatuses);
    const statusCode = getStatusCode(overallStatus);

    const health: HealthResponse = {
      status: overallStatus,
      timestamp,
      uptime,
      environment,
      services,
    };

    return Response.json(health, { status: statusCode });
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    const checkDuration = Date.now() - startTime;

    const health: HealthResponse = {
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      environment: process.env.NODE_ENV,
      services: {
        json: {
          status: 'unhealthy',
          message: `Unexpected health check error: ${publicErrorMessage(error)}`,
        },
      },
    };

    try {
      const { logger } = await import('@/lib/logger');
      logger.child({ module: 'health' }).error('Health check failed with unexpected error', {
        error: errorMessage,
        durationMs: checkDuration,
      });
    } catch { /* logger unavailable */ }

    return Response.json(health, { status: 503 });
  }
}
