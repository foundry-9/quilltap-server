/**
 * Opening a picture to encode it again.
 *
 * Every encoder that writes a new file from a picture starts here, so none of
 * them can lose either of the two things a plain `sharp(buffer)` drops:
 *
 *  - **which way up it is.** A camera stores the pixels as the sensor saw them
 *    and records the turn in an EXIF tag. The new file carries no such tag, so
 *    the turn is applied to the pixels.
 *  - **its frames.** An animated GIF opened plainly is its first frame.
 *
 * sharp cannot turn a picture of several frames (it throws), and an animation
 * comes from no camera, so an animated picture keeps its frames and is not
 * turned.
 *
 * @module lib/files/reencode-source
 */

import type { Sharp } from 'sharp';
import { logger } from '@/lib/logger';

const LOG_CONTEXT = 'files.reencode-source';

/**
 * A sharp pipeline over `input`, upright and with all its frames. Throws, as
 * sharp does, when the bytes cannot be read.
 */
export async function openForReencode(input: Buffer): Promise<Sharp> {
  const sharp = (await import('sharp')).default;
  const { pages, orientation } = await sharp(input).metadata();
  if ((pages ?? 1) > 1) {
    logger.debug('Re-encoding a picture with all its frames', { context: LOG_CONTEXT, frames: pages });
    return sharp(input, { animated: true });
  }
  if ((orientation ?? 1) > 1) {
    logger.debug('Turning a picture upright before re-encoding it', { context: LOG_CONTEXT, orientation });
  }
  return sharp(input).autoOrient();
}
