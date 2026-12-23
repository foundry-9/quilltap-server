import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { USER_CONTROLLED_PROFILE_ID } from '@/lib/constants/character';
import { queryKeys } from '@/lib/query/keys';
import type { TimestampConfig } from '@/lib/schemas/settings.types';
import { settingsGroupHref } from '@/lib/settings/hrefs';
import type { Character } from '@/lib/ui/character/types';

import { injectChatSettings } from '../../../data/chat-settings';
import { ImageProfilePicker } from '../../../ui/image-profile-picker';
import { TimestampConfigCard } from '../../settings-cards/chat/timestamp-config-card';
import { characterRequest } from '../character-request';
import { elementId } from '../element-id';
import { CharacterPageContext } from '../page-context';
import { SECTION_CARD } from '../section-card';
import { TriStateSelect } from '../switches';

const PARTNER_FAILURE = 'The default partner could not be saved.';

/**
 * Chat Defaults, *How does a new chat with them begin?*: what the New Chat
 * dialog fills in from the character, each saved on change. The default
 * system prompt and scenario are the stars on their own lists. The port of
 * `ChatDefaultsSection` (`app/aurora/[id]/sections/ChatDefaultsSection.tsx`).
 */
@Component({
  selector: 'qt-character-chat-defaults-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImageProfilePicker, SECTION_CARD, TimestampConfigCard, TriStateSelect],
  host: { class: 'block space-y-6' },
  template: `
    @let one = page.character();
    <qt-section-card
      title="Connection profile"
      anchor="connection-profile"
      description="The AI provider and model a new chat with them starts on. A chat may choose another."
    >
      <select #profile aria-label="Default connection profile" class="qt-select max-w-md" [disabled]="page.readOnly()" (change)="setProfile(profile.value)">
        <option value="" [selected]="!profileId()">No default profile</option>
        <option [value]="userActs" [selected]="profileId() === userActs">User Acts As Character</option>
        @for (choice of page.profiles(); track choice.id) {
          <option [value]="choice.id" [selected]="choice.id === profileId()">{{ choice.name }}</option>
        }
      </select>
      @if (page.profiles().length === 0) {
        <p class="text-sm qt-text-warning">
          No connection profiles yet. <a [href]="providersHref" class="underline hover:no-underline">Create one in AI Providers</a>.
        </p>
      }
    </qt-section-card>

    <qt-section-card title="Conversation partner" anchor="conversation-partner" [description]="partnerWords()">
      <label [attr.for]="partnerFieldId" class="sr-only">Default conversation partner</label>
      <select #partner [id]="partnerFieldId" class="qt-select max-w-md" [disabled]="page.readOnly() || isUserControlled()" (change)="setPartner(partner.value)">
        <option value="" [selected]="!page.defaultPartnerId()">No default partner</option>
        @for (choice of partners(); track choice.id) {
          <option [value]="choice.id" [selected]="choice.id === page.defaultPartnerId()">{{ choice.name }}{{ choice.title ? ' - ' + choice.title : '' }}</option>
        }
      </select>
      @if (!isUserControlled() && partners().length === 0) {
        <p class="text-sm qt-text-warning">
          You play no characters yet. <a href="/aurora/new" class="underline hover:no-underline">Create one</a> or tick <em>You play this character</em> on another character’s Abilities.
        </p>
      }
    </qt-section-card>

    <qt-section-card title="Image generation profile" anchor="image-profile" description="The image profile chats with them use. Optional.">
      <qt-image-profile-picker
        [value]="one.defaultImageProfileId || null"
        [characterId]="page.characterId()"
        [disabled]="page.readOnly()"
        (chosen)="save({ defaultImageProfileId: $event }, 'The image profile could not be saved.')"
      />
    </qt-section-card>

    <qt-section-card title="Timestamps" anchor="timestamps" description="Timestamp injection for a new chat in which they are the only character.">
      <qt-timestamp-config-card compact [config]="one.defaultTimestampConfig" [disabled]="page.readOnly()" (changed)="setTimestamps($event)" />
    </qt-section-card>

    <qt-section-card title="Tools in a new chat" anchor="chat-tools">
      <qt-tri-state-select
        label="Agent mode"
        [value]="one.defaultAgentModeEnabled"
        [inherited]="agentMode()"
        inheritedFrom="the Chat settings"
        [disabled]="page.readOnly()"
        (changed)="save({ defaultAgentModeEnabled: $event }, 'The agent mode default could not be saved.')"
      >Lets the model use tools in several passes, checking and correcting itself, before it answers.</qt-tri-state-select>
      <qt-tri-state-select
        label="Help tools"
        [value]="one.defaultHelpToolsEnabled"
        [inherited]="false"
        inheritedFrom="the house default"
        [disabled]="page.readOnly()"
        (changed)="save({ defaultHelpToolsEnabled: $event }, 'The help tools default could not be saved.')"
      >Lets them search Quilltap's own documentation and read instance settings, to help you configure things.</qt-tri-state-select>
    </qt-section-card>
  `,
})
export class ChatDefaultsSection {
  protected readonly page = inject(CharacterPageContext);
  private readonly queryClient = inject(QueryClient);

