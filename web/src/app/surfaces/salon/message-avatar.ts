import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { inventoryDisplayName } from '@/lib/inventory/resolve';
import type { RouteAttempt } from '@/lib/schemas/chat.types';
import type { MessageAvatarInfo } from '@/lib/ui/salon/message-row';

import { Avatar } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { ProviderModelBadge } from '../../ui/provider-model-badge';
import { RouteTrailBadge } from '../../ui/route-trail-badge';
import { Tooltip, TooltipContent } from '../../ui/tooltip';
import { injectChatCarriedItems } from '../inventory/inventory-data';
import { InventoryGlyph } from '../inventory/inventory-glyph';
import { SalonPictures } from './salon-pictures';
import { SalonSession } from './salon-session';

/** The model behind a line, as the avatar's badge names it. */
export interface AvatarBadge {
  provider?: string | null;
  modelName?: string | null;
  routeTrail?: RouteAttempt[] | null;
}

/**
 * The column beside a message: the face and name in force when it was written,
 * a mask where the line was spoken in disguise, what the character carries,
 * and the model that answered (or the turn's whole call sheet).
 */
@Component({
  selector: 'qt-message-avatar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Icon, InventoryGlyph, ProviderModelBadge, RouteTrailBadge, Tooltip, TooltipContent],
  host: { class: 'contents' },
  template: `
    <div class="flex-shrink-0 qt-chat-desktop-avatar" [class.qt-chat-avatar-dangerous]="dangerous()">
      @if (avatar().placeholder) {
        <!-- A disguise with no portrait yet: the mask, never the wearer's face. -->
        <div class="flex flex-col items-center w-32 gap-1">
          <qt-icon name="mask" class="w-16 h-16 qt-text-secondary" />
          <span class="qt-label text-center break-words">{{ avatar().name }}</span>
        </div>
      } @else {
        <qt-avatar
          [name]="avatar().name"
          [title]="avatar().title"
          [src]="avatar()"
          size="chat"
          [showName]="true"
          [showTitle]="true"
          [zoomable]="true"
          wrapperClass="flex flex-col items-center w-32 gap-1"
          (imageClicked)="pictures.view($event, avatar().name, avatar().defaultImage?.id)"
        />
      }
      @if (avatar().disguise; as disguise) {
        <div class="flex justify-center w-32">
          <qt-tooltip placement="bottom" [content]="disguise.wearerName + ', as ' + disguise.name">
            <span tabindex="0" role="img" [attr.aria-label]="disguise.wearerName + ', as ' + disguise.name" class="qt-disguise-glyph">
              <qt-icon name="mask" class="w-4 h-4" />
            </span>
          </qt-tooltip>
        </div>
      }
      @if (carried().length > 0) {
        <ul class="qt-chat-avatar-carried flex flex-wrap justify-center gap-1 w-32 mt-1" aria-label="Carrying">
          @for (item of carried(); track item.id) {
            <li>
              <qt-tooltip placement="bottom" bubbleClass="max-w-xs">
                <span tabindex="0" role="img" [attr.aria-label]="nameOf(item)" class="inline-flex">
                  <qt-inventory-glyph [item]="item" size="sm" fallback="abbreviation" />
                </span>
                <ng-template qtTooltipContent>
                  <span class="block">
                    <span class="block font-semibold">{{ nameOf(item) }}</span>
                    @if (item.description) {
                      <span class="block mt-1 whitespace-pre-line">{{ item.description }}</span>
                    }
                  </span>
                </ng-template>
              </qt-tooltip>
            </li>
          }
        </ul>
      }
      @if (badge(); as model) {
        @if (model.routeTrail?.length) {
          <qt-route-trail-badge [routeTrail]="model.routeTrail!" size="xs" />
        } @else {
          <qt-provider-model-badge [provider]="model.provider" [modelName]="model.modelName" size="xs" />
        }
      }
    </div>
  `,
})
export class MessageAvatar {
  readonly avatar = input.required<MessageAvatarInfo>();
  readonly dangerous = input(false);
  /** The model, on a character's line; none on the operator's. */
  readonly badge = input<AvatarBadge | null>(null);

  protected readonly pictures = inject(SalonPictures);
  private readonly session = inject(SalonSession);
  private readonly characterId = computed(() => this.avatar().characterId ?? null);
  protected readonly carried = injectChatCarriedItems(this.session.chatId, this.characterId);
  protected readonly nameOf = inventoryDisplayName;
}
