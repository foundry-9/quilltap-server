# Quilltap Logging System

This directory contains the transport abstraction layer for the Quilltap logging system.

## Overview

The logging system supports multiple output destinations (transports) and can be configured via environment variables to send logs to:
- Console (stdout/stderr)
- Files with automatic rotation
- Both console and files simultaneously
- Future: Remote logging services (CloudWatch, etc.)

## Architecture

```
┌─────────────────────────────────────┐
│         Quilltap Server             │
│                                     │
│  ┌──────────────────────────────┐  │
│  │    Logger (lib/logger.ts)    │  │
│  │  - error/warn/info/debug     │  │
│  │  - child loggers with ctx    │  │
│  └────────┬─────────────────────┘  │
│           │                         │
│           │ Transports:             │
│           ├─► Console (stdout)      │
│           ├─► File (rotating)       │
│           └─► (Future: CloudWatch)  │
└─────────────────────────────────────┘
```

## Usage

### Server-side (Node.js)

```typescript
import { logger } from '@/lib/logger';

// Basic logging
logger.info('User logged in', { userId: '123' });
logger.error('Database query failed', { query: 'SELECT...' }, error);

// Child loggers with context
const requestLogger = logger.child({ requestId: 'abc-123' });
requestLogger.info('Processing request'); // Automatically includes requestId
```

### Client-side (Browser)

For browser-side logging, use standard `console.log()`, `console.error()`, etc. These will appear in the browser's developer tools console.

## Configuration

Set these environment variables in your `.env` file:

```bash
# Log level: error, warn, info, debug
LOG_LEVEL="info"

# Output destination: console, file, both
LOG_OUTPUT="console"

# Directory for log files (when using file or both)
LOG_FILE_PATH="./logs"

# Max file size in bytes before rotation (default: 10MB)
LOG_FILE_MAX_SIZE="10485760"

# Max number of rotated backups per stem (default: 10 → .0.log through .9.log)
LOG_FILE_MAX_FILES="10"
```

## File Structure

```
lib/logging/
├── README.md              # This file
├── create-logger.ts       # createLogger / createServiceLogger / createPluginLogger
├── file-log-target.ts     # fileLogTarget: the log folder and size limits
├── level.ts               # LogLevel enum and LOG_LEVELS order (imports nothing)
└── transports/
    ├── base.ts           # LogTransport interface and LogData type
    ├── console.ts        # Console transport (stdout/stderr)
    ├── file.ts           # File transport with rotation
    ├── parent-channel.ts # Job-child transport: sends entries to the parent
    └── index.ts          # Export barrel
```

`LogLevel` lives in `level.ts` so the transports can name a level without
importing `lib/logger.ts`, which imports them. `lib/logger.ts` re-exports it;
code outside `lib/logging/` keeps importing `LogLevel` from `@/lib/logger`.

## Transports

### Console Transport

Outputs logs to stdout/stderr using the appropriate console method for each log level.

### File Transport

Writes logs to files with automatic rotation:
- **combined.log** - All log entries (active file)
- **error.log** - Error-level logs only (active file)
- Rotates when files exceed max size. Backups use the `<stem>.<N>.log`
  pattern, where `.0.log` is the newest backup and `.<maxFiles-1>.log` is
  the oldest. With the default `maxFiles=10`, the rotation produces
  `combined.0.log` through `combined.9.log` (same shape for `error`).
- On startup, sweeps the log directory for stray files in the combined/error
  family that don't match the active or rotated names — leftovers from older
  `<stem>.log.<N>` rotations, iCloud sync conflicts (`combined 2.log`,
  `combined.log.9 2`), and Finder duplicates (`combined(2).log`). Unrelated
  files (terminal transcripts, `quilltap-stdout/stderr.log`, `startup.log`,
  `embedded-server.log`, etc.) are never touched.
- Newline-delimited JSON format for easy parsing
- One transport per log directory per process: the logger gets it from
  `getFileTransport(dir, maxFileSize, maxFiles)`, a `processSingleton`, so
  every bundle copy of the module shares one byte counter (#475). Never
  construct a `FileTransport` for the live log directory directly.
- `fileLogTarget()` (`file-log-target.ts`) is the one reading of
  `LOG_FILE_PATH`, `LOG_FILE_MAX_SIZE` and `LOG_FILE_MAX_FILES`, shared by the
  main logger and the migration logger. They must agree, because the first
  caller's limits win. `./logs`, the default path, means "not set": the files
  go to the instance's `logs/`. The module must not import `lib/env` or
  `lib/logger`.
- Each file (`combined`, `error`) has one serial write queue, so lines keep
  their order and a burst cannot start several rotations. Before rotating,
  the queue checks the file's real size and appends instead if the line fits.
- The queue is asynchronous, so the last step before `process.exit`
  (`lib/process-lifecycle.ts`) is `flushFileTransportsSync()`, which writes
  every queued line synchronously. A new way out goes through that module, or
  its last lines are lost (#943). The key-mismatch exits in
  `lib/startup/dbkey.ts` and `lib/startup/pepper-vault.ts` do not go through
  it, so they call `flushFileTransportsSync()` themselves right before
  `process.exit(1)`.
  The flush does not rotate.
- The migration logger (`migrations/lib/logger.ts`: key provisioning, the
  encryption conversion, the migrations) runs before `lib/env` may load, so it
  is a separate logger, but it writes through the same transport with
  `appendSync()`. That puts the line on disk before it returns, past the
  queue, and answers false when it could not; the logger then prints the line
  to the console, whatever `LOG_OUTPUT` says. It does not rotate; the next
  queued line does (#1073).
- The background-job child builds no file transport: its only transport is
  the parent channel, and the parent writes its records. The migration logger
  prints to the console there.

## Adding New Transports

To add a new transport (e.g., CloudWatch, Sentry):

1. Create a new file in `lib/logging/transports/`
2. Implement the `LogTransport` interface:

```typescript
import { LogTransport, LogData } from './base';

export class CloudWatchTransport implements LogTransport {
  async write(logData: LogData): Promise<void> {
    // Send to CloudWatch
  }
}
```

3. Export from `index.ts`
4. Add to `initializeTransports()` in `lib/logger.ts`

## Log Format

All logs follow this structured format:

```typescript
{
  timestamp: string;        // ISO 8601
  level: LogLevel;          // error, warn, info, debug
  message: string;          // Log message
  context: {                // Additional context
    [key: string]: any;
  };
  error?: {                 // Optional error details
    name: string;
    message: string;
    stack?: string;
  };
}
```

## Best Practices

1. **Use appropriate log levels:**
   - `error` - Errors that need attention
   - `warn` - Warning conditions
   - `info` - Normal but significant events
   - `debug` - Detailed debug information

2. **Add context:**
   ```typescript
   logger.info('User action', { userId, action: 'login' });
   ```

3. **Use child loggers for request context:**
   ```typescript
   const reqLogger = logger.child({ requestId });
   ```

4. **Don't log sensitive data:**
   - Never log API keys, passwords, or tokens
   - Sanitize user data before logging

5. **Include error objects:**
   ```typescript
   logger.error('Operation failed', { operation: 'save' }, error);
   ```
