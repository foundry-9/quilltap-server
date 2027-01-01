import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import type { SourceNote } from '@/lib/files/source-note';

/**
 * Notices for source files that were cut or left out during character
 * generation. Leave it out of the template when there are none.
 */
@Component({
  selector: 'qt-source-notes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div role="status" class="qt-alert-warning text-sm">
      <p class="font-medium mb-1">Not every page of the source material reached the model:</p>
      <ul class="list-disc list-inside space-y-1">
        @for (note of notes(); track $index) {
          <li class="break-words">{{ note.filename }}: {{ note.detail }}</li>
        }
      </ul>
    </div>
  `,
})
export class SourceNotes {
  readonly notes = input.required<readonly SourceNote[]>();
}
