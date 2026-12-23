import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { TagBadge } from '../../../ui/tag-badge';

/**
 * A row of tag badges, or nothing when there are none: the port of
 * `TagDisplay` (`components/tags/tag-display.tsx`).
 */
@Component({
  selector: 'qt-tag-display',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TagBadge],
  host: { class: 'contents' },
  template: `
    @if (tags(); as list) {
      @if (list.length > 0) {
        <div class="flex flex-wrap gap-2">
          @for (tag of list; track tag.id) {
            <qt-tag-badge [tag]="tag" [size]="size()" />
          }
        </div>
      }
    }
  `,
})
export class TagDisplay {
  readonly tags = input.required<ReadonlyArray<{ id: string; name: string }> | null | undefined>();
  readonly size = input<'sm' | 'md'>('md');
}
