/**
 * The `/api/v1/documents` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const documents = defineResource({
  name: 'documents',
  routes: {
    '/api/v1/documents': {
      GET: { actions: { 'accessible-stores': {} } },
      POST: { actions: { 'recent-documents': {}, 'open-document': {}, 'read-document': {}, 'resolve-document': {}, 'write-document': {}, 'rename-document': {}, 'delete-document': {} } },
    },
  },
});
