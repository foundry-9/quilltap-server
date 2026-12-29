/**
 * The multi-character `[Name]` prefill that older versions switched on by
 * default, and wrote into every profile they made.
 *
 * @module migrations/lib/row-repairs/default-prefill
 */

import { replaceRow, type RowRepair } from './types';

/**
 * A stored "on" from before 4.16 is the old default and not a choice, so it goes
 * back to "never chosen", which is off now. One stored since is a choice, and a
 * file from 4.16 or later keeps it. "Off" was always a choice.
 */
export const resetDefaultPrefill: RowRepair = {
  id: 'reset-default-multi-character-prefill-v1',
  since: '4.16.0',
  what: 'clear the retired multi-character prefill from connection profiles',
  onFile({ connectionProfiles = [] }) {
    let changed = 0;
    connectionProfiles.forEach((profile, index) => {
      const stored = profile?.multiCharacterPrefill;
      if (stored !== true && stored !== 1) return;
      replaceRow(connectionProfiles, index, { multiCharacterPrefill: null });
      changed += 1;
    });
    return { changed, skipped: 0 };
  },
};
