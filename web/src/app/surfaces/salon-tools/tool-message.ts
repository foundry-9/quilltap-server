import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { copyImageToClipboard } from '@/lib/clipboard-utils';
import { formatMessageTime } from '@/lib/format-time';
import type { RouteAttempt } from '@/lib/schemas/chat.types';
import { getAvatarSrc, type AvatarImageSource } from '@/lib/ui/avatar';
import { copyText } from '@/lib/ui/copy-text';
import {
  TOOL_INFO,
  buildInventoryActionSummary,
  buildWardrobeActionSummary,
  formatRequestContent,
  formatResultContent,
  getPreviewText,
  normalizePath,
  readToolResult,
} from '@/lib/ui/salon/tool-message';

import { IMAGES_HIDDEN } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { RouteTrailBadge } from '../../ui/route-trail-badge';
import { ToastService } from '../../ui/toast.service';
import { DeletedImagePlaceholder } from '../library/deleted-image-placeholder';
import { ToolThumbnail } from './tool-thumbnail';

/** A TOOL message, as far as its card reads it. */
export interface ToolMessageData {
  id: string;
  content: string;
  createdAt: string;
  attachments?: Array<{ id: string; filename: string; filepath: string; mimeType: string }>;
  /** Whisper targets: present on a run made privately. */
  targetParticipantIds?: string[] | null;
  /** The Concierge's call sheet, on a picture refused on the way. */
  routeTrail?: RouteAttempt[] | null;
}

/** Whose card it is: the operator, Prospero or the character who called the tool. */
export interface ToolMessageAuthor extends AvatarImageSource {
  name: string;
}

/**
 * One tool call and its result. It stands alone under its author's face, or
 * `embedded` in the bubble of the character who made the call. It reads nothing
 * but its inputs, so any console may draw a call with it. DISPLAY ONLY: nothing
 * drawn here is sent to a model.
 *
 * @example
 * <qt-tool-message [message]="row" [embedded]="true" (pictureOpened)="view($event)" />
 */
