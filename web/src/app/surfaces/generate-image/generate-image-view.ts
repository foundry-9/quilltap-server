import { ChangeDetectionStrategy, Component } from '@angular/core';

import { PageTitle } from '../../ui/page-title';
import { injectGenerationSession } from './generation-session';
import { ImageGenerator } from './image-generator';

/**
 * The Generate Image tab: the shared generator with no chat (#593). The port
 * of `GenerateImageView` (`app/generate-image/GenerateImageView.tsx`).
 *
 * Every attempt and its pictures stay in the log for as long as the tab is
 * open, and every picture is stored in the Lantern's generated-pictures folder
 * as it is made.
 */
@Component({
  selector: 'qt-generate-image-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImageGenerator, PageTitle],
  host: { class: 'contents' },
  template: `
    <div class="qt-page-container max-w-4xl mx-auto">
      <div class="flex items-center justify-between mb-6">
        <qt-page-title kind="generate-image" headingClass="qt-heading-2 qt-text" />
        <a href="/" class="text-sm qt-text-secondary hover:qt-text">&larr; Back to Home</a>
      </div>

      <div class="qt-card p-6">
        <qt-image-generator [session]="session" />
      </div>
    </div>
  `,
})
export class GenerateImageView {
  protected readonly session = injectGenerationSession();
}
