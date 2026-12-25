import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  forwardRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
  type Signal,
} from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { DraftDetail, DraftExportForm, DraftInstallResult } from '@/lib/themes/drafts/types';
import {
  EDITOR_GROUPS,
  buildPreview,
  draftResources,
  filterPrimitiveRows,
  isFiltering,
  primitiveRows,
  sectionViews,
  tokenLocation,
  tokenRowDomId,
  type EditorFilter,
  type EditorLevel,
  type EditorMode,
} from '@/lib/themes/editor-model';
import { seekFrames } from '@/lib/ui/seek-frames';
import { assetSectionViews } from '@/lib/ui/theme-editor/assets-model';
import { exportThemeDraft, installThemeDraft, themeDraftAction } from '@/lib/ui/theme-editor/drafts-client';
import type { EditorBridge } from '@/lib/ui/theme-inspect/inspect-mode';
import { paneOfTab } from '@/lib/workspace/workspace-reducer';

import { draftOf } from '../../data/draft';
import { triggerDownload } from '../../data/file-download';
import { ThemeService } from '../../theme/theme.service';
import type { ComposerSeed } from '../../ui/help-chat-composer';
import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { SectionJump } from '../../ui/section-jump';
import { ToastService } from '../../ui/toast.service';
import { injectWorkspaceTabId, tabCloseGuard } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { InspectService } from '../theme-specimens/inspect/inspect.service';
import { injectOpenSpecimenGallery } from '../theme-specimens/open-gallery-button';
import { DetailsSection } from './assets/details-section';
import { FilesPanel } from './assets/files-panel';
import { FontsSection } from './assets/fonts-section';
import { IconsSection } from './assets/icons-section';
import { ImagesSection } from './assets/images-section';
import { StylesSection, type StylesStatus } from './assets/styles-section';
import { CalliopePanel } from './calliope/calliope-panel';
import { CALLIOPE_HAND_OFF, type CalliopeHandOff } from './calliope/hand-off';
import { ProposalActions } from './calliope/proposal-actions';
import { DRAFT_RESOURCES } from './controls/control';
import { checkedOf, mintId, openOf, valueOf } from './dom';
import { DraftHeader, DraftIssueList } from './draft-header';
import { DraftOperations, DraftSaver, UNSAVED, cssOf, descriptionOf, nameOf, tokensOf, type DraftField } from './draft-saver';
import { DraftEditing } from './editing';
import { PrimitivesPanel } from './primitives-panel';
import { ChoicesCard, TokenSection, tokenRowSlotId } from './section-cards';

/** The section open when a draft is first shown: the first with essentials. */
const FIRST_SECTION = EDITOR_GROUPS.find((group) => group.essential.length > 0)?.id;

const LEVELS = [
  { level: 'essentials', label: 'Essentials' },
  { level: 'components', label: 'Components' },
] as const;

/** Frames "Write CSS for this" waits for the stylesheet editor to mount before it gives up. */
const WRITE_CSS_FRAMES = 60;

/** Frames `goToToken` waits for a row to mount before it gives up. */
const GO_TO_TOKEN_FRAMES = 30;

/** Input types with no text being typed, whose Undo is the editor's. */
const NO_OWN_UNDO = ['button', 'checkbox', 'color', 'radio', 'range', 'reset', 'submit', 'file', 'image'];

/** Whether a key press belongs to a field with its own undo (text being typed). */
function hasOwnUndo(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !NO_OWN_UNDO.includes(target.type);
}