@Component({
  selector: 'qt-tool-message',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeletedImagePlaceholder, Icon, NgTemplateOutlet, RouteTrailBadge, ToolThumbnail],
  host: { class: 'contents' },
  template: `
    <!-- A picture that would not load, in either strip: tried again if the server still has it, let go of if not. -->
    <ng-template #lostPicture let-picture>
      <qt-deleted-image-placeholder
        [imageId]="picture.id"
        [filename]="picture.filename"
        [src]="address(picture.filepath)"
        placeholderClass="w-20 h-20 !p-2"
        (cleanedUp)="letGo(picture.id)"
        (retried)="unmark(picture.id)"
      />
    </ng-template>

    <!-- A run another message shows (Pascal's own bubble) keeps its row for the model's thread, and draws nothing. -->
    @if (!tool().delegatedDisplay) {
      <div [class]="embedded() ? 'qt-chat-tool-embedded' : 'qt-chat-message-row-tool'" [attr.data-role]="embedded() ? null : 'tool'">
        @if (!embedded()) {
          @if (authorPicture(); as picture) {
            <div class="flex-shrink-0 w-10 h-10 rounded-full overflow-hidden border qt-border-default">
              <img [src]="picture" [alt]="author()?.name || ''" class="w-full h-full object-cover" />
            </div>
          } @else {
            <div class="flex-shrink-0 flex items-center justify-center w-10 h-10 rounded-full qt-bg-muted text-lg relative group cursor-help">
              {{ info().icon }}
              @if (tool().provider && tool().model) {
                <div class="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none group-hover:pointer-events-auto z-50">
                  <div class="qt-bg-foreground qt-text-background text-xs px-2 py-1 rounded whitespace-nowrap">{{ tool().provider }} {{ tool().model }}</div>
                  <div class="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent qt-border-t-foreground"></div>
                </div>
              }
            </div>
          }
        }

        <div class="min-w-0 group relative" [class.flex-1]="!embedded()">
          @if (notice(); as said) {
            <div class="qt-chat-wardrobe-notice mb-2">
              <div class="qt-chat-wardrobe-label">{{ said.label }}</div>
              <div class="qt-chat-wardrobe-summary">
                @for (line of said.lines; track $index) {
                  <div>{{ line }}</div>
                }
              </div>
            </div>
          }
          <div class="qt-chat-tool-call px-4 py-3 rounded-lg qt-bg-muted border qt-border-default" [attr.data-tool]="tool().toolName || null">
            <div class="flex items-center gap-2 mb-2">
              <div class="flex flex-col gap-1">
                @if (author(); as head) {
                  <div class="flex items-center gap-2">
                    <span class="font-semibold text-sm qt-text">{{ head.name }}</span>
                    @if (whisper()) {
                      <span class="qt-text-label-xs italic qt-text-secondary">whisper</span>
                    }
                  </div>
                  <div class="qt-text-label-xs">
                    {{ actor() && actor() !== head.name ? actor() + ' ran' : 'ran' }} <span class="font-mono">{{ tool().toolName }}</span>
                  </div>
                } @else {
                  <div class="flex items-center gap-2">
                    @if (embedded()) {
                      <span class="text-base leading-none" aria-hidden="true">{{ info().icon }}</span>
                    } @else if (actor()) {
                      <span class="qt-text-label-xs">{{ actor() }} ran</span>
                    }
                    <span class="font-semibold text-sm qt-text">{{ info().displayName }}</span>
                  </div>
                }
              </div>
              <span
                class="inline-block px-2 py-0.5 qt-text-label-xs rounded ml-auto"
                [class.qt-badge-success]="tool().success"
                [class.qt-badge-destructive]="!tool().success"
              >{{ tool().success ? 'Success' : 'Failed' }}</span>
            </div>

            @if (message().routeTrail; as trail) {
              @if (trail.length > 0) {
                <div class="mt-1 flex items-center gap-2 qt-text-label-xs" aria-label="Image profiles tried">
                  <span>Tried:</span>
                  <qt-route-trail-badge [routeTrail]="trail" size="xs" />
                </div>
              }
            }

            @if (retryable() && isPicture()) {
              <div class="mt-2">
                <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="tryUncensored.emit(message().id)">Try uncensored</button>
              </div>
            }

            @if (tool().arguments || tool().prompt) {
              <div class="mt-2">
                <div class="flex items-center gap-2">
                  <button type="button" class="qt-text-label-xs hover:qt-text transition-colors flex items-center gap-1" (click)="requestOpen.set(!requestOpen())">
                    <span class="w-3 inline-block">{{ requestOpen() ? '▼' : '▶' }}</span>
                    <span>Tool Request</span>
                  </button>
                  @if (!requestOpen()) {
                    <span class="qt-text-xs qt-text-secondary truncate flex-1">{{ requestPreview() }}</span>
                  }
                  <button type="button" class="p-1 qt-text-secondary hover:qt-text transition-colors" title="Copy request" aria-label="Copy request" (click)="copy(request(), 'Request copied to clipboard')">
                    <qt-icon name="copy" class="w-4 h-4" />
                  </button>
                </div>
                @if (requestOpen()) {
                  <div class="mt-2 qt-bg-default rounded p-3 border qt-border-default">
                    <pre class="text-xs qt-text font-mono whitespace-pre-wrap break-words">{{ request() }}</pre>
                  </div>
                }
              </div>
            }

            @if (tool().result || (isPicture() && pictures().length > 0)) {
              <div class="mt-2">
                <div class="flex items-center gap-2">
                  <button type="button" class="qt-text-label-xs hover:qt-text transition-colors flex items-center gap-1" (click)="responseOpen.set(!responseOpen())">
                    <span class="w-3 inline-block">{{ responseOpen() ? '▼' : '▶' }}</span>
                    <span>Tool Response</span>
                  </button>
                  @if (!responseOpen()) {
                    @if (tool().result) {
                      <span class="qt-text-xs qt-text-secondary truncate flex-1">{{ responsePreview() }}</span>
                    } @else {
                      <span class="qt-text-xs qt-text-secondary">{{ pictures().length }} image{{ pictures().length > 1 ? 's' : '' }}</span>
                    }
                  }
                  @if (tool().result) {
                    <button type="button" class="p-1 qt-text-secondary hover:qt-text transition-colors" title="Copy response" aria-label="Copy response" (click)="copy(response(), 'Response copied to clipboard')">
                      <qt-icon name="copy" class="w-4 h-4" />
                    </button>
                  }
                </div>
                @if (responseOpen()) {
                  <div class="mt-2 qt-bg-default rounded p-3 border qt-border-default tool-response-content">
                    @if (isPicture() && pictures().length > 0) {
                      <div class="flex flex-wrap gap-2 mb-3">
                        @for (picture of pictures(); track picture.id) {
                          <div class="relative group/thumb overflow-hidden rounded border qt-border-default hover:qt-border-primary/50 transition-colors">
                            @if (missing().has(picture.id)) {
                              <ng-container [ngTemplateOutlet]="lostPicture" [ngTemplateOutletContext]="{ $implicit: picture }" />
                            } @else {
                              <div class="relative">
                                <qt-tool-thumbnail [picture]="picture" (opened)="pictureOpened.emit($event)" (lost)="mark($event)" />
                                <button
                                  type="button"
                                  class="absolute -top-1 -right-1 p-1 qt-bg-default border qt-border-default rounded qt-shadow-sm opacity-0 group-hover/thumb:opacity-100 transition-opacity z-10"
                                  title="Copy image" aria-label="Copy image"
                                  (click)="copyPicture(picture.filepath)"
                                >
                                  <qt-icon name="copy" class="w-3 h-3" />
                                </button>
                              </div>
                            }
                          </div>
                        }
                      </div>
                    }
                    @if (tool().result) {
                      <pre class="text-xs qt-text font-mono whitespace-pre-wrap break-words">{{ response() }}</pre>
                    }
                  </div>
                }
              </div>
            }

            @if (!isPicture() && pictures().length > 0) {
              <div class="flex flex-wrap gap-2 mt-3">
                @for (picture of pictures(); track picture.id) {
                  <div class="relative group/thumb overflow-hidden rounded border qt-border-default hover:qt-border-primary/50 transition-colors">
                    @if (missing().has(picture.id)) {
                      <ng-container [ngTemplateOutlet]="lostPicture" [ngTemplateOutletContext]="{ $implicit: picture }" />
                    } @else {
                      <qt-tool-thumbnail [picture]="picture" (opened)="pictureOpened.emit($event)" (lost)="mark($event)" />
                    }
                  </div>
                }
              </div>
            }

            <div class="qt-text-xs mt-2">{{ time() }}</div>
          </div>
        </div>
      </div>
    }
  `,
})
export class ToolMessage {
  readonly message = input.required<ToolMessageData>();
  /** Drawn inside a character's bubble: no row, no face, a compact heading. */
  readonly embedded = input(false);
  /** Whose card a standalone one is. Without one, the tool's glyph stands there. */
  readonly author = input<ToolMessageAuthor | null>(null);
  /** Who made the call, where there is no {@link author} to say it. */
  readonly characterName = input<string | null>(null);
  /** Offer "Try uncensored" on a picture, whatever became of it: a tamed one is a refusal no detector sees. */
  readonly retryable = input(false);

