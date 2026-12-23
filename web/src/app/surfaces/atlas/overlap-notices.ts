import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { atlasOriginLabel } from '@/lib/atlas/container';
import type { AtlasOverlap } from '@/lib/schemas/atlas.types';

/**
 * The overlap notices for the terms on the page: a term another reachable
 * entry also answers to, and a term that is a character's name or alias. The
 * port of `OverlapNotices` (`components/atlas/atlas-entry-editor.tsx`). Leave
 * it out of the template when there are none.
 */
@Component({
  selector: 'qt-atlas-overlap-notices',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <ul class="qt-alert-warning space-y-1 qt-text-xs" aria-label="Notices about these terms" data-testid="atlas-overlap-notices">
      @for (overlap of overlaps(); track $index) {
        <li>
          @if (overlap.kind === 'character') {
            Note: &ldquo;{{ overlap.term }}&rdquo; is {{ overlap.otherName }}&rsquo;s name or alias, and a person&rsquo;s name always
            wins — this term will never match the entry.
          } @else {
            Note: another reachable entry, &ldquo;{{ overlap.otherName }}&rdquo;{{ where(overlap) }}, also answers to &ldquo;{{ overlap.term }}&rdquo;.
            Only one of them will be told of when it is spoken.
          }
        </li>
      }
    </ul>
  `,
})
export class OverlapNotices {
  readonly overlaps = input.required<readonly AtlasOverlap[]>();

  /** The other entry's tier, as it reads after its name. */
  protected where({ otherOrigin }: AtlasOverlap): string {
    return otherOrigin ? ` (${atlasOriginLabel(otherOrigin)})` : '';
  }
}
