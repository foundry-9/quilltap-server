/**
 * What the scanner remembers of closed files whose index entries went
 * (`recentlyGone` in `lib/mount-index/hard-link-names.ts`) does not pass from
 * one integration test to the next: `jest.integration.setup.ts` clears it after
 * each. Left in place, it closed a later test's new file that held the same
 * text and was handed the same inode number (#1167).
 */

import { createCache } from '@/lib/utils/cache';
import { noteEntryGone } from '@/lib/mount-index/hard-link-names';
import { sha256OfString } from '@/lib/utils/sha256';

const gone = () => createCache<unknown>('mount-index.closed-entries-gone');
const sha256 = sha256OfString('---\ncharacter_read: false\n---\nThe ledger is in the green tin.');

describe('the memory of closed files whose entries went', () => {
  it('holds one for the rest of its test', () => {
    noteEntryGone({
      id: 'link-1', mountPointId: 'store-1', relativePath: 'ledger.md', source: 'filesystem', sha256,
      allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false,
    } as never);
    expect(gone().peek(sha256)).toHaveLength(1);
  });

  it('is empty when the next test starts', () => {
    expect(gone().size).toBe(0);
  });
});
