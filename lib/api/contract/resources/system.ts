/**
 * The `/api/v1/system` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import {
  ImageQuery,
  RestorePreviewSchema,
  RestoreSchema,
  ScopeQuery,
  SnapshotSchema,
  capabilitiesReportGetQuery,
  capabilitiesReportProgressQuery,
  exportEntitiesQuery,
  exportPreviewQuery,
  imageAestheticQuery,
  jobStatsQuery,
  listAgentRunsQuery,
  listDirectoriesQuery,
} from '../schemas/system';

export const system = defineResource({
  name: 'system',
  summary: 'The server itself: start-up, unlock, backup and restore, background jobs, plugins, export and import, and system tools',
  routes: {
    '/api/v1/system/api-schema': {
      GET: { default: read('Describe the whole API as JSON: every route, verb and action with its metadata and body and query schemas') },
    },
    '/api/v1/system/agent-runs': {
      GET: { default: read('List the stream-less tool loops running in one scope (a chat id or "workbench")', { query: listAgentRunsQuery }) },
    },
    '/api/v1/system/autonomous-rooms': {
      GET: { default: read('List every autonomous room with its run state, schedule and budgets', { response: 'AutonomousRoomListResponse' }) },
    },
    '/api/v1/system/backup': {
      POST: {
        default: write('Build a backup zip on disk and hold it 30 minutes for download'),
        actions: {
          snapshot: write('Copy the named database files, still encrypted, into a new folder under data/backups; the server answers nothing else while it copies one', {
            input: SnapshotSchema,
            response: 'DatabaseSnapshotResponse',
          }),
        },
      },
    },
    '/api/v1/system/backup/[id]': {
      GET: { default: read('Download a prepared backup zip; the held backup is released and its file removed after streaming', { returns: 'bytes' }) },
    },
    '/api/v1/system/conversation-summaries': {
      GET: { actions: { regenerate: read('Report whether a conversation-summary regeneration is in flight') } },
      POST: { actions: { regenerate: write('Enqueue a background job that re-mirrors every chat summary into its characters\' vaults') } },
    },
    '/api/v1/system/data-dir': {
      GET: { default: read('Describe the data directory: path, its source, platform, Docker and Electron shell facts') },
      POST: { actions: { open: read('Open the data directory in the host\'s file browser; refused under Docker') } },
    },
    '/api/v1/system/directories': {
      GET: { default: read('List the subdirectories of a server-side path (default: home, or the instance root in Docker)', { query: listDirectoriesQuery }) },
    },
    '/api/v1/system/dynamic-backgrounds': {
      GET: {
        default: read('Whether a page may have a dynamic background collage, and the URL of a fresh one', { query: ScopeQuery }),
        actions: { image: read('Draw the collage for a scope and seed as WebP; 404 when off or the pool is too small', { returns: 'bytes', query: ImageQuery }) },
      },
    },
    '/api/v1/system/home': {
      GET: { default: read('Get the home dashboard payload: greeting, last chat, recent chats, active projects, characters') },
    },
    '/api/v1/system/image-aesthetics': {
      GET: { default: read('Read the Quilltap General store\'s default Lantern or Aurora aesthetic file', { query: imageAestheticQuery }) },
      PUT: { default: write('Write the default Lantern or Aurora aesthetic file; empty content deletes it', { query: imageAestheticQuery }) },
    },
    '/api/v1/system/jobs': {
      GET: { default: read('Get background job queue statistics and the running (`activeByKind`) and failed (`failedByKind`) counts per activity kind, optionally with recent jobs and a chat\'s pending jobs', { query: jobStatsQuery }) },
      POST: { default: write('Start a background job of a listed type by hand (an operator tool), its payload checked by the type\'s schema; any other type is a 400 that names the list') },
    },
    '/api/v1/system/jobs/[id]': {
      GET: { default: read('Get one background job', { response: 'BackgroundJobResponse' }) },
      POST: {
        actions: {
          pause: write('Pause a pending or failed background job'),
          resume: write('Resume a paused background job and start the processor'),
        },
      },
      DELETE: { default: destructive('Delete a background job that is not processing') },
    },
    '/api/v1/system/migration-warnings': {
      GET: { default: read('List the start-up migration warnings not yet shown to the user') },
      POST: { default: write('Mark the start-up migration warnings as shown') },
    },
    '/api/v1/system/navigation': {
      GET: { default: read('List the navigation registry as ids, labels and hrefs, for the Electron shell\'s menu bar') },
    },
    '/api/v1/system/pepper-vault': {
      GET: { default: read('Answer 410 Gone: replaced by /api/v1/system/unlock') },
      POST: { default: read('Answer 410 Gone: replaced by /api/v1/system/unlock') },
    },
    '/api/v1/system/plugins': {
      GET: {
        actions: {
          state: read('Get the plugin system\'s initialization state without starting it'),
          upgrades: read('Get what the start-up plugin update check found'),
        },
      },
      POST: {
        actions: {
          initialize: write('Load the plugins (themes only until the instance is unlocked and migrated); safe to repeat'),
          'mark-upgrades-notified': write('Mark the plugin update notice as shown'),
        },
      },
    },
    '/api/v1/system/restore': {
      POST: {
        default: destructive('Restore an uploaded backup, replacing this instance\'s data (409 when a newer Quilltap made the backup) or as a new account; removes the upload once it succeeds', { input: RestoreSchema }),
        actions: {
          upload: write('Upload a backup zip as a raw binary body and hold it an hour for preview and restore'),
          preview: read('Preview what an uploaded backup holds', { input: RestorePreviewSchema }),
        },
      },
    },
    '/api/v1/system/startup-status': {
      GET: { default: read('Get the live start-up phase, current label, progress and recent events') },
    },
    '/api/v1/system/status': {
      GET: {
        default: read('Identify the server: version, uptime, ready and locked, and the instance-lock record it holds', {
          response: 'SystemStatusResponse',
        }),
      },
    },
    '/api/v1/system/tools': {
      GET: {
        actions: {
          'tasks-queue': read('Get the background job queue: processor state and jobs in claim order with token estimates'),
          'job-concurrency': read('Get the background job concurrency cap'),
          'delete-data-preview': read('Count what deleting all data would remove'),
          'export-entities': read('List the entities of one type available for export', { query: exportEntitiesQuery }),
          'export-preview': read('Preview what an export would contain', { query: exportPreviewQuery }),
          'capabilities-report-list': read('List saved Almanacks (system reports)'),
          'capabilities-report-progress': read('Stream the phase progress of an Almanack being generated', { returns: 'sse', query: capabilitiesReportProgressQuery }),
          'capabilities-report-get': read('Get a saved Almanack as JSON, or its Markdown file when download=true', { query: capabilitiesReportGetQuery }),
        },
      },
      POST: {
        actions: {
          'delete-data': destructive('Delete all user data; requires the confirmation phrase'),
          'tasks-queue-start': write('Start the background job processor'),
          'tasks-queue-stop': write('Stop the background job processor after it drains in-flight jobs'),
          'job-concurrency': write('Set the background job concurrency cap (1-32)'),
          export: read('Export user data as a Quilltap NDJSON (.qtap) download', { returns: 'bytes' }),
          'import-preview': read('Preview a Quilltap export (JSON or multipart upload) before importing'),
          'import-execute': write('Import a Quilltap export (JSON or multipart upload) with the given options'),
          'capabilities-report-generate': write('Generate an Almanack (system report) and save it to the reports folder'),
          'capabilities-report-delete': destructive('Delete a saved Almanack'),
          'ai-import-stream': read('Generate a character export from source material, streamed; calls the LLM provider', { returns: 'sse' }),
        },
      },
    },
    '/api/v1/system/unlock': {
      GET: { default: read('Get the database key state, whether a passphrase is set, and the auto-lock minutes', { response: 'UnlockStateResponse' }) },
      POST: {
        actions: {
          setup: write('First-run setup: create the database key under a passphrase and encrypt existing databases'),
          unlock: write('Unlock with the passphrase: reopen after a lock, or resume a start-up waiting for it; throttled'),
          store: write('Store the environment pepper in a .dbkey file under a passphrase'),
          'change-passphrase': write('Change the database key passphrase and re-encrypt archive bundles; throttled'),
          lock: write('Lock the application: suspend jobs and close the databases'),
        },
      },
    },
  },
});
