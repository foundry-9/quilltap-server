import { ChangeDetectionStrategy, Component } from '@angular/core';

import { BrandName } from '../../../ui/brand-name';

/**
 * A sample of the app's own elements, to be drawn inside a scoped theme: the
 * port of `ThemePreviewElements`
 * (`components/settings/appearance/components/ThemePreviewElements.tsx`). Only
 * `qt-*` classes, so everything in it answers to the theme.
 */
@Component({
  selector: 'qt-theme-preview-elements',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrandName],
  host: { class: 'contents' },
  template: `
    <div class="p-4 space-y-4">
      <!-- The heading font and foreground colour -->
      <h2 class="qt-heading-2">Welcome to <qt-brand-name /></h2>

      <p class="qt-text-small">
        This is a preview of how the theme will look. The colors, fonts, and styles shown here will be applied throughout the application.
      </p>

      <div class="flex flex-wrap gap-2">
        <button type="button" class="qt-button-primary">Primary</button>
        <button type="button" class="qt-button-secondary">Secondary</button>
        <button type="button" class="qt-button-ghost">Ghost</button>
      </div>

      <input type="text" aria-label="Sample text input" class="qt-input" placeholder="Text input placeholder..." readonly />

      <div class="flex flex-wrap gap-2">
        <span class="qt-badge-character">Character</span>
        <span class="qt-badge-chat">Chat</span>
        <span class="qt-badge-success">Success</span>
        <span class="qt-badge-secondary">Tag</span>
      </div>

      <div class="qt-card p-3">
        <h3 class="qt-card-title text-sm">Card Example</h3>
        <p class="qt-card-description text-xs mt-1">Cards use the card background and border colors.</p>
      </div>
    </div>
  `,
})
export class ThemePreviewElements {}
