import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';

import { characterAvatarSrc } from '@/lib/characters/avatar-src';
import { chooseDensity, DENSITIES, TITLE_MEASURE_MAX_PX, type BreadcrumbDensity } from '@/lib/ui/salon/breadcrumb';

import { IMAGES_HIDDEN } from '../../ui/avatar';
import { copyToClipboard } from '../../ui/copy-to-clipboard';
import { Icon } from '../../ui/icon';
import { Tooltip, TooltipContent } from '../../ui/tooltip';
import { SalonPictures } from './salon-pictures';
import { SalonSession } from './salon-session';
import { SalonSlot } from './salon-slot';

/** The most room a shortened name takes; past it the name is cut off on screen, not in the text. */
const SHORT_NAME_REM = 3;

/**
 * The chat's header in the page toolbar: its project, its company, its
 * backdrop and its title. The names shorten as the room for them does. The
 * widths are taken from a copy of the row at each density, laid out unseen.
 */
@Component({
  selector: 'qt-chat-breadcrumb',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgTemplateOutlet, SalonSlot, Tooltip, TooltipContent],
  host: { class: 'contents' },
  template: `
    <div #container class="hidden md:flex relative items-center gap-2 text-sm min-w-0 w-full overflow-hidden">
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: density(), measuring: false }" />
      @for (each of densities; track each) {
        <div
          #measure
          class="absolute left-0 top-0 flex items-center gap-2 w-max invisible pointer-events-none whitespace-nowrap"
          aria-hidden="true"
          inert
        >
          <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: each, measuring: true }" />
        </div>
      }
    </div>

    <ng-template #row let-density let-measuring="measuring">
      @if (project() || characters().length > 0) {
        <span class="flex items-center gap-2 min-w-0 overflow-hidden">
          @if (project(); as project) {
            <ng-container
              [ngTemplateOutlet]="named"
              [ngTemplateOutletContext]="{ density, measuring, name: project.name, label: 'Project: ' + project.name, hint: 'Click to open project', href: '/projects/' + project.id, face: null }"
            />
            <span class="qt-text-muted flex-shrink-0">/</span>
          }
          @for (character of characters(); track character.id) {
            <ng-container
              [ngTemplateOutlet]="named"
              [ngTemplateOutletContext]="{ density, measuring, name: character.name, label: character.name, hint: 'Click to open character', href: '/aurora/' + character.id + '?section=history', face: character }"
            />
            <span class="qt-text-muted flex-shrink-0">/</span>
          }
        </span>
      }
      @if (session.backdrop(); as backdrop) {
        <qt-tooltip [content]="measuring ? null : 'Click to display background'" placement="bottom" class="flex-shrink-0">
          <button
            type="button"
            class="flex-shrink-0 rounded overflow-hidden hover:ring-2 hover:ring-primary/50 transition-all"
            aria-label="Display story background"
            (click)="pictures.view(backdrop.url, backdrop.filename || 'story_background.png', backdrop.fileId || undefined)"
          >
            <img [src]="backdrop.url" alt="" class="w-8 h-5 object-cover" />
          </button>
        </qt-tooltip>
      }
      <qt-salon-slot piece="concierge-badge" />
      <qt-tooltip [content]="measuring ? null : title()" placement="bottom" class="min-w-32 shrink-[1000]">
        <a
          [href]="'/salon/' + session.chatId()"
          class="qt-text-primary truncate min-w-0 hover:qt-text transition-colors"
          [style.max-width.px]="measuring ? titleMax : null"
          [style.display]="measuring ? 'inline-block' : null"
          >{{ title() }}</a
        >
      </qt-tooltip>
      <button
        type="button"
        class="flex-shrink-0 inline-flex items-center justify-center min-w-6 min-h-6 qt-text-muted hover:qt-text transition-colors"
        aria-label="Copy conversation ID"
        [title]="id.copied() ? 'Copied!' : copyTitle()"
        (click)="id.copy(session.chatId())"
      >
        <qt-icon [name]="id.copied() ? 'check' : 'copy'" class="w-4 h-4" />
      </button>
    </ng-template>

    <ng-template
      #named
      let-density="density"
      let-measuring="measuring"
      let-name="name"
      let-label="label"
      let-hint="hint"
      let-href="href"
      let-face="face"
    >
      <qt-tooltip placement="bottom" class="flex-shrink-0">
        <a
          [href]="href"
          class="inline-flex items-center gap-1.5 qt-text-secondary hover:qt-text transition-colors flex-shrink-0"
          [attr.aria-label]="density === 'avatar' ? label : null"
        >
          @if (!face) {
            <qt-icon name="folder" class="w-4 h-4" />
          } @else if (face.avatarUrl) {
            <img [src]="face.avatarUrl" alt="" class="w-5 h-5 rounded-full object-cover flex-shrink-0" />
          } @else {
            <span class="w-5 h-5 rounded-full qt-bg-muted flex items-center justify-center flex-shrink-0" aria-hidden="true">
              <span class="text-xs font-medium qt-text-secondary">{{ name.charAt(0).toUpperCase() }}</span>
            </span>
          }
          @if (density !== 'avatar') {
            <!-- Whole in the text at every width, so what is read out is what is shown. -->
            <span class="truncate" [style.max-width.rem]="density === 'abbrev' ? shortNameRem : null">{{ name }}</span>
          }
        </a>
        @if (density !== 'full' && !measuring) {
          <ng-template qtTooltipContent>
            <div class="qt-tooltip-body">
              <p class="qt-tooltip-title">{{ name }}</p>
              <p class="qt-tooltip-hint">{{ hint }}</p>
            </div>
          </ng-template>
        }
      </qt-tooltip>
    </ng-template>
  `,
})
export class ChatBreadcrumb {
  protected readonly session = inject(SalonSession);
  protected readonly pictures = inject(SalonPictures);
  private readonly imagesHidden = inject(IMAGES_HIDDEN);
  protected readonly id = copyToClipboard();
  protected readonly densities = DENSITIES;
  protected readonly titleMax = TITLE_MEASURE_MAX_PX;
  protected readonly shortNameRem = SHORT_NAME_REM;

