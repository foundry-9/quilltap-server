import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../../../data/realtime.service';
import { injectTags } from '../../../data/tags';
import { clickOutside } from '../../../ui/click-outside';
import { Icon } from '../../../ui/icon';
import { TagBadge } from '../../../ui/tag-badge';
import { ToastService } from '../../../ui/toast.service';

export interface Tag {
  id: string;
  name: string;
  createdAt?: string;
  quickHide?: boolean;
}

/** What may be tagged: a character, or a connection profile. */
export type TaggedEntity = 'character' | 'profile';

const JSON_POST = { method: 'POST', headers: { 'Content-Type': 'application/json' } } as const;
const NO_TAGS: Tag[] = [];

/**
 * Shows an entity's tags, adds one (an existing tag by suggestion, or a new one
 * by name) and removes one, each saved at once. The character page and the
 * connection profile editor embed it.
 *
 * @example
 * <qt-tag-editor entityType="character" [entityId]="character().id" (tagsChange)="tags.set($event)" />
 */
@Component({
  selector: 'qt-tag-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, TagBadge],
  host: { class: 'contents' },
  template: `
    <div class="space-y-2">
      <span class="qt-label">Tags</span>

      <div class="inline-flex flex-wrap gap-2 w-auto">
        @for (tag of tags(); track tag.id) {
          <qt-tag-badge [tag]="tag" removable [disabled]="busy()" (removed)="removeTag(tag.id)" />
        }

        @if (!adding()) {
          <button
            type="button"
            class="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium qt-bg-muted qt-text qt-hover-accent focus:outline-none disabled:opacity-50"
            [disabled]="busy()"
            (click)="startAdding()"
          >
            + Add Tag
          </button>
        } @else {
          <div class="relative inline-flex items-center gap-1">
            <input
              #field
              type="text"
              class="qt-input py-1 px-3 qt-shadow-sm focus:border-transparent"
              placeholder="Add a tag..."
              aria-label="Add a tag"
              [value]="typed()"
              [disabled]="busy()"
              (input)="typed.set(field.value)"
              (focus)="suggesting.set(true)"
              (keydown)="onKeydown($event)"
            />
            <button
              type="button"
              class="inline-flex items-center justify-center w-5 h-5 qt-text-secondary hover:qt-text focus:outline-none disabled:opacity-50"
              aria-label="Cancel adding tag"
              [disabled]="busy()"
              (click)="cancelAdding()"
            >
              <qt-icon name="close" class="w-4 h-4" />
            </button>

            @if (suggesting() && (suggestions().length > 0 || typedName())) {
              <div
                #menu
                class="absolute z-10 top-full left-0 mt-1 qt-bg-card border qt-border-input rounded-md qt-shadow-lg max-h-60 overflow-y-auto"
              >
                @if (suggestions().length > 0) {
                  <ul class="py-1">
                    @for (tag of suggestions(); track tag.id) {
                      <li>
                        <button
                          type="button"
                          class="w-full px-4 py-2 text-left qt-text-small qt-hover-accent qt-text disabled:opacity-50 whitespace-nowrap"
                          [disabled]="busy()"
                          (click)="addTag(tag.name)"
                        >
                          {{ tag.name }}
                        </button>
                      </li>
                    }
                  </ul>
                } @else {
                  <div class="py-2 px-4">
                    <button
                      type="button"
                      class="text-left qt-text-small qt-text-brand hover:qt-text-brand/80 disabled:opacity-50 whitespace-nowrap"
                      [disabled]="busy()"
                      (click)="addTag(typed())"
                    >
                      Create "{{ typedName() }}"
                    </button>
                  </div>
                }
              </div>
            }
          </div>
        }
      </div>

      @if (adding()) {
        <p class="qt-text-xs">Press Enter to add a tag, or select from suggestions. Press Esc to cancel.</p>
      }
    </div>
  `,
})
export class TagEditor {
  readonly entityType = input.required<TaggedEntity>();
  readonly entityId = input.required<string>();

  /** The entity's tags, each time they are read or changed. */
  readonly tagsChange = output<Tag[]>();

  protected readonly typed = signal('');
  protected readonly typedName = computed(() => this.typed().trim());
  protected readonly suggesting = signal(false);
  protected readonly adding = signal(false);
  protected readonly busy = signal(false);

  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private readonly menu = viewChild<ElementRef<HTMLElement>>('menu');
  private readonly injector = inject(Injector);
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  /** Connection profiles are served from `/api/v1/connection-profiles`; there is no `/api/v1/profiles` route (Bug 74). */
  private readonly entity = computed(() => {
    const id = this.entityId();
    return this.entityType() === 'character'
      ? { basePath: `/api/v1/characters/${id}`, characterId: id }
      : { basePath: `/api/v1/connection-profiles/${id}`, characterId: null };
  });

