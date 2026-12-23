import { ChangeDetectionStrategy, Component } from '@angular/core';

import { AestheticEditorField } from './aesthetic-editor-field';

/**
 * The Default Aesthetics card: how scenes look and how people are drawn, for the
 * whole instance. The port of `DefaultAestheticsCard`
 * (`components/settings/cards/images-cards.tsx`).
 */
@Component({
  selector: 'qt-default-aesthetics-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AestheticEditorField],
  host: { class: 'block' },
  template: `
    <div class="space-y-6">
      <qt-aesthetic-editor-field
        label="Default Image Aesthetic"
        description="The overall look for scenes and backgrounds (medium, era, palette, rendering). Feeds story backgrounds and ad-hoc images."
        url="/api/v1/system/image-aesthetics?kind=lantern"
      />
      <qt-aesthetic-editor-field
        label="Default Character Aesthetic"
        description="How people and their outfits are depicted. Feeds avatars, plus the figures rendered in story backgrounds and ad-hoc images."
        url="/api/v1/system/image-aesthetics?kind=aurora"
      />
    </div>
  `,
})
export class DefaultAestheticsCard {}