/** `set` with `id` in it or not: the same set when that is so already. */
function withMembership(set: ReadonlySet<string>, id: string, member: boolean): ReadonlySet<string> {
  if (set.has(id) === member) return set;
  const next = new Set(set);
  if (member) next.add(id);
  else next.delete(id);
  return next;
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** What an install did, in a sentence. */
function installedText(result: DraftInstallResult): string {
  const images = Object.keys(result.conversion.converted).length;
  const fonts = Object.keys(result.fontConversion ?? {}).length;
  const converted = [
    images > 0 ? `${plural(images, 'image', 'images')} converted to WebP` : '',
    fonts > 0 ? `${plural(fonts, 'font', 'fonts')} converted to WOFF2` : '',
  ].filter(Boolean);
  const leftOut = result.leftOut.length > 0 ? ` Left out as unused: ${result.leftOut.join(', ')}.` : '';
  return `Installed as version ${result.version}${converted.length > 0 ? `, with ${converted.join(' and ')}` : ''}. The draft carries on at ${result.draftVersion}, keeping its originals.${leftOut}`;
}

/**
 * Editing one draft.
 *
 * Holds the draft's tokens (`DraftEditing`), previews them app-wide through
 * the theme service's preview slot (the worn theme and the stored preference
 * untouched), and saves them (`DraftSaver`) with debounced PUTs carrying the
 * revision they were edited on. A stale revision reloads the draft, sets the
 * unsaved edits aside and says so. While an edit is unsaved, what the server
 * holds of that field is not shown over it.
 * A save that fails keeps the edit and is tried again; install, export and
 * every operation wait for it. Leaving (the back button, a draft switch or the
 * tab closing) sends what is unsaved and clears the preview; the back button
 * and the tab ask first when it could not be saved.
 *
 * The tokens are laid out by level and registry group: a list of sections to
 * jump to, a search and a "changed only" filter that look across every level,
 * the choices at the top, and undo and redo for the session. Rows mount only
 * near the viewport.
 */
@Component({
  selector: 'qt-draft-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CalliopePanel,
    ChoicesCard,
    DetailsSection,
    DraftHeader,
    DraftIssueList,
    FilesPanel,
    FontsSection,
    Icon,
    IconsSection,
    ImagesSection,
    PrimitivesPanel,
    SectionJump,
    StylesSection,
    TokenSection,
  ],
  providers: [
    DraftEditing,
    DraftOperations,
    DraftSaver,
    { provide: CALLIOPE_HAND_OFF, useExisting: forwardRef(() => DraftEditor) },
    { provide: DRAFT_RESOURCES, useFactory: () => inject(DraftEditor).resources },
  ],
  host: { class: 'block' },
  template: `
    @if (!detail().tokens) {
      <div class="max-w-4xl mx-auto p-4 space-y-4">
        <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="back.emit()">
          <qt-icon name="arrow-left" class="w-4 h-4" />
          <span class="ml-1">All drafts</span>
        </button>
        <div class="qt-alert-error" role="alert">
          <p class="font-medium">This draft’s tokens cannot be read, so there is nothing to edit.</p>
          <ul class="list-disc pl-5 mt-2 qt-text-small">
            @for (issue of detail().issues; track $index) {
              <li>{{ issue.message }}</li>
            }
          </ul>
          <p class="qt-text-small mt-2">Mend the files at <span class="font-mono">{{ detail().uri }}</span> and they will be read afresh.</p>
        </div>
      </div>
    } @else {
      <div class="mx-auto p-4 space-y-4" [class.max-w-7xl]="calliopeOpen()" [class.max-w-5xl]="!calliopeOpen()">
        <qt-draft-header
          [saving]="saver.saving()"
          [failed]="saver.failed()"
          (retried)="retrySave()"
          [mode]="mode()"
          [previewing]="previewing()"
          [calliopeOpen]="calliopeOpen()"
          [exporting]="exporting()"
          [installing]="installing()"
          [errorsId]="errors().length > 0 ? uid + '-errors' : null"
          (back)="leave()"
          (modeChanged)="modeChanged.emit($event)"
          (previewToggled)="togglePreview()"
          (calliopeToggled)="calliopeOpen.set(!calliopeOpen())"
          (exported)="exportFile($event)"
          (installed)="install()"
        />

        <div class="qt-card p-4 space-y-3">
          <div>
            <label [attr.for]="uid + '-name'" class="qt-label">Name</label>
            <input [id]="uid + '-name'" class="qt-input w-full" maxlength="120" [value]="name.value()" (input)="typeName(valueOf($event))" (blur)="commitName()" />
          </div>
          <div>
            <label [attr.for]="uid + '-description'" class="qt-label">Description</label>
            <textarea
              [id]="uid + '-description'"
              class="qt-textarea qt-input w-full"
              rows="2"
              maxlength="2000"
              [value]="description.value()"
              (input)="typeDescription(valueOf($event))"
              (blur)="commitDescription()"
            ></textarea>
          </div>
          <p class="qt-text-xs qt-text-secondary">The author, licence, tags, dark mode and what the subsystems are called live under <button type="button" class="qt-inline-link" (click)="goToSection('asset-details')">Subsystems and details</button>.</p>
          <p class="qt-text-xs qt-text-secondary">{{ tally() }} {{ previewing() ? 'The rest of Quilltap is wearing this draft; this panel keeps the house default so you can read it.' : 'The preview is paused; Quilltap is wearing its usual theme.' }}</p>
        </div>

        @if (errors().length > 0) {
          <div [id]="uid + '-errors'" class="qt-alert-error" role="status">
            <p class="font-medium">Install and export wait until these are mended:</p>
            <qt-draft-issue-list listClass="list-disc pl-5 mt-1 qt-text-small" [issues]="errors()" (asked)="ask($event)" />
          </div>
        }
        @if (warnings().length > 0) {
          <details class="qt-card p-3">
            <summary class="qt-text-small cursor-pointer">{{ plural(warnings().length, 'warning', 'warnings') }} at the last save</summary>
            <qt-draft-issue-list listClass="list-disc pl-5 mt-2 qt-text-small space-y-1" itemClass="break-words" [issues]="warnings()" (asked)="ask($event)" />
          </details>
        }
        @if (installErrors(); as refused) {
          <div class="qt-alert-error" role="alert">
            <p class="font-medium">The install was refused:</p>
            <ul class="list-disc pl-5 mt-1 qt-text-small">
              @for (line of refused; track $index) {
                <li>{{ line }}</li>
              }
            </ul>
          </div>
        }
        @if (installed(); as result) {
          <div class="qt-alert-success flex items-center justify-between gap-3 flex-wrap" role="status">
            <p>{{ installedText(result) }}</p>
            <button type="button" class="qt-button qt-button-primary qt-button-sm" (click)="wear(result)">Wear it now</button>
          </div>
        }

        <div class="qt-card p-3 flex items-center gap-3 flex-wrap sticky top-0 z-10" role="toolbar" aria-label="Finding and undoing">
          <div role="group" aria-label="Level" class="flex">
            @for (choice of LEVELS; track choice.level) {
              <button
                type="button"
                class="qt-button qt-button-sm"
                [class.qt-button-primary]="level() === choice.level"
                [class.qt-button-secondary]="level() !== choice.level"
                [attr.aria-pressed]="level() === choice.level"
                [disabled]="filtering()"
                (click)="level.set(choice.level)"
              >
                {{ choice.label }}
              </button>
            }
          </div>
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <label [attr.for]="uid + '-search'" class="sr-only">Search the tokens</label>
            <input
              [id]="uid + '-search'"
              type="search"
              class="qt-input qt-text-small min-w-0 flex-1"
              placeholder="Search by name, label or description"
              [value]="query()"
              (input)="query.set(valueOf($event))"
            />
          </div>
          <label class="qt-text-small flex items-center gap-1">
            <input type="checkbox" [checked]="changedOnly()" (change)="changedOnly.set(checkedOf($event))" />
            Changed only
          </label>
          <div class="flex items-center gap-1">
            <button type="button" class="qt-button qt-button-ghost qt-button-sm" aria-keyshortcuts="Control+Z Meta+Z" [disabled]="!editing.canUndo()" (click)="editing.undo()">Undo</button>
            <button type="button" class="qt-button qt-button-ghost qt-button-sm" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y" [disabled]="!editing.canRedo()" (click)="editing.redo()">Redo</button>
          </div>
          <div class="flex items-center gap-1">
            <button type="button" class="qt-button qt-button-ghost qt-button-sm" [disabled]="filtering()" (click)="openAll()">Open all</button>
            <button type="button" class="qt-button qt-button-ghost qt-button-sm" [disabled]="filtering()" (click)="closeAll()">Close all</button>
          </div>
        </div>
        <p class="sr-only" aria-live="polite">{{ filtering() ? answering() + ' tokens in ' + sections().length + ' sections answer.' : '' }}</p>

        <qt-choices-card />

        <!-- With Calliope open: beside the sections when the pane is wide, in their place when it is narrow. -->
        <div class="@container">
          <div [class]="calliopeOpen() ? 'grid gap-4 @4xl:grid-cols-[minmax(0,1fr)_26rem] items-start' : ''">
            <div [class]="calliopeOpen() ? 'hidden @4xl:block min-w-0 @container' : '@container'">
              <div class="grid gap-4 @2xl:grid-cols-[13rem_minmax(0,1fr)] items-start">
                <qt-section-jump rootClass="qt-card p-2 @2xl:hidden" label="Go to a section" emptyText="No section answers." [options]="jumpOptions()" (jumped)="goToSection($event)" />
                <nav aria-label="Sections" class="qt-card p-2 hidden @2xl:block @2xl:sticky @2xl:top-20 @2xl:max-h-[calc(100cqh-6rem)] @2xl:overflow-y-auto">
                  @if (sections().length === 0 && assetSections().length === 0) {
                    <p class="qt-text-xs qt-text-muted p-2">No section answers.</p>
                  } @else {
                    <ul class="space-y-0.5">
                      @for (section of sections(); track section.id) {
                        <li>
                          <button type="button" class="qt-button qt-button-ghost qt-button-sm w-full justify-between text-left" (click)="goToSection(section.id)">
                            <span class="truncate">{{ section.label }}</span>
                            @if (section.changed > 0) {
                              <span class="qt-badge-secondary ml-2" [attr.aria-label]="section.changed + ' set by this theme'">{{ section.changed }}</span>
                            }
                          </button>
                        </li>
                      }
                      @if (assetSections().length > 0) {
                        <li role="presentation" class="border-t qt-border-default my-1" aria-hidden="true"></li>
                      }
                      @for (section of assetSections(); track section.id) {
                        <li>
                          <button type="button" class="qt-button qt-button-ghost qt-button-sm w-full justify-between text-left" (click)="goToSection(section.id)">
                            <span class="truncate">{{ section.label }}</span>
                          </button>
                        </li>
                      }
                    </ul>
                  }
                </nav>

                <!-- Undo and redo for whatever is focused among the sections, unless it has an undo of its own. -->
                <!-- eslint-disable-next-line @angular-eslint/template/interactive-supports-focus -- a listener for keys pressed in the fields inside it; nothing to focus itself -->
                <div class="space-y-4 min-w-0 @container" (keydown)="undoOrRedo($event)">
                  @if (filtering() && sections().length === 0 && assetSections().length === 0) {
                    <p class="qt-card p-4 qt-text-small qt-text-muted">{{ changedOnly() && !query().trim() ? 'This theme has changed nothing yet; every token stands at the house default.' : 'Nothing in the registry answers to that description.' }}</p>
                  }
                  @for (section of sections(); track section.id) {
                    <qt-token-section
                      [section]="section"
                      [domId]="sectionDomId(section.id)"
                      [open]="openSections().has(section.id)"
                      [advancedOpen]="openAdvanced().has(section.id)"
                      (toggled)="setSectionOpen(section.id, $event)"
                      (advancedToggled)="setAdvancedOpen(section.id, $event)"
                    />
                  }
                  <qt-primitives-panel [names]="primitives()" [total]="primitiveCount()" [filtering]="filtering()" />
                  @for (section of assetSections(); track section.id) {
                    @let isOpen = filtering() || openSections().has(section.id);
                    <details [id]="sectionDomId(section.id)" class="qt-card scroll-mt-4" [open]="isOpen" (toggle)="onAssetToggle(section.id, openOf($event))">
                      <summary class="p-4 cursor-pointer">
                        <span class="qt-heading-4">{{ section.label }}</span>
                        <p class="qt-text-xs qt-text-secondary mt-1">{{ section.description }}</p>
                      </summary>
                      @if (isOpen) {
                        @switch (section.kind) {
                          @case ('fonts') {
                            <qt-atelier-fonts [detail]="detail()" [previewing]="previewing()" (fontTokensWanted)="goToSection('fonts')" />
                          }
                          @case ('images') {
                            <qt-atelier-images [detail]="detail()" />
                          }
                          @case ('icons') {
                            <qt-atelier-icons [detail]="detail()" />
                          }
                          @case ('styles') {
                            <qt-atelier-styles [detail]="detail()" [value]="css.value()" [status]="cssStatus()" (changed)="setCss($event)" />
                          }
                          @case ('details') {
                            <qt-atelier-details [detail]="detail()" />
                          }
                          @case ('files') {
                            <qt-atelier-files [detail]="detail()" />
                          }
                        }
                      }
                    </details>
                  }
                </div>
              </div>
            </div>
            @if (calliopeOpen()) {
              <!-- Her panel (and the Markdown it draws) loads only when she is first called for. -->
              @defer (on immediate) {
                <qt-calliope-panel
                  [draftId]="detail().id"
                  [draftName]="name.value().trim() || manifestName()"
                  [seed]="calliopeSeed()"
                  [actions]="proposals"
                  (closed)="calliopeOpen.set(false)"
                />
              } @placeholder {
                <div class="qt-card p-4 qt-text-small qt-text-secondary" role="status">Summoning Calliope…</div>
              }
            }
          </div>
        </div>
      </div>
    }
  `,
})
export class DraftEditor implements CalliopeHandOff {
  readonly detail = input.required<DraftDetail>();
  /** The mode edited and shown in this tab (the panel wears it too). */
  readonly mode = input.required<EditorMode>();
  readonly modeChanged = output<EditorMode>();
  readonly back = output<void>();

