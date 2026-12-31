import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { QueryClient, hashKey, injectMutation } from '@tanstack/angular-query';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import type { DeletedFromFilesResponse } from '@/lib/api/contract/responses';
import { queryKeys } from '@/lib/query/keys';
import { deletedText } from '@/lib/ui/still-filed-under';
import type { TagVisualStyle } from '@/lib/schemas/types';
import { DEFAULT_TAG_STYLE, mergeWithDefaultTagStyle } from '@/lib/tags/styles';
import { compareTitles } from '@/lib/utils/title-sort';

import { injectTags } from '../../../data/tags';
import { DeleteConfirmPopover } from '../../../ui/delete-confirm-popover';
import { ErrorAlert } from '../../../ui/error-alert';
import { glyphSvgRefusal } from '../../../ui/glyph-editor';
import { TagBadge } from '../../../ui/tag-badge';
import { ToastService } from '../../../ui/toast.service';
import { TagGlyphField } from './tag-glyph-field';

/** A tag as `GET /api/v1/tags` lists it, as far as the card reads one. */
interface TagRow {
  id: string;
  name: string;
  quickHide?: boolean;
  visualStyle?: TagVisualStyle | null;
  totalUsage?: number;
}

type TagPatch = { visualStyle?: TagVisualStyle | null; quickHide?: boolean };

/** A tag whose cached style is ahead of the server's: what to go back to, and the saves on their way. */
interface StyleEdit {
  /** The style as the server last had it. */
  saved: TagVisualStyle | null;
  /** The number of the save `saved` came from; 0 for the style before the first. */
  savedBy: number;
  /** The style on screen: what the next save is built from, and laid back over any list read meanwhile (#1062). */
  shown: TagVisualStyle | null;
  /** The number of the newest save sent. */
  latest: number;
  inFlight: number;
}

const EMPTY_TAGS: TagRow[] = [];
/** How long a colour rests before it is saved, so a drag across the picker is one save. */
const COLOR_SAVE_DELAY_MS = 500;

let nextCardId = 0;

/**
 * The Tags card: how each tag's badge looks, and every tag with its use and a
 * Delete.
 *
 * The list is the shared one (`injectTags`): the badges' styles and the
 * quick-hide menu read the same cache entry, so an edit patched into it here
 * shows everywhere at once and the server's answer follows.
 */
