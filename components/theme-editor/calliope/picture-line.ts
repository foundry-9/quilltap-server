/**
 * The one line Calliope's composer shows beside an attached picture (#657):
 * where the picture will go when her model cannot read it, and what happened
 * when a describer could not describe it. Wording only — every name and every
 * route comes from the server (`useCalliopePictureRoute`, a refused Send's
 * `PictureRefusal`); nothing here works out a describer or its order.
 *
 * @module components/theme-editor/calliope/picture-line
 */

import type { PictureRoute } from '@/lib/console-engine/picture-consent'

export const DESCRIBED_LINE = 'This model will get a written description of your picture, not the picture.'
export const NO_MODEL_LINE = 'No model here can read pictures. Describe what you see.'

/**
 * The line for `route`, or null when there is nothing to say (her model reads
 * pictures, or the route is not known yet). `failedName` is the describer that
 * last failed on these pictures, if one did.
 */
export function pictureLine(route: PictureRoute | undefined, failedName: string | null): string | null {
  if (!route || route.kind === 'sees') return null
  if (failedName) {
    if (route.kind === 'described') {
      return `${failedName} couldn't describe your picture. We won't send your picture to ${route.describer.name} unless you choose Send again. You can also remove the picture.`
    }
    return `${failedName} couldn't describe your picture, and there is no one left to ask, so it could not be described. You can also remove the picture.`
  }
  if (route.kind === 'none') return NO_MODEL_LINE
  return route.describer.sameProviderAsConversation
    ? DESCRIBED_LINE
    : `${DESCRIBED_LINE} Described by ${route.describer.name}.`
}
