import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { frontmatterValueToText, toChipValues } from '@/lib/ui/document-mode/pane';

/** A document's frontmatter, read-only, above its text: the port of `FrontmatterTable` (`components/chat/DocumentPane.tsx`). */
@Component({
  selector: 'qt-frontmatter-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-frontmatter">
      <div class="qt-frontmatter-title">Document Info</div>
      <table class="qt-frontmatter-table">
        <tbody>
          @for (entry of entries(); track entry.key) {
            <tr>
              <th>{{ entry.key }}</th>
              <td>
                @if (entry.chips; as chips) {
                  <div class="qt-frontmatter-chip-list">
                    @for (chip of chips; track $index) {
                      <span class="qt-badge qt-badge-tag">{{ chip }}</span>
                    }
                  </div>
                } @else {
                  <span>{{ entry.text }}</span>
                }
              </td>
            </tr>
          } @empty {
            <tr>
              <th>frontmatter</th>
              <td>{{ dash }}</td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
})
export class FrontmatterTable {
  readonly data = input.required<Record<string, unknown>>();

  protected readonly dash = '\u2014';
  protected readonly entries = computed(() =>
    Object.entries(this.data()).map(([key, value]) => ({ key, chips: toChipValues(value), text: frontmatterValueToText(value) })),
  );
}