@Component({
  selector: 'qt-tags-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteConfirmPopover, ErrorAlert, TagBadge, TagGlyphField],
  host: { class: 'contents' },
  template: `
    @if (query.isLoading()) {
      <div class="qt-loading-state">
        <div class="qt-text-secondary">Loading settings...</div>
      </div>
    } @else if (loadFailure(); as message) {
      <qt-error-alert [message]="message" retryable (retried)="query.refetch()" />
    } @else {
      <div class="space-y-6">
        <div>
          <h2 class="qt-heading-3 mb-4">Tag Appearance</h2>
          <p class="qt-text-secondary mb-4">
            Map tags to custom emojis, SVG icons and colors. Tags without a custom style use the default gray border/background and show only the tag name.
          </p>

          <div class="space-y-4">
            <div class="flex flex-wrap items-end gap-3">
              <div class="flex-1 min-w-[200px]">
                <label class="qt-label mb-1" [attr.for]="selectId">Tag</label>
                <select
                  [id]="selectId"
                  class="qt-select w-full"
                  [disabled]="savingId() !== null || unstyled().length === 0"
                  (change)="selectedId.set($any($event.target).value)"
                >
                  <option value="" [selected]="selectedId() === ''">Select a tag</option>
                  @for (tag of unstyled(); track tag.id) {
                    <option [value]="tag.id" [selected]="selectedId() === tag.id">{{ tag.name }}</option>
                  }
                </select>
              </div>
              <button
                type="button"
                class="qt-button-primary"
                [disabled]="!selectedId() || savingId() !== null"
                (click)="addStyle()"
              >
                Add Style
              </button>
            </div>

            @if (styled().length > 0) {
              <div class="grid gap-4 grid-cols-1 landscape:grid-cols-3 lg:grid-cols-4">
                @for (row of styled(); track row.tag.id) {
                  @let tag = row.tag;
                  @let style = row.style;
                  @let saving = savingId() === tag.id;
                  <div class="border qt-border-default rounded-lg p-4 qt-bg-card qt-shadow-sm flex flex-col">
                    <div class="flex-1">
                      <div class="qt-text-primary">{{ tag.name }}</div>
                      <div class="qt-text-xs mt-2">Preview:</div>
                      <div class="mt-2 mb-4"><qt-tag-badge [tag]="tag" [styleOverride]="style" /></div>
                    </div>

                    <div class="space-y-3">
                      <qt-tag-glyph-field
                        [emoji]="style.emoji ?? ''"
                        [svg]="style.svg ?? ''"
                        [svgError]="svgErrors()[tag.id] ?? null"
                        (committed)="changeStyle(tag.id, $event)"
                      />

                      <div class="space-y-2 pt-1">
                        <label class="flex items-center gap-2 qt-text-label qt-text">
                          <input
                            type="checkbox"
                            class="qt-checkbox"
                            [checked]="style.emojiOnly"
                            [disabled]="saving || !(style.emoji || style.svg)"
                            (change)="changeStyle(tag.id, { emojiOnly: isChecked($event) })"
                          />
                          <span>Show icon only</span>
                        </label>

                        <label class="flex items-center gap-2 qt-text-label qt-text">
                          <input
                            type="checkbox"
                            class="qt-checkbox"
                            [checked]="style.bold"
                            [disabled]="saving"
                            (change)="changeStyle(tag.id, { bold: isChecked($event) })"
                          />
                          <span class="font-bold">Bold</span>
                        </label>

                        <label class="flex items-center gap-2 qt-text-label qt-text">
                          <input
                            type="checkbox"
                            class="qt-checkbox"
                            [checked]="style.italic"
                            [disabled]="saving"
                            (change)="changeStyle(tag.id, { italic: isChecked($event) })"
                          />
                          <span class="italic">Italic</span>
                        </label>

                        <label class="flex items-center gap-2 qt-text-label qt-text">
                          <input
                            type="checkbox"
                            class="qt-checkbox"
                            [checked]="style.strikethrough"
                            [disabled]="saving"
                            (change)="changeStyle(tag.id, { strikethrough: isChecked($event) })"
                          />
                          <span class="line-through">Strikethrough</span>
                        </label>

                        <div class="pt-2 mt-2 border-t border-dashed qt-border-default">
                          <label class="flex items-center gap-2 qt-text-label qt-text">
                            <input
                              type="checkbox"
                              class="qt-checkbox"
                              [checked]="tag.quickHide ?? false"
                              [disabled]="quickHideSavingId() === tag.id"
                              (change)="toggleQuickHide(tag, $event)"
                            />
                            <span>Enable quick-hide button</span>
                          </label>
                          <p class="qt-text-xs mt-1">Adds this tag to the navbar quick-hide controls.</p>
                        </div>
                      </div>

                      <label class="block qt-text-label qt-text">
                        Border + Font Color
                        <input
                          type="color"
                          class="qt-input mt-1 block h-10 w-full"
                          [value]="style.foregroundColor"
                          [disabled]="saving"
                          (input)="changeColor(tag.id, { foregroundColor: $any($event.target).value })"
                        />
                      </label>

                      <label class="block qt-text-label qt-text">
                        Background Color
                        <input
                          type="color"
                          class="qt-input mt-1 block h-10 w-full"
                          [value]="style.backgroundColor"
                          [disabled]="saving"
                          (input)="changeColor(tag.id, { backgroundColor: $any($event.target).value })"
                        />
                      </label>

                      <button
                        type="button"
                        class="w-full px-3 py-1.5 text-sm rounded-md qt-text-destructive border qt-border-destructive/30 hover:qt-bg-destructive/10 disabled:opacity-50"
                        [disabled]="saving"
                        (click)="removeStyle(tag.id)"
                      >
                        Remove Style
                      </button>
                    </div>
                  </div>
                }
              </div>
            } @else {
              <div class="qt-text-small border qt-border-default rounded-lg p-4 border-dashed">
                No custom tag styles yet. Select a tag above to add an emoji and colors.
              </div>
            }
          </div>
        </div>

        <div>
          <h2 class="qt-heading-3 mb-4">Tag Management</h2>
          <p class="qt-text-secondary mb-4">
            View all tags and their usage across your workspace. Delete tags you no longer need — they will be removed from all entities that use them.
          </p>

          @if (tags().length > 0) {
            <div class="border qt-border-default rounded-lg divide-y qt-divide-default">
              @for (tag of sorted(); track tag.id) {
                <div class="flex items-center justify-between px-4 py-3">
                  <div class="flex items-center gap-3 min-w-0">
                    <qt-tag-badge [tag]="tag" />
                    <span class="text-sm qt-text-secondary whitespace-nowrap">{{ usageLine(tag) }}</span>
                  </div>
                  <div class="relative flex-shrink-0 ml-3">
                    <button
                      type="button"
                      class="qt-button-secondary qt-button-sm hover:qt-text-destructive"
                      [disabled]="deleter.isPending()"
                      [attr.aria-label]="'Delete tag ' + tag.name"
                      [attr.aria-expanded]="confirmingId() === tag.id"
                      (click)="confirmingId.set(confirmingId() === tag.id ? null : tag.id)"
                    >
                      Delete
                    </button>
                    <qt-delete-confirm-popover
                      [open]="confirmingId() === tag.id"
                      [message]="deleteQuestion(tag)"
                      confirmLabel="Delete tag"
                      [deleting]="deleter.isPending()"
                      (cancelled)="confirmingId.set(null)"
                      (confirmed)="deleteTag(tag.id)"
                    />
                  </div>
                </div>
              }
            </div>
          } @else {
            <div class="qt-text-small border qt-border-default rounded-lg p-4 border-dashed">
              No tags exist yet. Tags are created when you assign them to characters, profiles, or other content.
            </div>
          }
        </div>
      </div>
    }
  `,
})
export class TagsCard {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  protected readonly selectId = `qt-tags-card-${++nextCardId}-style-tag`;
  /** The tag whose style is being saved. */
  protected readonly savingId = signal<string | null>(null);
  protected readonly quickHideSavingId = signal<string | null>(null);
  protected readonly selectedId = signal('');
  protected readonly confirmingId = signal<string | null>(null);
  /** The server's refusal of a tag's SVG, shown under its box until the next save. */
  protected readonly svgErrors = signal<Record<string, string>>({});

