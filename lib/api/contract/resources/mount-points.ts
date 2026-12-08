/**
 * The `/api/v1/mount-points` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const mountPoints = defineResource({
  name: 'mount-points',
  routes: {
    '/api/v1/mount-points': {
      GET: { default: {}, actions: { 'stray-files': {}, 'search-files': {} } },
      POST: { default: {}, actions: { 'semantic-search': {}, 'settle-stray-files': {} } },
    },
    '/api/v1/mount-points/[id]': {
      GET: { default: {} },
      POST: { actions: { scan: {}, convert: {}, deconvert: {}, sync: {}, 'move-file': {}, 'copy-file': {}, 'link-file': {}, 'unlink-file': {}, 'write-file': {}, 'delete-file': {}, 'delete-folder': {}, 'move-folder': {}, 'copy-folder': {}, reindex: {}, embed: {} } },
      PATCH: { default: {} },
      DELETE: { default: {} },
    },
    '/api/v1/mount-points/[id]/blobs': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/mount-points/[id]/blobs/[...path]': {
      GET: { default: {} },
      PATCH: { default: {} },
      DELETE: { default: {} },
    },
    '/api/v1/mount-points/[id]/files': {
      GET: { default: {} },
    },
    '/api/v1/mount-points/[id]/files/[...path]': {
      GET: { default: {}, actions: { links: {}, 'render-html': {} } },
      PUT: { default: {} },
      PATCH: { default: {} },
      DELETE: { default: {} },
    },
    '/api/v1/mount-points/[id]/folders': {
      POST: { default: {} },
    },
  },
});
