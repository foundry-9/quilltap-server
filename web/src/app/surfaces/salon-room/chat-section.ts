import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';

import { CONCIERGE_STATES, getConciergeProvenance, getConciergeReason, getConciergeState, type ConciergeState } from '@/lib/concierge/chat-override';
import { apiErrorMessage } from '@/lib/query/fetcher';
import {
  CONCIERGE_STATE_PRESENTATION,
  conciergeToneTextClass,
  describeConciergeState,
} from '@/lib/services/dangerous-content/concierge-state-presentation';
import { settingsCardHref } from '@/lib/settings/hrefs';
import { postChatAction } from '@/lib/ui/salon/chat-actions';
import { inheritOptionLabel, inheritedNote, onOffText } from '@/lib/ui/salon/inherited-setting-label';
import { isProvisionalMessage } from '@/lib/ui/salon/transcript-reconcile';

import { injectPatchChat } from '../../data/patch-chat';
import { injectApiKeys, injectImageProfiles, injectRoleplayTemplates } from '../../data/profiles';
import { Icon } from '../../ui/icon';
import { takenChoice } from '../../ui/taken-choice';
import { ToastService } from '../../ui/toast.service';
import { ChatScenarioControl } from '../salon/chat-scenario-control';
import { RoomControls } from '../salon/room-controls';
import { SalonDialogs } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';

interface TemplateRow {
  id: string;
  name: string;
  isBuiltIn: boolean;
}

interface ImageProfileRow {
  id: string;
  name: string;
  provider: string;
  apiKeyId?: string | null;
}

const CONCIERGE_SAID: Record<ConciergeState, string> = {
  moderated: 'The Concierge is on watch',
  unmoderated: 'The uncensored door stands open',
  locked: 'Locked to the usual desks',
};

/**
 * The drawer's Chat: the chat's own settings, its scene, and the tools that act
 * on it. The port of `ChatSection`. Mounted only while it is open, so its lists
 * are not read for a person who never opens it.
 */