  private readonly colorTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Colour edits waiting on the delay, per tag. Only these fields are pending;
   * the rest of the style is read from the cache when the save goes out, so a
   * Bold ticked meanwhile is not overwritten by a stale copy (#251).
   */
  private readonly pendingColors = new Map<string, Partial<TagVisualStyle>>();
  /** Tags with a style shown but not yet saved, so a refused save can be undone (#897). */
  private readonly styleEdits = new Map<string, StyleEdit>();
  /** A refused save wants the list read again, once no tag has a style left unsaved (#1062). */
  private refreshOwed = false;

  protected readonly query = injectTags<TagRow>();
  protected readonly tags = computed(() => this.query.data() ?? EMPTY_TAGS);
  protected readonly loadFailure = computed(() => {
    const error = this.query.error();
    return error && !this.query.data() ? apiErrorMessage(error, 'The tags could not be loaded.') : null;
  });
  protected readonly styled = computed(() =>
    this.tags().flatMap((tag) => (tag.visualStyle ? [{ tag, style: mergeWithDefaultTagStyle(tag.visualStyle) }] : [])),
  );
  protected readonly unstyled = computed(() => this.tags().filter((tag) => !tag.visualStyle));
  protected readonly sorted = computed(() => [...this.tags()].sort((a, b) => compareTitles(a.name, b.name)));

  private readonly updater = injectMutation(() => ({
    mutationFn: ({ tagId, patch }: { tagId: string; patch: TagPatch }) => this.putTag(tagId, patch),
  }));
  protected readonly deleter = injectMutation(() => ({
    mutationFn: (tagId: string) => apiFetch<DeletedFromFilesResponse>(`/api/v1/tags/${tagId}`, { method: 'DELETE' }),
  }));

  constructor() {
    const listHash = hashKey(queryKeys.tags.list());
    // Heard as the answer is written, before any badge is drawn from it. `manual` is a patch, not an answer.
    const unsubscribe = this.queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.query.queryHash !== listHash) return;
      if (event.action.type === 'success' && !event.action.manual) this.layUnsavedStylesBack();
    });

    // A closed or reloaded page never runs the destroy hook (#1061).
    const onPageHide = () => this.savePendingColors();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') this.savePendingColors();
    };
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibility);

    inject(DestroyRef).onDestroy(() => {
      unsubscribe();
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibility);
      this.savePendingColors();
    });
  }

  private putTag(tagId: string, patch: TagPatch, keepalive = false): Promise<{ tag: TagRow }> {
    return apiFetch<{ tag: TagRow }>(`/api/v1/tags/${tagId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
      ...(keepalive && { keepalive }),
    });
  }

  protected isChecked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected usageLine(tag: TagRow): string {
    const usage = tag.totalUsage ?? 0;
    return usage > 0 ? `Used ${usage} time${usage !== 1 ? 's' : ''}` : 'Unused';
  }

  protected deleteQuestion(tag: TagRow): string {
    const usage = tag.totalUsage ?? 0;
    return usage > 0
      ? `Delete "${tag.name}"? It will be removed from ${usage} item${usage !== 1 ? 's' : ''}.`
      : `Delete "${tag.name}"?`;
  }

  // --- Styles --------------------------------------------------------------------

  protected addStyle(): void {
    const id = this.selectedId();
    if (!id) return;
    void this.saveStyle(id, { ...DEFAULT_TAG_STYLE });
    this.selectedId.set('');
  }

  protected removeStyle(id: string): void {
    // A pending colour goes with it
    this.takePendingColors(id);
    void this.saveStyle(id, null);
  }

  protected changeStyle(id: string, updates: Partial<TagVisualStyle>): void {
    // An immediate save carries any colour still waiting on its delay, so the
    // delayed one cannot land afterwards and undo this change (#251).
    const edit = this.beginStyleEdit(id);
    const pending = this.takePendingColors(id);
    const next: TagVisualStyle = { ...mergeWithDefaultTagStyle(edit.shown), ...pending, ...updates };
    this.drawStyle(id, edit, next);
    void this.saveStyle(id, next);
  }

  /** A colour from the picker: drawn at once, saved when it has rested. */
  protected changeColor(id: string, updates: Partial<TagVisualStyle>): void {
    const edit = this.beginStyleEdit(id);
    const pending = { ...this.pendingColors.get(id), ...updates };
    this.pendingColors.set(id, pending);
    this.drawStyle(id, edit, { ...mergeWithDefaultTagStyle(edit.shown), ...pending });

    clearTimeout(this.colorTimers.get(id));
    this.colorTimers.set(
      id,
      setTimeout(() => this.savePendingColor(id), COLOR_SAVE_DELAY_MS),
    );
  }

  private savePendingColor(id: string, leaving = false): void {
    const colors = this.takePendingColors(id);
    void this.saveStyle(id, { ...mergeWithDefaultTagStyle(this.beginStyleEdit(id).shown), ...colors }, leaving);
  }

  /** The card or the page is going, or the page is hidden: send every colour still waiting on its delay (#897). */
  private savePendingColors(): void {
    for (const id of [...this.pendingColors.keys()]) {
      // With no cached style to lay the colour over, a save would put the defaults in place of the rest.
      if (this.cachedStyle(id)) this.savePendingColor(id, true);
      else this.takePendingColors(id);
    }
  }

  /**
   * Save a tag's style. A refused one goes back to what the server last had.
   * `leaving` is for a card being destroyed and a page being hidden or closed:
   * the request outlives the page, goes out without the mutation, whose
   * observer may be being torn down, and a success goes unsaid.
   */
  private async saveStyle(id: string, visualStyle: TagVisualStyle | null, leaving = false): Promise<void> {
    const edit = this.beginStyleEdit(id);
    const save = ++edit.latest;
    edit.inFlight++;
    this.savingId.set(id);
    try {
      const patch: TagPatch = { visualStyle };
      const { tag } = await (leaving ? this.putTag(id, patch, true) : this.updater.mutateAsync({ tagId: id, patch }));

      // An older save answered late does not replace a newer one's answer.
      if (save > edit.savedBy) {
        edit.saved = tag.visualStyle ?? null;
        edit.savedBy = save;
      }
      this.settleStyleEdit(id, edit, save);
      this.svgErrors.update(({ [id]: _cleared, ...rest }) => rest);
      if (!leaving) this.toasts.success('Tag style saved');
    } catch (error) {
      const refusal = glyphSvgRefusal(error);
      if (refusal) this.svgErrors.update((errors) => ({ ...errors, [id]: refusal }));
      // The restore is made here, not left to the refetch, which may fail as the save did.
      if (this.settleStyleEdit(id, edit, save)) this.refreshOwed = true;
      this.toasts.error(apiErrorMessage(error, 'An error occurred'));
    } finally {
      this.refreshList();
      this.savingId.set(null);
    }
  }

  /** Note the saved style before the first unsaved change is drawn over it. */
  private beginStyleEdit(id: string): StyleEdit {
    let edit = this.styleEdits.get(id);
    if (!edit) {
      const saved = this.cachedStyle(id) ?? null;
      edit = { saved, savedBy: 0, shown: saved, latest: 0, inFlight: 0 };
      this.styleEdits.set(id, edit);
    }
    return edit;
  }

  /**
   * A save has its answer: show the server's style, keeping the preview of any
   * colour still waiting on its delay. While a newer save is out, its style
   * stays on screen instead. True when nothing of the tag's is left unsaved.
   */
  private settleStyleEdit(id: string, edit: StyleEdit, save: number): boolean {
    edit.inFlight--;
    const pending = this.pendingColors.get(id);
    if (save === edit.latest || edit.inFlight === 0) {
      this.drawStyle(id, edit, edit.saved && pending ? { ...edit.saved, ...pending } : edit.saved);
    }
    const settled = edit.inFlight === 0 && !pending;
    if (settled) this.styleEdits.delete(id);
    return settled;
  }

  /** Show a style that may be ahead of the server's. */
  private drawStyle(id: string, edit: StyleEdit, style: TagVisualStyle | null): void {
    edit.shown = style;
    this.patchCached(id, { visualStyle: style });
  }

  /** The list was read again: its styles do not replace the unsaved ones on screen (#1062). */
  private layUnsavedStylesBack(): void {
    for (const [id, edit] of this.styleEdits) this.patchCached(id, { visualStyle: edit.shown });
  }

  /**
   * After a save's answer: read the list again if a refused save asked for it
   * and nothing is left unsaved. A read already on its way may be older than
   * the save just answered, so that one is always started afresh.
   */
  private refreshList(): void {
    const queryKey = queryKeys.tags.list();
    const settled = this.styleEdits.size === 0;
    if (!(this.refreshOwed && settled) && this.queryClient.isFetching({ queryKey }) === 0) return;
    if (settled) this.refreshOwed = false;
    void this.queryClient.invalidateQueries({ queryKey });
  }

  /** Take a tag's pending colour edits off the delay, to be sent now. */
  private takePendingColors(id: string): Partial<TagVisualStyle> {
    clearTimeout(this.colorTimers.get(id));
    this.colorTimers.delete(id);
    const pending = this.pendingColors.get(id) ?? {};
    this.pendingColors.delete(id);
    return pending;
  }

  // --- Quick-hide and deleting -----------------------------------------------------

  protected async toggleQuickHide(tag: TagRow, event: Event): Promise<void> {
    const box = event.target as HTMLInputElement;
    const quickHide = box.checked;
    // The box shows what is saved: it turns when the server has answered, and
    // not at all when the save fails.
    box.checked = tag.quickHide ?? false;
    this.quickHideSavingId.set(tag.id);
    try {
      const saved = await this.updater.mutateAsync({ tagId: tag.id, patch: { quickHide } });
      this.patchCached(tag.id, { quickHide: saved.tag.quickHide });
      this.toasts.success('Quick-hide setting saved');
    } catch (error) {
      const message = apiErrorMessage(error, 'Failed to update quick-hide');
      console.error('Error toggling quick-hide', { error: message });
      this.toasts.error(message);
    } finally {
      this.quickHideSavingId.update((current) => (current === tag.id ? null : current));
    }
  }

  protected async deleteTag(id: string): Promise<void> {
    try {
      const { owedBy } = await this.deleter.mutateAsync(id);
      // Nothing is left to save a waiting colour to
      this.takePendingColors(id);
      this.styleEdits.delete(id);
      this.toasts.success(deletedText('Tag deleted', 'tag', owedBy));
      this.confirmingId.set(null);
      // Every reader of the tag list refreshes from the one entry, which pays any refresh owed
      if (this.styleEdits.size === 0) this.refreshOwed = false;
      await this.query.refetch();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to delete tag'));
    }
  }

  // --- The cached list ---------------------------------------------------------------

  /** Patch one tag in the cached list (the edits show at once; the server's answer follows). */
  private patchCached(id: string, patch: Partial<TagRow>): void {
    this.queryClient.setQueryData<{ tags: TagRow[] }>(
      queryKeys.tags.list(),
      (list) => list && { ...list, tags: list.tags.map((tag) => (tag.id === id ? { ...tag, ...patch } : tag)) },
    );
  }

  /** The tag's style as the cache holds it right now. */
  private cachedStyle(id: string): TagVisualStyle | null | undefined {
    return this.queryClient.getQueryData<{ tags?: TagRow[] }>(queryKeys.tags.list())?.tags?.find((tag) => tag.id === id)
      ?.visualStyle;
  }
}
