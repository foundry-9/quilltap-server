/**
 * Every registered migration has a curated loading-screen label in
 * lib/startup/prettify.ts, so an upgrade never shows a humanized migration id.
 *
 * Guards: lib/startup/prettify.ts (PRETTY_LABELS)
 */

jest.mock('../../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { migrations } from '../../../../migrations/scripts';
import { hasPrettyLabel, prettify } from '@/lib/startup/prettify';

describe('migration loading-screen labels', () => {
  it('has a PRETTY_LABELS entry for every registered migration', () => {
    const missing = migrations.map((m) => m.id).filter((id) => !hasPrettyLabel(id));
    expect(missing).toEqual([]);
  });

  it('gives the participant-status migration its own label', () => {
    expect(hasPrettyLabel('migrate-participant-status-field-v1')).toBe(true);
    expect(prettify('migrate-participant-status-field-v1')).not.toBe('Migrate participant status field');
  });
});
