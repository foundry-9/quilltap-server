import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal, type Signal } from '@angular/core';

import { THEME_CHOICES } from '@/lib/themes/engine/client';
import { seekFrames } from '@/lib/ui/seek-frames';
import { hookGroups } from '@/lib/ui/theme/hook-groups';

import { ThemeService } from '../../theme/theme.service';
import { PageTitle } from '../../ui/page-title';
import { SectionJump } from '../../ui/section-jump';
import { specimenHeadingId } from './hook-specimen';
import { InspectToggle } from './inspect/inspect-toggle';
import { InspectService } from './inspect/inspect.service';
import { SpecimenGallery, surfaceDomId, type GalleryMode, type StageTheme } from './specimen-gallery';

type ModeChoice = 'window' | 'light' | 'dark' | 'both';

const MODE_CHOICES: ReadonlyArray<{ value: ModeChoice; label: string }> = [
  { value: 'window', label: 'As the window' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'both', label: 'Side by side' },
];

/** The root's choice attributes (`data-qt-density`, …), kept current as the shown theme changes. */
function injectRootChoiceAttributes(): Signal<Record<string, string>> {
  const root = document.documentElement;
  const names = THEME_CHOICES.map((choice) => `data-qt-${choice.name}`);
  const read = () => {
    const next: Record<string, string> = {};
    for (const name of names) {
      const value = root.getAttribute(name);
      if (value !== null) next[name] = value;
    }
    return next;
  };
  const attributes = signal(read(), { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const observer = new MutationObserver(() => attributes.set(read()));
  observer.observe(root, { attributes: true, attributeFilter: names });
  inject(DestroyRef).onDestroy(() => observer.disconnect());
  return attributes;
}

/** Frames a reveal waits for the specimen to be drawn (a cleared search re-renders the gallery). */
const REVEAL_FRAMES = 30;

/** Each gallery needs an id of its own for its field and its sections. */
let nextId = 0;

/**
 * Calliope's specimen gallery: the theme-specimens workspace tab. The port of
 * `app/calliope/specimens/SpecimenGalleryView.tsx`.
 *
 * The chrome (title, search, the mode switch and the list of surfaces) wears
 * the house default, like the editor's panel, so a draft cannot make it
 * unreadable. The specimens wear whatever theme the window shows: the draft
 * being edited when the Atelier is previewing one, the theme worn otherwise.
 * The gallery only reads the preview; it never sets one.
 */
@Component({
  selector: 'qt-specimen-gallery-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InspectToggle, PageTitle, SectionJump, SpecimenGallery],
  host: { class: 'contents' },
  template: `
    <div
      data-theme="default"
      class="h-full overflow-y-auto qt-scroll-container qt-bg-default qt-text"
      [class.light]="windowMode() === 'light'"
      [class.dark]="windowMode() === 'dark'"
      data-testid="theme-specimens-panel"
      data-inspect-ignore=""
    >
      <div class="max-w-6xl mx-auto p-4 space-y-4 @container">
        <header class="space-y-1">
          <!-- The title's host has no box, so space-y-1 cannot reach the heading: the same margin, put on it. -->
          <qt-page-title class="*:mb-1" kind="theme-specimens" headingClass="qt-heading-2" />
          <p class="qt-text-small qt-text-secondary">Every hook a theme may dress, drawn in each of its variants and states and wearing @if (previewing()) {the draft <strong>{{ themeName() }}</strong>, as the Atelier previews it} @else {<strong>{{ themeName() }}</strong>, the theme you wear}. Hover and focus are not forced: point at a specimen, or Tab to it, to see them.</p>
        </header>

        <div class="qt-card p-3 flex items-center gap-3 flex-wrap sticky top-0 z-10" role="toolbar" aria-label="Finding and showing specimens">
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <label [attr.for]="searchId" class="sr-only">Search the specimens</label>
            <input
              [id]="searchId"
              type="search"
              class="qt-input qt-text-small min-w-0 flex-1"
              placeholder="Search by label or class name"
              [value]="query()"
              (input)="search($event)"
            />
          </div>
          <div role="radiogroup" aria-label="Mode the specimens are drawn in" class="flex">
            @for (choice of MODE_CHOICES; track choice.value) {
              <button
                type="button"
                role="radio"
                [attr.aria-checked]="modeChoice() === choice.value"
                class="qt-button qt-button-sm"
                [class.qt-button-primary]="modeChoice() === choice.value"
                [class.qt-button-secondary]="modeChoice() !== choice.value"
                (click)="modeChoice.set(choice.value)"
              >{{ choice.label }}</button>
            }
          </div>
          <qt-inspect-toggle />
        </div>
        <p class="sr-only" aria-live="polite">{{ query().trim() ? total() + ' hooks answer.' : '' }}</p>

        <div class="grid gap-4 @2xl:grid-cols-[13rem_minmax(0,1fr)] items-start">
          <qt-section-jump
            rootClass="qt-card p-2 @2xl:hidden"
            label="Go to a surface"
            emptyText="No surface answers."
            [options]="jumpOptions()"
            (jumped)="goTo($event)"
          />
          <nav aria-label="Surfaces" class="qt-card p-2 hidden @2xl:block @2xl:sticky @2xl:top-20 @2xl:max-h-[calc(100cqh-6rem)] @2xl:overflow-y-auto">
            @if (groups().length === 0) {
              <p class="qt-text-xs qt-text-muted p-2">No surface answers.</p>
            } @else {
              <ul class="space-y-0.5">
                @for (group of groups(); track group.surface) {
                  <li>
                    <button type="button" class="qt-button qt-button-ghost qt-button-sm w-full justify-between text-left" (click)="goTo(group.surface)">
                      <span class="truncate">{{ group.title }}</span>
                      <span class="qt-badge-secondary ml-2" [attr.aria-label]="group.hooks.length + ' hooks'">{{ group.hooks.length }}</span>
                    </button>
                  </li>
                }
              </ul>
            }
          </nav>
          <div class="min-w-0">
            <qt-specimen-gallery [query]="query()" [modes]="modes()" [stage]="stage()" [idPrefix]="baseId" />
          </div>
        </div>
      </div>
    </div>
  `,
})
export class SpecimenGalleryView {
  private readonly theme = inject(ThemeService);

  protected readonly baseId = `qt-specimens-${nextId++}`;
  protected readonly searchId = `${this.baseId}-search`;
  protected readonly MODE_CHOICES = MODE_CHOICES;

  protected readonly query = signal('');
  protected readonly modeChoice = signal<ModeChoice>('window');
  private readonly choiceAttributes = injectRootChoiceAttributes();

  protected readonly windowMode = computed<GalleryMode>(() => (this.theme.resolvedColorMode() === 'dark' ? 'dark' : 'light'));
  protected readonly modes = computed<readonly GalleryMode[]>(() => {
    const choice = this.modeChoice();
    if (choice === 'both') return ['light', 'dark'];
    return [choice === 'window' ? this.windowMode() : choice];
  });
  private readonly themeId = computed(() => this.theme.preview()?.themeId ?? this.theme.activeThemeId() ?? 'default');
  protected readonly stage = computed<StageTheme>(() => ({ themeId: this.themeId(), choiceAttributes: this.choiceAttributes() }));
  protected readonly previewing = computed(() => this.theme.preview() !== null);
  protected readonly themeName = computed(() => this.theme.availableThemes().find((t) => t.id === this.themeId())?.name ?? this.themeId());

  protected readonly groups = computed(() => hookGroups(this.query()));
  protected readonly total = computed(() => this.groups().reduce((n, group) => n + group.hooks.length, 0));
  protected readonly jumpOptions = computed(() =>
    this.groups().map((group) => ({ id: group.surface, label: group.title, note: `${group.hooks.length} hooks` })),
  );

  constructor() {
    // The inspector's "Show in the gallery".
    const unregister = inject(InspectService).registerGallery({ reveal: (className) => this.reveal(className) });
    inject(DestroyRef).onDestroy(unregister);
  }

  protected search(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected goTo(surface: string): void {
    const el = document.getElementById(surfaceDomId(this.baseId, surface));
    el?.scrollIntoView({ block: 'start' });
    el?.querySelector('h2')?.focus();
  }

  /** Clear the search, then bring the hook's specimen to view. */
  private reveal(className: string): void {
    this.query.set('');
    seekFrames(() => {
      const heading = document.getElementById(specimenHeadingId(className));
      if (!heading) return false;
      heading.scrollIntoView({ block: 'start' });
      heading.focus({ preventScroll: true });
      // Specimens above it are drawn as they come near (content-visibility), so the first scroll can land short:
      // scroll again until it stays put.
      let last = Number.NaN;
      seekFrames(() => {
        const top = heading.getBoundingClientRect().top;
        if (top === last) return true;
        last = top;
        heading.scrollIntoView({ block: 'start' });
        return false;
      }, REVEAL_FRAMES);
      return true;
    }, REVEAL_FRAMES);
  }
}