  private readonly theme = inject(ThemeService);
  private readonly toast = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly workspace = inject(WorkspaceService);
  private readonly tabId = injectWorkspaceTabId();
  private readonly dialogs = inject(DialogService);
  private readonly operations = inject(DraftOperations);
  protected readonly saver = inject(DraftSaver);
  protected readonly editing = inject(DraftEditing);
  private readonly stylesSection = viewChild(StylesSection);

  protected readonly uid = mintId('editor');
  protected readonly LEVELS = LEVELS;
  protected readonly valueOf = valueOf;
  protected readonly checkedOf = checkedOf;
  protected readonly openOf = openOf;
  protected readonly plural = plural;
  protected readonly installedText = installedText;

  protected readonly previewing = signal(true);
  protected readonly installing = signal(false);
  protected readonly exporting = signal<DraftExportForm | null>(null);
  protected readonly installErrors = signal<string[] | null>(null);
  protected readonly installed = signal<DraftInstallResult | null>(null);

  /** The draft as the server last gave it: the saver has a save's answer before `detail` does. */
  private readonly server = computed(() => this.saver.newest() ?? this.detail());
  protected readonly manifestName = computed(() => nameOf(this.server()));
  protected readonly name = draftOf(this.unlessHeld('name', nameOf));
  protected readonly description = draftOf(this.unlessHeld('description', descriptionOf));
  /** The stylesheet as edited: the code editor owns the keystrokes and hands its text up after a pause. */
  protected readonly css = draftOf(this.unlessHeld('css', cssOf), Object.is);
  private readonly cssConflict = signal(false);
  protected readonly cssStatus = computed<StylesStatus>(() => {
    if (this.saver.saving()) return 'saving';
    if (this.cssConflict()) return 'conflict';
    return this.css.value() !== cssOf(this.server()) ? 'unsaved' : 'saved';
  });