@Component({
  selector: 'qt-chat-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatScenarioControl, Icon],
  host: { class: 'qt-chat-sidebar-section qt-chat-sidebar-section-chat flex flex-col gap-3' },
  template: `
    <label class="qt-label">
      <span class="mb-1 flex items-center gap-1.5">
        The Concierge
        <qt-icon [name]="concierge().icon" class="w-3.5 h-3.5" [class]="concierge().tone" />
      </span>
      <select #state class="qt-select text-sm" [disabled]="chatRow.isSaving('conciergeState') || !onDuty()" (change)="setConcierge(takenChoice(state, conciergeState()))">
        @for (value of conciergeStates; track value) {
          <option [value]="value" [selected]="value === conciergeState()">{{ presentation[value].label }}</option>
        }
      </select>
      <span class="block mt-1 qt-text-secondary text-xs">
        @if (onDuty()) {
          {{ concierge().detail }}
        } @else {
          The Concierge is off duty — turn him on in <a [href]="onDutyHref" class="qt-link">Settings → The Concierge</a>.
        }
      </span>
    </label>

    <div class="flex flex-col gap-1">
      <button
        type="button"
        class="qt-tool-palette-badge"
        [class]="controls.agentMode() ? 'qt-tool-palette-badge-on' : 'qt-tool-palette-badge-off'"
        [title]="controls.agentMode() ? 'Disable agent mode' : 'Enable agent mode'"
        [attr.aria-describedby]="agentNote() ? 'qt-agent-mode-note' : null"
        (click)="controls.toggleAgentMode()"
      >
        <qt-icon name="monitor" class="w-3.5 h-3.5" />
        <span>{{ controls.agentMode() ? 'Agent On' : 'Agent Off' }}</span>
      </button>
      <!-- The badge has no Inherit of its own, so the value says where it comes from. -->
      @if (agentNote(); as note) {
        <span id="qt-agent-mode-note" class="qt-text-secondary text-xs">{{ note }}</span>
      }
    </div>

    <label class="qt-label">
      <span class="block mb-1">Roleplay Template</span>
      <select #template class="qt-select text-sm" [disabled]="chatRow.isSaving('roleplayTemplateId')" (change)="setTemplate(takenChoice(template, chat()?.roleplayTemplateId ?? '') || null)">
        <option value="" [selected]="!chat()?.roleplayTemplateId">No Template</option>
        @for (row of templates.data() ?? []; track row.id) {
          <option [value]="row.id" [selected]="row.id === chat()?.roleplayTemplateId">{{ row.name }}{{ row.isBuiltIn ? ' (Built-in)' : '' }}</option>
        }
      </select>
    </label>

    <qt-chat-scenario-control />

    <label class="qt-label">
      <span class="block mb-1">The Story’s Clock</span>
      <select #clock class="qt-select text-sm" [disabled]="chatRow.isSaving('timelineMode')" (change)="setClock(takenChoice(clock, storyTime() ? 'narrative' : 'realtime') === 'narrative')">
        <option value="realtime" [selected]="!storyTime()">Real time</option>
        <option value="narrative" [selected]="storyTime()">Story time</option>
      </select>
      <span class="block mt-1 qt-text-secondary text-xs">
        {{
          storyTime()
            ? 'The tale keeps its own hours: the Commonplace Book files memories by the story’s reckoning — the third night at sea, the eve of the coronation — rather than the calendar on the wall.'
            : 'Memories are filed by the calendar on the wall — “last Tuesday” means the actual Tuesday. Switch to Story time if this chat runs on a fictional clock.'
        }}
      </span>
    </label>

    <button
      type="button"
      class="qt-tool-palette-button"
      [title]="chat()?.projectName ? 'In project: ' + chat()?.projectName : 'Assign to project'"
      (click)="dialogs.open('chat-project')"
    >
      <qt-icon name="folder" class="w-4 h-4" />
      <span>{{ chat()?.projectName ? 'Project: ' + chat()?.projectName : 'Project' }}</span>
    </button>

    <label class="qt-label">
      <span class="block mb-1">Image Provider</span>
      <select #painter class="qt-select text-sm" [disabled]="chatRow.isSaving('imageProfileId')" (change)="setPainter(takenChoice(painter, chat()?.imageProfileId ?? '') || null)">
        <option value="" [selected]="!chat()?.imageProfileId">None (image generation disabled)</option>
        @for (row of painters.data() ?? []; track row.id) {
          <option [value]="row.id" [selected]="row.id === chat()?.imageProfileId">{{ row.name }} ({{ row.provider }}){{ keyMissing(row) ? ' ⚠️ No API Key' : '' }}</option>
        }
      </select>
    </label>

    <label class="qt-label">
      <span class="block mb-1">Announce Generated Images</span>
      <select #alerts class="qt-select text-sm" [disabled]="chatRow.isSaving('alertCharactersOfLanternImages')" (change)="setAlerts(takenChoice(alerts, alertChoice()))">
        <option value="inherit" [selected]="alertChoice() === 'inherit'">{{ alertInherits() }}</option>
        <option value="enabled" [selected]="alertChoice() === 'enabled'">Announce to characters</option>
        <option value="disabled" [selected]="alertChoice() === 'disabled'">Keep silent</option>
      </select>
    </label>

    <label class="flex items-center gap-2 cursor-pointer">
      <input #portraits type="checkbox" class="qt-checkbox" [checked]="portraitsOn()" [disabled]="portraitsSaving()" (change)="togglePortraits(portraits)" />
      <span class="qt-label">Auto-generate character avatars</span>
    </label>

    <button type="button" class="qt-tool-palette-button" title="Configure LLM tools" (click)="dialogs.open('tool-settings')">
      <qt-icon name="settings" class="w-4 h-4" />
      <span>Tools…</span>
    </button>
    <button type="button" class="qt-tool-palette-button" title="Run a tool manually" (click)="dialogs.open('run-tool')">
      <qt-icon name="wrench" class="w-4 h-4" />
      <span>Run Tool…</span>
    </button>
    @if (scenesClose()) {
      <button type="button" class="qt-tool-palette-button" title="Close the scene through the latest message" (click)="closeScene()">
        <qt-icon name="book" class="w-4 h-4" />
        <span>Close Scene…</span>
      </button>
    }
    @if (session.settings()?.storyBackgroundsSettings?.enabled) {
      <button type="button" class="qt-tool-palette-button" title="Regenerate story background image" (click)="controls.regenerateBackground()">
        <qt-icon name="image" class="w-4 h-4" />
        <span>Regenerate Background</span>
      </button>
    }
  `,
})
export class ChatSection {
  protected readonly session = inject(SalonSession);
  protected readonly controls = inject(RoomControls);
  protected readonly dialogs = inject(SalonDialogs);
  private readonly toasts = inject(ToastService);
  protected readonly chat = this.session.chat;
  protected readonly chatRow = injectPatchChat(() => this.session.chatId(), { onSaved: () => void this.session.data.fetchChat() });

  protected readonly takenChoice = takenChoice;
  protected readonly conciergeStates = CONCIERGE_STATES;
  protected readonly presentation = CONCIERGE_STATE_PRESENTATION;
  protected readonly onDutyHref = settingsCardHref('on-duty');

  protected readonly templates = injectRoleplayTemplates<TemplateRow>();
  protected readonly painters = injectImageProfiles<ImageProfileRow>();
  private readonly keys = injectApiKeys();

  // --- the Concierge -------------------------------------------------------------------

