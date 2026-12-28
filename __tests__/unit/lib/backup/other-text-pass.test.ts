/**
 * Which backups a restore reads for text files that close themselves: those
 * made before 5.0.6, whose start-up made that pass once.
 */
import { backupPredatesOtherTextPass } from '@/lib/backup/restore/other-text-pass';

describe('backupPredatesOtherTextPass', () => {
  it.each(['5.0.5', '5.0.0', '4.20.3', '5.0.6-bugfix.3', '5.0.6-dev.1'])('reads a backup made by %s', (version) => {
    expect(backupPredatesOtherTextPass(version)).toBe(true);
  });

  it.each(['5.0.6', '5.0.7-bugfix.1', '5.0.7', '5.0.12', '5.1.0', '5.1.1-bugfix.2', '5.2.0-dev.1', '6.0.0'])('leaves a backup made by %s alone', (version) => {
    expect(backupPredatesOtherTextPass(version)).toBe(false);
  });

  // main was at 5.1.0-dev.0 before the pass was written, and its later builds carry numbers of the same line.
  it.each(['5.1.0-dev.0', '5.1.0-dev.4', '5.1.0-dev.250'])('reads a backup made by %s, a development build that may not have had the pass', (version) => {
    expect(backupPredatesOtherTextPass(version)).toBe(true);
  });

  it.each([undefined, null, '', 'unknown', 'v-next'])('reads a backup that does not say what made it (%p)', (version) => {
    expect(backupPredatesOtherTextPass(version)).toBe(true);
  });
});