  protected readonly level = signal<EditorLevel>('essentials');
  protected readonly query = signal('');
  protected readonly changedOnly = signal(false);
  protected readonly openSections = signal<ReadonlySet<string>>(new Set(FIRST_SECTION ? [FIRST_SECTION] : []));
  protected readonly openAdvanced = signal<ReadonlySet<string>>(new Set());
  private readonly filter = computed<EditorFilter>(() => ({ query: this.query(), changedOnly: this.changedOnly() }));
  protected readonly filtering = computed(() => isFiltering(this.filter()));
  protected readonly sections = computed(() => sectionViews(this.level(), this.filter(), this.editing.tokens()));
  protected readonly assetSections = computed(() => assetSectionViews(this.filter()));
  protected readonly answering = computed(() => this.sections().reduce((n, section) => n + section.rows.length + section.advanced.length, 0));
  protected readonly primitives = computed(() => filterPrimitiveRows(primitiveRows(this.editing.tokens()), this.filter()).map((row) => row.name));
  protected readonly primitiveCount = computed(() => Object.keys(this.editing.tokens().primitives).length);
  protected readonly jumpOptions = computed(() => [
    ...this.sections().map(({ id, label, changed }) => ({ id, label, note: changed > 0 ? `${changed} set by this theme` : undefined })),
    ...this.assetSections().map(({ id, label }) => ({ id, label })),
  ]);

