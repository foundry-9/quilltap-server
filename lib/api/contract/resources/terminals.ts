/**
 * The `/api/v1/terminals` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { listTerminalsQuery, signalSchema, spawnTerminalSchema, writeSchema } from '../schemas/terminals';

export const terminals = defineResource({
  name: 'terminals',
  houseName: 'Ariel',
  summary: 'Terminal sessions opened in a chat',
  routes: {
    '/api/v1/terminals': {
      GET: { default: read("List a chat's stored terminal sessions, each with `live` (running in this server now)", { query: listTerminalsQuery }) },
      POST: { default: write('Spawn a terminal session for a chat and announce it there', { input: spawnTerminalSchema }) },
    },
    '/api/v1/terminals/[id]': {
      GET: { default: read("Get a terminal session's metadata and, while it runs, its output buffer") },
      POST: {
        default: read('Answers 400: an action is required'),
        actions: {
          kill: destructive('End a terminal session: SIGHUP, then SIGKILL if it is still running'),
          signal: write('Send SIGINT, SIGTERM or SIGHUP to a terminal session', { input: signalSchema }),
          write: write('Write input to a terminal session', { input: writeSchema }),
        },
      },
      DELETE: { default: destructive('End a running terminal session and delete its record') },
    },
  },
});