  protected readonly density = signal<BreadcrumbDensity>('full');
  protected readonly title = computed(() => this.session.chat()?.title ?? '');
  protected readonly copyTitle = computed(() => `Copy this conversation's ID (${this.session.chatId()}) to the clipboard`);
  protected readonly project = computed(() => {
    const chat = this.session.chat();
    return chat?.projectId && chat.projectName ? { id: chat.projectId, name: chat.projectName } : null;
  });
  /** The company as the room knows it: a disguised seat by its disguise. */
  protected readonly characters = computed(() =>
    this.session.llmCharacters().map((character) => {
      const seat = this.session.chat()?.participants.find((p) => p.character?.id === character.id);
      const shown = seat ? (this.session.shownCharacter(seat.id) ?? character) : character;
      return { id: shown.id, name: shown.name, avatarUrl: this.imagesHidden() ? null : characterAvatarSrc(shown) };
    }),
  );

  private readonly container = viewChild.required<ElementRef<HTMLElement>>('container');
  private readonly measures = viewChildren<ElementRef<HTMLElement>>('measure');

  constructor() {
    let observer: ResizeObserver | null = null;
    inject(DestroyRef).onDestroy(() => observer?.disconnect());
    afterRenderEffect(() => {
      const container = this.container().nativeElement;
      const measures = this.measures().map((copy) => copy.nativeElement);
      observer?.disconnect();
      if (measures.length < DENSITIES.length || typeof ResizeObserver === 'undefined') return;
      observer = new ResizeObserver(() => {
        // Nothing to fit while the row is not drawn (a narrow window, a hidden tab).
        if (container.clientWidth === 0) return;
        const [full, abbrev, avatar] = measures.map((copy) => copy.scrollWidth);
        this.density.set(chooseDensity(container.clientWidth, { full, abbrev, avatar }));
      });
      for (const element of [container, ...measures]) observer.observe(element);
    });
  }
}