  protected readonly errors = computed(() => this.detail().issues.filter((issue) => issue.severity === 'error'));
  protected readonly warnings = computed(() => this.detail().issues.filter((issue) => issue.severity === 'warning'));
  protected readonly tally = computed(() => {
    const mode = this.mode();
    const short = this.editing.findings().filter((finding) => finding.status === 'fail' && finding.mode === mode).length;
    return `${plural(this.errors().length, 'error', 'errors')}, ${plural(this.warnings().length, 'warning', 'warnings')} at the last save; ${plural(short, 'contrast pair falls', 'contrast pairs fall')} short in ${mode}.`;
  });
  /** The draft's fonts and images, for the value controls. */
  readonly resources = computed(() => draftResources(this.detail().manifest, this.detail().images ?? []));

  // Calliope: her panel, what is handed to her, and what her proposals do to the draft.
  protected readonly calliopeOpen = signal(false);
  protected readonly calliopeSeed = signal<ComposerSeed | null>(null);
  protected readonly proposals = new ProposalActions({
    editing: this.editing,
    toast: this.toast,
    resumePreview: () => this.previewing.set(true),
    saveFirst: () => this.saveFirst(),
    css: () => (this.detail().styles ? this.css.value() : null),
    beginStylesheet: () => this.beginStylesheet(),
    setCss: (text) => this.setCss(text),
  });

