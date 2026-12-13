/**
 * Unit Tests for File Path Utilities
 * Tests lib/api/middleware/file-path.ts: a stored file's API path is built
 * from its link id (refactor 4.17).
 */

import { describe, it, expect } from '@jest/globals';
import { getFilePath } from '@/lib/api/middleware/file-path';

describe('getFilePath', () => {
  it('serves a stored file by its link id', () => {
    expect(getFilePath({ id: 'link-1' })).toBe('/api/v1/files/link-1');
  });

  it('takes any record that carries the id', () => {
    const link = { id: '44444444-4444-4444-8444-444444444444', relativePath: 'recovered/portrait.webp' };
    expect(getFilePath(link)).toBe('/api/v1/files/44444444-4444-4444-8444-444444444444');
  });
});