  protected readonly userActs = USER_CONTROLLED_PROFILE_ID;
  protected readonly providersHref = settingsGroupHref('connections');
  protected readonly partnerFieldId = elementId('partner');

  private readonly agentModeRead = injectChatSettings((settings) => settings.agentModeSettings?.defaultEnabled ?? false);
  protected readonly agentMode = computed(() => this.agentModeRead.data() ?? null);

  protected readonly isUserControlled = computed(() => this.page.character().controlledBy === 'user');
  protected readonly profileId = computed(() =>
    this.isUserControlled() ? USER_CONTROLLED_PROFILE_ID : this.page.character().defaultConnectionProfileId || '',
  );
  protected readonly partners = computed(() =>
    this.page.userControlledCharacters().filter((one) => one.id !== this.page.characterId()),
  );
  protected readonly partnerWords = computed(() =>
    this.isUserControlled()
      ? 'Not applicable: you play this character, so there is no partner to stand in for you.'
      : 'The character you play who stands in for you in a new chat with them.',
  );

  protected save(patch: Partial<Character>, failure: string): void {
    void this.page.autosave.saveNow(patch, failure);
  }

  /** NONE is stored as null: "use the global default". */
  protected setTimestamps(config: TimestampConfig): void {
    this.save({ defaultTimestampConfig: config.mode === 'NONE' ? null : config }, 'The timestamp settings could not be saved.');
  }

  protected setProfile(profileId: string): void {
    // "User acts as character" is no profile: it hands the character over and
    // clears the stored one. A cleared value is null, never undefined, which
    // JSON drops and the server would read as "no change" (#237).
    this.save(
      profileId === USER_CONTROLLED_PROFILE_ID
        ? { controlledBy: 'user', defaultConnectionProfileId: null }
        : { controlledBy: 'llm', defaultConnectionProfileId: profileId || null },
      'The connection profile could not be saved.',
    );
  }

  protected async setPartner(id: string): Promise<void> {
    const { autosave } = this.page;
    const defaultPartnerId = id || null;
    autosave.patchCache({ defaultPartnerId });
    const saved = await autosave.run(
      () =>
        characterRequest(
          `/api/v1/characters/${this.page.characterId()}?action=set-default-partner`,
          { method: 'POST', body: { partnerId: defaultPartnerId } },
          PARTNER_FAILURE,
        ).then(() => true),
      PARTNER_FAILURE,
    );
    if (saved) {
      // New Chat seats a character's default partner from the character list.
      autosave.refreshListsFor({ defaultPartnerId });
    } else {
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(this.page.characterId()) });
    }
  }
}