  /** While the draft has errors the server compiles nothing, so the preview keeps the last good compile. */
  private readonly compiled = linkedSignal<DraftDetail, DraftDetail['compiled']>({
    source: this.detail,
    computation: (detail, previous) =>
      previous && detail.issues.some((issue) => issue.severity === 'error') ? previous.value : detail.compiled,
  });
  private readonly preview = computed(() => {
    const { id, version, subsystems, tokens } = this.detail();
    if (!tokens) return null;
    const tried = this.proposals.tried();
    const compiled = this.compiled();
    // A proposal being tried: the preview wears its tokens and its stylesheet as the server scoped it.
    return tried
      ? buildPreview({ id, version, compiled: { ...compiled, custom: tried.custom }, subsystems }, tried.tokens)
      : buildPreview({ id, version, compiled, subsystems }, this.editing.tokens());
  });

  constructor() {
    this.editing.follow(this.unlessHeld('tokens', tokensOf), this.mode, (tokens) => this.saver.change('tokens', tokens));
    this.operations.flush = () => this.flushAll();
    this.saver.onConflict = (fresh) => this.takeFresh(fresh);

    effect(() => {
      const detail = this.detail();
      untracked(() => this.saver.see(detail));
    });

    // A draft takes the server's value when it is read, and nothing reads the stylesheet's while its
    // section is shut, nor the tokens' while no section shows them.
    effect(() => {
      this.css.value();
      this.editing.tokens();
    });

    effect(() => {
      const preview = this.previewing() ? this.preview() : null;
      untracked(() => this.theme.setPreview(preview));
    });

    // What the inspector may ask of the editor: a token's row, a rule in the stylesheet, the gallery, Calliope.
    const inspector = inject(InspectService);
    const openGallery = injectOpenSpecimenGallery();
    effect((onCleanup) => {
      const bridge: EditorBridge = {
        draftName: this.manifestName(),
        resolved: this.editing.resolved(),
        hasStylesheet: Boolean(this.detail().styles),
        goToToken: (name) => {
          this.bringForward();
          return this.goToToken(name);
        },
        writeCss: (selector) => this.writeCss(selector),
        beginStylesheet: () => this.beginStylesheet(),
        openGallery,
        askCalliope: (text) => this.ask(text),
      };
      onCleanup(untracked(() => inspector.registerEditor(bridge)));
    });

    // Closing the tab asks first while edits cannot be saved.
    tabCloseGuard(() => this.mayLeave());

    // Leaving: send what is unsaved, then let the worn theme back.
    inject(DestroyRef).onDestroy(() => {
      void this.saver.flush(true);
      this.theme.setPreview(null);
    });
  }

