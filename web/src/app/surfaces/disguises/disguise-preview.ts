import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { DisguiseRecord } from '@/lib/schemas/disguise.types';
import { disguisePortraitUrl, pronounsLabel } from '@/lib/ui/disguises/preview';

import { Icon } from '../../ui/icon';

/**
 * A disguise's portrait, or the mask placeholder when there is none. The mask
 * scales with the box (`.qt-disguise-placeholder`), so every size draws it one
 * way. The port of `DisguisePortrait` (`components/disguises/disguise-preview.tsx`).
 */
@Component({
  selector: 'qt-disguise-portrait',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @if (url(); as src) {
      <img
        [src]="src"
        [alt]="'Portrait of ' + name()"
        [attr.width]="size()"
        [attr.height]="tall()"
        loading="lazy"
        class="qt-disguise-portrait"
        [style.width.px]="size()"
        [style.height.px]="tall()"
      />
    } @else {
      <span
        role="img"
        [attr.aria-label]="name() + ': no portrait yet'"
        class="qt-disguise-placeholder"
        [style.width.px]="size()"
        [style.height.px]="tall()"
        [attr.data-testid]="testId()"
      ><qt-icon name="mask" /></span>
    }
  `,
})
export class DisguisePortrait {
  readonly url = input.required<string | null | undefined>();
  /** Width in pixels (and height, unless `height` is given). */
  readonly size = input.required<number>();
  readonly height = input<number>();
  readonly name = input.required<string>();
  /** The placeholder's test id. */
  readonly testId = input('disguise-placeholder');

  protected readonly tall = computed(() => this.height() ?? this.size());
}

/**
 * The Salon's message-column avatar for a disguise with no portrait yet: the
 * mask at chat-avatar size with the name beneath, never the wearer's face.
 * Shared by a desktop message row and the streaming message. The port of
 * `app/salon/[id]/components/DisguisePlaceholderAvatar.tsx`.
 */
@Component({
  selector: 'qt-disguise-placeholder-avatar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguisePortrait],
  host: { class: 'contents' },
  template: `
    <div class="flex flex-col items-center w-32 gap-1">
      <qt-disguise-portrait [url]="null" [size]="120" [height]="150" [name]="name()" [testId]="testId()" />
      <span class="qt-label text-center break-words">{{ name() }}</span>
    </div>`,
})
export class DisguisePlaceholderAvatar {
  readonly name = input.required<string>();
  readonly testId = input.required<string>();
}

type PreviewSource = Pick<
  DisguiseRecord,
  'name' | 'aliases' | 'pronouns' | 'age' | 'identity' | 'description' | 'physicalDescription' | 'outfit' | 'imageFileId'
>;

/**
 * What the room will meet: the portrait, name, aliases, pronouns, age, the
 * three texts, the outfit it comes with, and the letters waiting for it.
 * Shared by the Salon's change-of-face dialog and the "Arrives as" rows. The
 * port of `DisguisePreview` (`components/disguises/disguise-preview.tsx`).
 */
@Component({
  selector: 'qt-disguise-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguisePortrait, Icon],
  host: { class: 'block' },
  template: `
    <div class="qt-disguise-preview" data-testid="disguise-preview">
      <div class="qt-disguise-preview-head">
        <qt-disguise-portrait [url]="portrait()" [size]="72" [name]="disguise().name" />
        <div class="min-w-0">
          <div class="qt-disguise-name">{{ disguise().name }}</div>
          @if (disguise().aliases.length > 0) {
            <div class="qt-disguise-preview-facts">Also known as {{ disguise().aliases.join(', ') }}</div>
          }
          @if (facts()) {
            <div class="qt-disguise-preview-facts">{{ facts() }}</div>
          }
          @if (heldLetters() ?? 0; as waiting) {
            <div class="qt-disguise-preview-facts">
              <qt-icon name="mail" class="w-3 h-3 inline-block mr-1" />{{
                waiting === 1 ? 'One letter is waiting for them' : waiting + ' letters are waiting for them'
              }}</div>
          }
        </div>
      </div>
      @if (nameInRoom()) {
        <div class="qt-alert qt-alert-error text-xs" role="alert">{{ nameInRoom() }} is already in the room under that name; the Host will not allow two of them.</div>
      } @else if (impostorOf().length > 0) {
        <div class="qt-alert qt-alert-warning text-xs">An impostor! {{ impostorOf().join(', ') }} goes by this name elsewhere, and the room will take the wearer for them.</div>
      }
      @for (text of texts(); track text.label) {
        <div>
          <div class="qt-label">{{ text.label }}</div>
          <div class="qt-disguise-preview-text">{{ text.value }}</div>
        </div>
      }
      @if (disguise().outfit.length > 0) {
        <div>
          <div class="qt-label">Comes dressed in</div>
          <div class="qt-disguise-preview-text">{{ disguise().outfit.join(', ') }}</div>
        </div>
      }
    </div>`,
})
export class DisguisePreview {
  readonly disguise = input.required<PreviewSource>();
  /** Letters waiting for it; null while unread or unknown. */
  readonly heldLetters = input<number | null>(null);
  /** Characters elsewhere in the instance who answer to its name (an impostor). */
  readonly impostorOf = input<readonly string[]>([]);
  /** Someone in the room already answers to its name: it would be refused. */
  readonly nameInRoom = input<string | null>(null);

  protected readonly portrait = computed(() => disguisePortraitUrl(this.disguise().imageFileId));
  protected readonly facts = computed(() => {
    const { pronouns, age } = this.disguise();
    return [pronounsLabel(pronouns), age != null ? `age ${age}` : null].filter((fact) => !!fact).join(' · ');
  });
  protected readonly texts = computed(() => {
    const { identity, description, physicalDescription } = this.disguise();
    return [
      { label: 'Identity', value: identity },
      { label: 'Description', value: description },
      { label: 'Physical description', value: physicalDescription },
    ].filter((text) => !!text.value);
  });
}
