/**
 * The CLI reads four small shared rules from the server's own modules through
 * `packages/quilltap/lib/cli-core.generated.js` (refactor 5.1, part of S16.P7):
 * editable text file types, finished job statuses, log level order, and the
 * cloud-placeholder test.
 */

import path from 'path';

import { EDITABLE_TEXT_FILE_TYPES, isTextDocumentFileType } from '@/lib/schemas/mount-index.types';
import { FINISHED } from '@/lib/schemas/job-status-sets';
import { LOG_LEVELS } from '@/lib/logging/level';
import { isNotFullyMaterialized } from '@/lib/files/cloud-placeholder';

const cliCore = require(path.join(process.cwd(), 'packages', 'quilltap', 'lib', 'cli-core.generated.js'));
const logsCommands = require(path.join(process.cwd(), 'packages', 'quilltap', 'lib', 'logs-commands.js'));

describe('CLI core bundle shared values (S16.P7)', () => {
  it('exports the server text file types and predicate', () => {
    expect(cliCore.EDITABLE_TEXT_FILE_TYPES).toEqual(EDITABLE_TEXT_FILE_TYPES);
    for (const fileType of EDITABLE_TEXT_FILE_TYPES) {
      expect(cliCore.isTextDocumentFileType(fileType)).toBe(true);
      expect(cliCore.isTextDocumentFileType(fileType)).toBe(isTextDocumentFileType(fileType));
    }
    for (const fileType of ['pdf', 'docx', 'blob']) {
      expect(cliCore.isTextDocumentFileType(fileType)).toBe(false);
      expect(cliCore.isTextDocumentFileType(fileType)).toBe(isTextDocumentFileType(fileType));
    }
  });

  it('exports the server finished job statuses', () => {
    expect(cliCore.FINISHED_JOB_STATUSES).toEqual(FINISHED);
  });

  it('exports the server log levels', () => {
    expect(cliCore.LOG_LEVELS).toEqual(LOG_LEVELS);
  });

  it('keeps logs-commands LEVELS ordered most severe first', () => {
    expect(logsCommands.LEVELS).toEqual(['error', 'warn', 'info', 'debug', 'trace']);
  });

  it('exports the server cloud-placeholder predicate', () => {
    const cases: Array<[{ size: number; blocks: number }, boolean]> = [
      [{ size: 0, blocks: 0 }, false],
      [{ size: 4096, blocks: 0 }, true],
      [{ size: 4096, blocks: 4 }, true],
      [{ size: 4096, blocks: 8 }, false],
    ];
    for (const [stat, expected] of cases) {
      expect(isNotFullyMaterialized(stat)).toBe(expected);
      expect(cliCore.isNotFullyMaterialized(stat)).toBe(expected);
    }
  });
});