  /** Open Calliope's panel with a message begun. */
  ask(text: string): void {
    this.bringForward();
    this.calliopeOpen.set(true);
    this.calliopeSeed.set({ text, nonce: Date.now() });
  }

  /**
   * Open the level and section that hold `name`'s row, scroll to it and focus
   * it. False when the name has no row (not a registry token).
   */
  goToToken(name: string): boolean {
    const where = tokenLocation(name);
    if (!where) return false;
    this.clearFilter();
    this.level.set(where.level);
    this.setSectionOpen(where.sectionId, true);
    if (where.advanced) this.setAdvancedOpen(where.sectionId, true);
    // The row mounts once its section is open and its slot comes near the viewport.
    seekFrames(() => {
      const row = document.getElementById(tokenRowDomId(name));
      if (row) {
        row.scrollIntoView({ block: 'start' });
        row.focus({ preventScroll: true });
        return true;
      }
      document.getElementById(tokenRowSlotId(name))?.scrollIntoView({ block: 'center' });
      return false;
    }, GO_TO_TOKEN_FRAMES);
    return true;
  }

  protected sectionDomId(id: string): string {
    return `${this.uid}-section-${id}`;
  }

  protected setSectionOpen(id: string, open: boolean): void {
    this.openSections.update((set) => withMembership(set, id, open));
  }

  protected setAdvancedOpen(id: string, open: boolean): void {
    this.openAdvanced.update((set) => withMembership(set, id, open));
  }

  protected onAssetToggle(id: string, open: boolean): void {
    if (open !== (this.filtering() || this.openSections().has(id))) this.setSectionOpen(id, open);
  }

  protected openAll(): void {
    const ids = this.sections().map((section) => section.id);
    this.openSections.set(new Set([...ids, ...this.assetSections().map((section) => section.id)]));
    this.openAdvanced.set(new Set(ids));
  }

  protected closeAll(): void {
    this.openSections.set(new Set());
    this.openAdvanced.set(new Set());
  }

  protected goToSection(id: string): void {
    this.setSectionOpen(id, true);
    requestAnimationFrame(() => {
      const section = document.getElementById(this.sectionDomId(id));
      section?.scrollIntoView({ block: 'start' });
      section?.querySelector('summary')?.focus();
    });
  }

