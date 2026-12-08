/**
 * The `/api/v1/search-replace` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { globalProgressQuery } from '../schemas/search-replace';

export const searchReplace = defineResource({
  name: 'search-replace',
  summary: 'Search and replace: within one chat or character, or across the whole instance',
  routes: {
    '/api/v1/search-replace': {
      GET: {
        default: read('Answer 400: an action is required'),
        actions: {
          'global-progress': read('Stream the progress of a running instance-wide replace', { returns: 'sse', query: globalProgressQuery }),
          'global-status': read('Get the running instance-wide replace, if any, and how the last one ended'),
        },
      },
      POST: {
        default: read('Answer 400: an action is required'),
        actions: {
          execute: destructive('Replace text in one chat\'s or character\'s messages and memories; 409 while a global replace runs'),
          preview: read('Count what a replace in one chat or character would change'),
          'global-execute': destructive('Replace text across the instance in the chosen classes; 409 while one runs'),
          'global-preview': read('Count, class by class, what an instance-wide replace would change'),
          'global-stop': write('Ask the running instance-wide replace to stop before its next record; 409 when none runs'),
        },
      },
    },
  },
});
