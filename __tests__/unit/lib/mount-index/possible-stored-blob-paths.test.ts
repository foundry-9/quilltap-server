/**
 * `possibleStoredBlobPaths` (`lib/mount-index/blob-transcode.ts`): the paths a
 * blob may be stored under, worked out without converting anything, so a
 * writer that must gate the stored path first (`doc_write_blob`, #427) can
 * leave the conversion to the pipeline.
 *
 * The second half holds it to the pipeline's own rule: whatever
 * `transcodeToWebP` + `normaliseBlobRelativePath` actually store must be one
 * of the paths named.
 */
import sharp from 'sharp';
import {
  normaliseBlobRelativePath,
  possibleStoredBlobPaths,
  transcodeToWebP,
} from '@/lib/mount-index/blob-transcode';

describe('possibleStoredBlobPaths', () => {
  it('names only the path given for a file the pipeline does not convert', () => {
    expect(possibleStoredBlobPaths('scans/deed.pdf', 'application/pdf')).toEqual(['scans/deed.pdf']);
    expect(possibleStoredBlobPaths('notes/log.txt', 'text/plain; charset=utf-8')).toEqual(['notes/log.txt']);
    expect(possibleStoredBlobPaths('art/logo.svg', 'image/svg+xml')).toEqual(['art/logo.svg']);
    expect(possibleStoredBlobPaths('misc/data', '')).toEqual(['misc/data']);
  });

  it('names the .webp rename and the path given for a convertible bitmap', () => {
    expect(possibleStoredBlobPaths('images/map.png', 'image/png')).toEqual(['images/map.webp', 'images/map.png']);
    expect(possibleStoredBlobPaths('images/photo.JPG', ' IMAGE/JPEG ')).toEqual(['images/photo.webp', 'images/photo.JPG']);
    expect(possibleStoredBlobPaths('images/noext', 'image/gif')).toEqual(['images/noext.webp', 'images/noext']);
    expect(possibleStoredBlobPaths('v1.2/noext', 'image/png')).toEqual(['v1.2/noext.webp', 'v1.2/noext']);
  });

  it('names one path when the rename changes nothing', () => {
    expect(possibleStoredBlobPaths('images/map.webp', 'image/png')).toEqual(['images/map.webp']);
    expect(possibleStoredBlobPaths('images/map.WEBP', 'image/webp')).toEqual(['images/map.WEBP']);
  });

  it('names only the .webp rename for a type that is exactly image/webp, which is always renamed', () => {
    expect(possibleStoredBlobPaths('images/map.png', 'image/webp')).toEqual(['images/map.webp']);
  });

  it('names both for a WebP type the rename rule does not match letter for letter', () => {
    expect(possibleStoredBlobPaths('images/map.png', 'image/webp; q=1')).toEqual(['images/map.webp', 'images/map.png']);
    expect(possibleStoredBlobPaths('images/map.png', 'Image/WebP')).toEqual(['images/map.webp', 'images/map.png']);
  });

  describe('covers what the pipeline stores', () => {
    async function storedPath(relativePath: string, data: Buffer, mimeType: string): Promise<string> {
      const transcoded = await transcodeToWebP(data, mimeType);
      return normaliseBlobRelativePath(relativePath, transcoded.storedMimeType);
    }

    it('a PNG that converts', async () => {
      const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#336699' } }).png().toBuffer();
      const stored = await storedPath('images/map.png', png, 'image/png');

      expect(stored).toBe('images/map.webp');
      expect(possibleStoredBlobPaths('images/map.png', 'image/png')).toContain(stored);
    });

    it('bytes sharp cannot decode, kept under the name given', async () => {
      const stored = await storedPath('images/map.png', Buffer.from('not a picture'), 'image/png');

      expect(stored).toBe('images/map.png');
      expect(possibleStoredBlobPaths('images/map.png', 'image/png')).toContain(stored);
    });

    it('a WebP, a PDF and a WebP type with parameters', async () => {
      const webp = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#336699' } }).webp().toBuffer();
      for (const [rel, data, mime] of [
        ['images/map.png', webp, 'image/webp'],
        ['images/map.png', webp, 'image/webp; q=1'],
        ['scans/deed.pdf', Buffer.from('%PDF-1.4'), 'application/pdf'],
      ] as const) {
        expect(possibleStoredBlobPaths(rel, mime)).toContain(await storedPath(rel, data, mime));
      }
    });
  });
});