  protected undoOrRedo(event: KeyboardEvent): void {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || hasOwnUndo(event.target)) return;
    const key = event.key.toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      this.editing.undo();
    } else if ((key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey)) {
      event.preventDefault();
      this.editing.redo();
    }
  }

  protected typeName(text: string): void {
    this.saver.begin('name');
    this.name.set(text);
  }

  protected typeDescription(text: string): void {
    this.saver.begin('description');
    this.description.set(text);
  }

  /** The name and description are kept trimmed, as the server keeps them. An emptied name goes back to what it was. */
  protected commitName(): void {
    const given = this.saver.given('name');
    const typed = this.name.value();
    const name = typed === given ? given : typed.trim() || given;
    this.name.set(name);
    this.saver.change('name', name);
  }

  protected commitDescription(): void {
    const given = this.saver.given('description');
    const typed = this.description.value();
    const description = typed === given ? given : typed.trim();
    this.description.set(description);
    this.saver.change('description', description);
  }

  protected setCss(text: string): void {
    this.css.set(text);
    this.cssConflict.set(false);
    this.saver.change('css', text);
  }

  protected togglePreview(): void {
    if (this.previewing()) void this.flushAll();
    this.previewing.update((on) => !on);
  }

  protected async leave(): Promise<void> {
    if ((await this.flushAll()) || (await this.mayLeave())) this.back.emit();
  }

  protected retrySave(): void {
    void this.flushAll();
  }

  /** Whether the draft may be left: asked of the person while edits cannot be saved. */
  private async mayLeave(): Promise<boolean> {
    if (!this.saver.failed()) return true;
    return this.dialogs.confirm({
      body: 'Your latest changes to this draft could not be saved. Leave now and they are lost for good; stay, and they will be sent again.',
      confirmLabel: 'Discard changes',
      cancelLabel: 'Stay',
      tone: 'danger',
    });
  }

  protected async install(): Promise<void> {
    this.installing.set(true);
    this.installErrors.set(null);
    this.installed.set(null);
    try {
      if (!(await this.saveFirst())) return;
      const result = await installThemeDraft(this.detail().id);
      this.installed.set(result);
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.themeDrafts.all });
      await this.theme.refreshThemes();
      this.toast.success(`“${this.name.value().trim() || this.manifestName()}” is installed, version ${result.version}.`);
    } catch (error) {
      if (error instanceof ApiFetchError && error.status === 422) {
        const listed = (error.info as { details?: { errors?: unknown } } | undefined)?.details?.errors;
        this.installErrors.set(Array.isArray(listed) ? listed.map(String) : [apiErrorMessage(error, 'The draft has errors.')]);
      } else {
        this.toast.error(apiErrorMessage(error, 'The atelier could not install the theme.'));
      }
    } finally {
      this.installing.set(false);
    }
  }

  protected async exportFile(form: DraftExportForm): Promise<void> {
    this.exporting.set(form);
    try {
      if (!(await this.saveFirst())) return;
      const { blob, fileName } = await exportThemeDraft(this.detail().id, form);
      await triggerDownload(blob, fileName);
    } catch (error) {
      this.toast.error(apiErrorMessage(error, form === 'theme' ? 'The atelier could not export the theme.' : 'The atelier could not export the draft.'));
    } finally {
      this.exporting.set(null);
    }
  }

  protected async wear(installed: DraftInstallResult): Promise<void> {
    await this.theme.setTheme(installed.themeId);
    this.toast.success('Worn with pride.');
  }

  /** Everything unsaved, the stylesheet's pending keystrokes included, sent now. */
  private flushAll(): Promise<boolean> {
    this.stylesSection()?.flush();
    return this.saver.flush();
  }

  /** The same, before something that reads the saved draft: false, and said, when it must not go ahead. */
  private async saveFirst(): Promise<boolean> {
    if (await this.flushAll()) return true;
    if (this.saver.failed()) this.toast.error(UNSAVED);
    return false;
  }

  /** The draft was changed elsewhere: take it as it is now. The saver has it already, and holds no edit. */
  private takeFresh(fresh: DraftDetail): void {
    if (cssOf(fresh) !== this.css.value()) this.cssConflict.set(true);
    this.editing.reset();
    this.name.reset();
    this.description.reset();
    this.css.reset();
  }

  /**
   * What the server holds of `field`, for the field's draft to follow. It stands
   * still while the saver holds an edit of the field: a draft put back as it was
   * looks untouched, and would take the undone value when the save of it lands.
   */
  private unlessHeld<T>(field: DraftField, read: (detail: DraftDetail) => T): Signal<T> {
    return linkedSignal<{ value: T; held: boolean }, T>({
      source: () => ({ value: read(this.server()), held: this.saver.holds(field) }),
      computation: ({ value, held }, previous) => (held && previous ? previous.value : value),
    });
  }

  private clearFilter(): void {
    this.query.set('');
    this.changedOnly.set(false);
  }

  /** A request from outside the panel brings this editor's tab to the front of its pane first (the gallery may be over it). */
  private bringForward(): void {
    const { tabId } = this;
    if (!tabId) return;
    const state = this.workspace.state();
    const pane = paneOfTab(state, tabId);
    if (pane && state.panes[pane]?.activeTabId !== tabId) this.workspace.setActive(pane, tabId);
  }

  /** "Write CSS for this": open the Custom CSS section and set an empty rule for `selector` at the cursor. */
  private writeCss(selector: string): void {
    this.bringForward();
    this.clearFilter();
    this.setSectionOpen('asset-styles', true);
    seekFrames(() => {
      if (!this.stylesSection()?.insert(`\n${selector} {\n  \n}\n`)) return false;
      document.getElementById(this.sectionDomId('asset-styles'))?.scrollIntoView({ block: 'start' });
      return true;
    }, WRITE_CSS_FRAMES);
  }

  private async beginStylesheet(): Promise<boolean> {
    const result = await this.operations.run((manifestRevision, id) =>
      themeDraftAction<{ draft: DraftDetail; path: string; created: boolean }>(id, 'set-styles-file', { manifestRevision }),
    );
    return result.ok;
  }
}