  private readonly query = injectQuery(() => {
    const { basePath } = this.entity();
    return {
      queryKey: queryKeys.tags.ofEntity(basePath),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ tags?: Tag[] }>(`${basePath}?action=get-tags`, { signal }),
      enabled: Boolean(this.entityId()),
      // Read every time it is drawn: tags also change by paths that never touch this key.
      staleTime: 0,
    };
  });
  protected readonly tags = computed(() => this.query.data()?.tags ?? NO_TAGS);

  /** Every tag, for the suggestions, read once the field is focused. */
  private readonly allTags = injectTags<Tag>(() => ({ enabled: this.suggesting() }));
  protected readonly suggestions = computed(() => {
    const typed = this.typed().toLowerCase();
    const own = new Set(this.tags().map((tag) => tag.id));
    return (this.allTags.data() ?? NO_TAGS).filter((tag) => tag.name.toLowerCase().includes(typed) && !own.has(tag.id));
  });

  constructor() {
    effect(() => {
      const data = this.query.data();
      if (data) this.tagsChange.emit(data.tags ?? []);
    });
    // The hint for a character marks its lists and page stale, not this key: another window's change is read here (#874).
    inject(RealtimeService).onTopic(
      'characters',
      () => {
        const { basePath, characterId } = this.entity();
        if (characterId !== null) void this.queryClient.invalidateQueries({ queryKey: queryKeys.tags.ofEntity(basePath) });
      },
      () => this.entity().characterId,
    );
    clickOutside({
      element: () => this.menu()?.nativeElement,
      onClickOutside: () => this.suggesting.set(false),
      exclude: () => [this.field()?.nativeElement],
    });
  }

  protected startAdding(): void {
    this.adding.set(true);
    afterNextRender(() => this.field()?.nativeElement.focus(), { injector: this.injector });
  }

  protected cancelAdding(): void {
    this.typed.set('');
    this.suggesting.set(false);
    this.adding.set(false);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      const first = this.suggestions()[0];
      if (first) void this.addTag(first.name);
      else if (this.typedName()) void this.addTag(this.typed());
    } else if (event.key === 'Escape') {
      this.cancelAdding();
    }
  }

  protected async addTag(name: string): Promise<void> {
    if (!name.trim() || this.busy()) return;
    const entity = this.entity();
    this.busy.set(true);
    try {
      // Make the tag, or find it by its name, then attach it.
      const { tag } = await apiFetch<{ tag: Tag }>('/api/v1/tags', {
        ...JSON_POST,
        body: JSON.stringify({ name: name.trim() }),
      });
      // It may be new: every reader of the tag list reads again.
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.tags.list() });
      await apiFetch(`${entity.basePath}?action=add-tag`, { ...JSON_POST, body: JSON.stringify({ tagId: tag.id }) });
      // A hint may have had the tags read again already, with this one among them.
      this.keep(entity, (tags) => [...tags.filter((own) => own.id !== tag.id), tag]);
      this.cancelAdding();
    } catch (error) {
      console.error('Error adding tag:', { error: getErrorMessage(error) });
      this.toasts.error('Failed to add tag. Please try again.');
    } finally {
      this.busy.set(false);
    }
  }

  protected async removeTag(tagId: string): Promise<void> {
    if (this.busy()) return;
    const entity = this.entity();
    this.busy.set(true);
    try {
      await apiFetch(`${entity.basePath}?action=remove-tag`, { ...JSON_POST, body: JSON.stringify({ tagId }) });
      this.keep(entity, (tags) => tags.filter((tag) => tag.id !== tagId));
    } catch (error) {
      console.error('Error removing tag:', { error: getErrorMessage(error) });
      this.toasts.error('Failed to remove tag. Please try again.');
    } finally {
      this.busy.set(false);
    }
  }

  /** Makes the change in the tags held, and has whatever else shows a character's tags read again: the shelf behind its page is still mounted (#874). */
  private keep({ basePath, characterId }: { basePath: string; characterId: string | null }, change: (tags: Tag[]) => Tag[]): void {
    this.queryClient.setQueryData<{ tags?: Tag[] }>(queryKeys.tags.ofEntity(basePath), (previous) => ({
      tags: change(previous?.tags ?? NO_TAGS),
    }));
    if (characterId === null) return;
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.lists });
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(characterId) });
  }
}