  readonly pictureOpened = output<{ src: string; filename: string; fileId: string }>();
  /** Redraw this picture on the uncensored desk: the message's id. */
  readonly tryUncensored = output<string>();
  /** The reference to a lost picture is gone. */
  readonly attachmentDeleted = output<string>();

  private readonly toasts = inject(ToastService);
  private readonly imagesHidden = inject(IMAGES_HIDDEN);

  protected readonly address = normalizePath;
  protected readonly requestOpen = signal(false);
  protected readonly responseOpen = signal(false);
  protected readonly missing = signal<ReadonlySet<string>>(new Set());
  /** Let go of here, and still in the message until it is read again. */
  private readonly gone = signal<ReadonlySet<string>>(new Set());

  protected readonly tool = computed(() => readToolResult(this.message().content));
  protected readonly notice = computed(
    () => buildWardrobeActionSummary(this.tool()) ?? buildInventoryActionSummary(this.tool()),
  );
  protected readonly info = computed(
    () => TOOL_INFO[this.tool().toolName!] ?? { displayName: this.tool().toolName, icon: '⚙️' },
  );
  protected readonly isPicture = computed(() => this.tool().toolName === 'generate_image');
  protected readonly pictures = computed(() =>
    (this.message().attachments ?? []).filter((file) => file.mimeType.startsWith('image/') && !this.gone().has(file.id)),
  );
  protected readonly whisper = computed(() => !!this.message().targetParticipantIds?.length);
  protected readonly authorPicture = computed(() => (this.imagesHidden() ? null : getAvatarSrc(this.author())));
  protected readonly actor = computed(() =>
    this.tool().initiatedBy === 'user'
      ? this.tool().operatorName || 'You'
      : this.author()?.name || this.characterName() || null,
  );
  protected readonly request = computed(() => formatRequestContent(this.tool()));
  protected readonly response = computed(() => formatResultContent(this.tool()));
  protected readonly requestPreview = computed(() => getPreviewText(this.request()));
  protected readonly responsePreview = computed(() => getPreviewText(this.response()));
  protected readonly time = computed(() => formatMessageTime(this.message().createdAt));

  protected mark(pictureId: string): void {
    this.missing.update((lost) => new Set(lost).add(pictureId));
  }

  protected unmark(pictureId: string): void {
    this.missing.update((lost) => new Set([...lost].filter((id) => id !== pictureId)));
  }

  protected async copy(text: string, said: string): Promise<void> {
    if (await copyText(text)) this.toasts.success(said);
    else this.toasts.error('Failed to copy to clipboard');
  }

  protected async copyPicture(filepath: string): Promise<void> {
    const copied = await copyImageToClipboard(normalizePath(filepath)).catch(() => false);
    if (copied) this.toasts.success('Image copied to clipboard');
    else this.toasts.error('Failed to copy image');
  }

  /** The placeholder has deleted it, by the one route that knows every picture (`/api/v1/images/<id>`). */
  protected letGo(pictureId: string): void {
    this.gone.update((gone) => new Set(gone).add(pictureId));
    this.attachmentDeleted.emit(pictureId);
  }
}
