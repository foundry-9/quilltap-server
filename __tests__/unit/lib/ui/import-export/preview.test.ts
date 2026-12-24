/**
 * @jest-environment jsdom
 *
 * `selectAllInPreview` (`lib/ui/import-export/preview`).
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { selectAllInPreview } from '@/lib/ui/import-export/preview';

// Valid export data for tests
const validExportData = {
  manifest: {
    format: 'quilltap-export',
    version: '1.0',
    exportType: 'characters',
    exportedAt: '2024-01-01T00:00:00.000Z',
    counts: { characters: 2 },
  },
  data: {
    characters: [
      { id: 'char-1', name: 'Character 1' },
      { id: 'char-2', name: 'Character 2' },
    ],
  },
};

describe('useImportData', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ============================================================================
  // Import Tests
  // ============================================================================
  describe('selectAllInPreview (#267)', () => {
    it('starts with every listed entity ticked, skipping the memory count', () => {
      const selection = selectAllInPreview({
        manifest: validExportData.manifest as never,
        entities: {
          characters: [
            { id: 'char-1', exists: false },
            { id: 'char-2', exists: true },
          ],
          memories: { count: 3 } as never,
        },
      });
      expect(selection).toEqual({ characters: ['char-1', 'char-2'] });
    });
  });
});