  /** Off duty everywhere, the chat's own choice does nothing: the select is shut, and says where the switch is. */
  protected readonly onDuty = computed(() => this.session.settings()?.conciergeSettings?.enabled !== false);
  protected readonly conciergeState = computed(() => getConciergeState(this.chat()));
  protected readonly concierge = computed(() => {
    const chat = this.chat();
    const state = this.conciergeState();
    const { icon, tone } = CONCIERGE_STATE_PRESENTATION[state];
    const { detail } = describeConciergeState(state, {
      setBy: getConciergeProvenance(chat),
      reason: getConciergeReason(chat),
      refusalCount: chat?.conciergeRefusalCount,
    });
    return { icon, tone: conciergeToneTextClass(tone), detail };
  });

  protected setConcierge(value: string): void {
    const conciergeState = value as ConciergeState;
    void this.chatRow.update({ conciergeState }, { success: CONCIERGE_SAID[conciergeState], failure: 'Failed to change the Concierge state' });
  }

  // --- what it inherits ----------------------------------------------------------------

  protected readonly agentNote = computed(() => {
    const inherited = this.chat()?.inheritedSettings?.agentMode;
    return inherited && this.chat()?.agentModeEnabled == null ? inheritedNote(inherited, onOffText(inherited.value)) : null;
  });
  protected readonly alertInherits = computed(() => {
    const inherited = this.chat()?.inheritedSettings?.lanternImageAlerts;
    return inheritOptionLabel(inherited, onOffText(inherited?.value));
  });
  protected readonly alertChoice = computed(() => {
    const own = this.chat()?.alertCharactersOfLanternImages;
    return own == null ? 'inherit' : own ? 'enabled' : 'disabled';
  });

  protected setAlerts(choice: string): void {
    const alertCharactersOfLanternImages = choice === 'inherit' ? null : choice === 'enabled';
    void this.chatRow.patch(
      { alertCharactersOfLanternImages },
      {
        success:
          choice === 'inherit'
            ? 'Lantern announcements will inherit from the project'
            : choice === 'enabled'
              ? 'Lantern images will be announced to characters'
              : 'Lantern images will stay silent for this chat',
        failure: 'Failed to update Lantern image announcements',
      },
    );
  }

  // --- the rest of the chat's own row -----------------------------------------------------

  protected readonly storyTime = computed(() => this.chat()?.timelineMode === 'narrative');

  protected setClock(narrative: boolean): void {
    void this.chatRow.patch(
      { timelineMode: narrative ? 'narrative' : 'realtime' },
      {
        success: narrative ? 'The story now keeps its own hours' : 'The story is back on the clock on the wall',
        failure: "Failed to change the story's clock",
      },
    );
  }

  protected setTemplate(roleplayTemplateId: string | null): void {
    void this.chatRow.update({ roleplayTemplateId }, { success: 'Roleplay template updated', failure: 'Failed to update roleplay template' });
  }

  protected setPainter(imageProfileId: string | null): void {
    void this.chatRow.update({ imageProfileId }, { success: 'Image profile updated', failure: 'Failed to update image profile' });
  }

  /** A profile whose key is gone. Unknown until the keys are read. */
  protected keyMissing({ apiKeyId }: ImageProfileRow): boolean {
    return !!apiKeyId && !(this.keys.data() ?? []).some((key) => key.id === apiKeyId);
  }

  protected readonly portraitsSaving = signal(false);
  protected readonly portraitsOn = linkedSignal(() => !!this.chat()?.avatarGenerationEnabled);

  /** The server flips it and answers with what it is now. */
  protected async togglePortraits(box: HTMLInputElement): Promise<void> {
    box.checked = this.portraitsOn();
    this.portraitsSaving.set(true);
    try {
      const { avatarGenerationEnabled } = await postChatAction<{ avatarGenerationEnabled: boolean }>(this.session.chatId(), 'toggle-avatar-generation');
      this.portraitsOn.set(avatarGenerationEnabled);
      this.toasts.success(avatarGenerationEnabled ? 'Avatar generation enabled' : 'Avatar generation disabled');
      void this.session.data.fetchChat();
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'Failed to toggle avatar generation'));
    } finally {
      this.portraitsSaving.set(false);
    }
  }

  // --- closing a scene -------------------------------------------------------------------------

  protected readonly scenesClose = computed(() => {
    const type = this.chat()?.chatType ?? 'salon';
    return type === 'salon' || type === 'autonomous';
  });

  protected closeScene(): void {
    const last = this.session.messages().filter((message) => message.role !== 'TOOL' && !isProvisionalMessage(message)).at(-1);
    if (last) void this.dialogs.open('scene-close', { throughMessageId: last.id });
    else this.toasts.error('There is nothing in this chat to close yet.');
  }
}
