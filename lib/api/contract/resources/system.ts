/**
 * The `/api/v1/system` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const system = defineResource({
  name: 'system',
  routes: {
    '/api/v1/system/agent-runs': {
      GET: { default: {} },
    },
    '/api/v1/system/autonomous-rooms': {
      GET: { default: {} },
    },
    '/api/v1/system/backup': {
      POST: { default: {} },
    },
    '/api/v1/system/backup/[id]': {
      GET: { default: {} },
    },
    '/api/v1/system/conversation-summaries': {
      GET: { actions: { regenerate: {} } },
      POST: { actions: { regenerate: {} } },
    },
    '/api/v1/system/data-dir': {
      GET: { default: {} },
      POST: { actions: { open: {} } },
    },
    '/api/v1/system/deployment': {
      GET: { default: {} },
    },
    '/api/v1/system/directories': {
      GET: { default: {} },
    },
    '/api/v1/system/dynamic-backgrounds': {
      GET: { default: {}, actions: { image: {} } },
    },
    '/api/v1/system/home': {
      GET: { default: {} },
    },
    '/api/v1/system/image-aesthetics': {
      GET: { default: {} },
      PUT: { default: {} },
    },
    '/api/v1/system/jobs': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/system/jobs/[id]': {
      GET: { default: {} },
      POST: { actions: { pause: {}, resume: {} } },
      DELETE: { default: {} },
    },
    '/api/v1/system/migration-warnings': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/system/navigation': {
      GET: { default: {} },
    },
    '/api/v1/system/pepper-vault': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/system/plugins': {
      GET: { actions: { state: {}, upgrades: {} } },
      POST: { actions: { initialize: {}, 'mark-upgrades-notified': {} } },
    },
    '/api/v1/system/restore': {
      POST: { default: {}, actions: { upload: {}, preview: {} } },
    },
    '/api/v1/system/startup-status': {
      GET: { default: {} },
    },
    '/api/v1/system/status': {
      GET: { default: {} },
    },
    '/api/v1/system/tools': {
      GET: { actions: { 'tasks-queue': {}, 'job-concurrency': {}, 'delete-data-preview': {}, 'export-entities': {}, 'export-preview': {}, 'capabilities-report-list': {}, 'capabilities-report-progress': {}, 'capabilities-report-get': {} } },
      POST: { actions: { 'delete-data': {}, 'tasks-queue-start': {}, 'tasks-queue-stop': {}, 'job-concurrency': {}, export: {}, 'import-preview': {}, 'import-execute': {}, 'capabilities-report-generate': {}, 'capabilities-report-delete': {}, 'ai-import-stream': {} } },
    },
    '/api/v1/system/unlock': {
      GET: { default: {} },
      POST: { actions: { setup: {}, unlock: {}, store: {}, 'change-passphrase': {}, lock: {} } },
    },
  },
});
