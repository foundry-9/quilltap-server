import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';

import type { RefusedTheme } from '@/lib/themes/refused';

import { DialogService } from '../../../ui/dialog.service';
import { HelpTopics } from '../../../ui/help-topic-button';
import { Icon } from '../../../ui/icon';

/**
 * The themes Quilltap found but would not wear: version 1 bundles among the
 * installed ones. Each shows the refusal's own explanation, a way to the
 * Themes help page (where help is provided) and an Uninstall button. Nothing
 * is removed unless the operator asks. The port of `RefusedThemes`
 * (`components/settings/appearance/components/RefusedThemes.tsx`).
 */
@Component({
  selector: 'qt-refused-themes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @if (refused().length > 0) {
      <section class="mt-6" aria-labelledby="refused-themes-heading">
        <h3 id="refused-themes-heading" class="qt-section-title mb-2">Garments Left at the Door</h3>
        <ul class="space-y-3">
          @for (theme of refused(); track theme.source + ':' + theme.id) {
            <li class="qt-alert qt-alert-warning text-sm">
              <div class="flex items-start gap-3">
                <qt-icon name="alert-triangle" class="w-5 h-5 flex-shrink-0 mt-0.5" />
                <div class="flex-1 min-w-0">
                  <p class="font-medium">
                    {{ theme.name }}<span class="ml-2 qt-text-small opacity-80">version {{ theme.version }}</span>
                  </p>
                  <p class="mt-1">{{ theme.message }}</p>
                  <div class="mt-2 flex flex-wrap gap-2">
                    @if (help) {
                      <button type="button" class="qt-button-secondary qt-button-sm" (click)="help.openHelpTopic('themes')">
                        Read the Themes help page
                      </button>
                    }
                    <button
                      type="button"
                      class="qt-button-secondary qt-button-sm hover:qt-text-destructive"
                      [disabled]="disabled()"
                      (click)="confirmUninstall(theme)"
                    >
                      Uninstall
                    </button>
                  </div>
                </div>
              </div>
            </li>
          }
        </ul>
      </section>
    }
  `,
})
export class RefusedThemes {
  readonly refused = input.required<readonly RefusedTheme[]>();
  readonly disabled = input(false);

  /** The uninstall of this theme was confirmed. */
  readonly uninstalled = output<string>();

  protected readonly help = inject(HelpTopics, { optional: true });
  private readonly dialogs = inject(DialogService);

  // Destructive: ask first (#613).
  protected async confirmUninstall(theme: RefusedTheme): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: `Remove ${theme.name} from the wardrobe for good? Its files are deleted; to wear it again you must install a version this Quilltap accepts.`,
      confirmLabel: 'Uninstall theme',
      tone: 'danger',
    });
    if (confirmed) this.uninstalled.emit(theme.id);
  }
}
