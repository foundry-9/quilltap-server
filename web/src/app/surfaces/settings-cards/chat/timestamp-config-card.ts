import { ChangeDetectionStrategy, Component, booleanAttribute, computed, input, output } from '@angular/core';

import { type TimestampConfig, type TimestampMode } from '@/lib/schemas/settings.types';
import { browserTimeZone, supportedTimeZones } from '@/lib/ui/settings/card-fields';
import { DEFAULT_TIMESTAMP_CONFIG, TIMESTAMP_FORMATS, TIMESTAMP_MODES } from '@/lib/ui/settings/chat-settings-options';

import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';

const DEFAULT_INTERVAL_MINUTES = 15;

/**
 * What a chat tells its models of the date and time: when, in what form, by
 * whose clock, and whether the clock is a made-up one. The port of
 * `TimestampConfigCard`
 * (`components/settings/chat-settings/components/TimestampConfigCard.tsx`).
 *
 * It is controlled and saves nothing, so it stands anywhere: the New Chat form
 * (lane L2) and a chat's own settings (lane L7) embed it. Bind `config` (null
 * means the default) and store what `(changed)` hands back, which is always the
 * whole configuration. `compact` is the small form, with a line of summary.
 *
 * @example
 * <qt-timestamp-config-card compact [config]="timestampConfig()" (changed)="setTimestampConfig($event)" />
 */
@Component({
  selector: 'qt-timestamp-config-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED],
  host: {
    class: 'block space-y-4',
    '[class]': "(compact() ? 'qt-text-small' : '') + (disabled() ? ' opacity-60 pointer-events-none' : '')",
  },
  template: `
    <div>
      <p class="block qt-text-label mb-2" [id]="id + '-mode'">Timestamp Injection Mode</p>
      <div role="radiogroup" [attr.aria-labelledby]="id + '-mode'" [class]="compact() ? 'space-y-2' : 'space-y-2 space-y-3'">
        @for (mode of modes; track mode.value) {
          <label
            class="flex items-start gap-3 p-3 border qt-border-default rounded qt-hover-accent cursor-pointer transition-colors"
            [class]="disabled() ? 'opacity-50 cursor-not-allowed' : ''"
          >
            <input
              type="radio"
              class="mt-1"
              [attr.name]="id + '-timestampMode'"
              [value]="mode.value"
              [qtChecked]="shown().mode === mode.value"
              [disabled]="disabled()"
              (qtCheckedChange)="setMode(mode.value)"
            />
            <div class="flex-1">
              <div class="font-medium qt-text-primary">{{ mode.label }}</div>
              <div class="qt-text-secondary">{{ mode.description }}</div>
            </div>
          </label>
        }
      </div>
    </div>

    @if (shown().mode === 'EVERY_N_MINUTES') {
      <div>
        <label class="block qt-text-label mb-2" [attr.for]="id + '-interval'">Interval (minutes)</label>
        <input
          type="number"
          min="1"
          step="1"
          class="w-32 px-3 py-2 border qt-border-default rounded qt-bg-default qt-text-primary focus:outline-none focus:ring-2 qt-focus-ring"
          [id]="id + '-interval'"
          [disabled]="disabled()"
          [qtValue]="interval()"
          (qtValueChange)="setInterval($event)"
        />
        <p class="qt-text-secondary mt-1 text-xs">
          The Host will announce the time at most once every {{ interval() }} minute{{ interval() === 1 ? '' : 's' }}. The
          first message in the conversation always gets an announcement.
        </p>
      </div>
    }

    @if (shown().mode !== 'NONE') {
      <div>
        <label class="block qt-text-label mb-2" [attr.for]="id + '-format'">Timestamp Format</label>
        <select
          class="w-full qt-select"
          [id]="id + '-format'"
          [qtValue]="shown().format"
          [disabled]="disabled()"
          (qtValueChange)="change({ format: $any($event) })"
        >
          @for (format of formats; track format.value) {
            <option [value]="format.value">{{ format.label }}{{ format.example ? ' - ' + format.example : '' }}</option>
          }
        </select>
        <p class="qt-text-secondary mt-1 text-xs">{{ formatDescription() }}</p>
      </div>

      @if (shown().format === 'CUSTOM') {
        <div>
          <label class="block qt-text-label mb-2" [attr.for]="id + '-custom-format'">Custom Format String</label>
          <input
            type="text"
            class="qt-input"
            placeholder="e.g., 'PPpp' or 'yyyy-MM-dd HH:mm:ss'"
            [id]="id + '-custom-format'"
            [disabled]="disabled()"
            [qtValue]="shown().customFormat || ''"
            (qtValueChange)="change({ customFormat: $event || null })"
          />
          <p class="qt-text-secondary mt-1 text-xs">
            Uses date-fns format tokens. See
            <a
              href="https://date-fns.org/docs/format"
              target="_blank"
              rel="noopener noreferrer"
              class="qt-text-brand hover:underline"
              >date-fns documentation</a
            >
            for available tokens.
          </p>
        </div>
      }

      <div>
        <label class="block qt-text-label mb-2" [attr.for]="id + '-timezone'">Timezone</label>
        <div class="flex gap-2">
          <input
            type="text"
            class="flex-1 px-3 py-2 border qt-border-default rounded qt-bg-default qt-text-primary focus:outline-none focus:ring-2 qt-focus-ring"
            [id]="id + '-timezone'"
            [attr.list]="id + '-timezones'"
            [placeholder]="here ?? 'e.g., America/New_York'"
            [disabled]="disabled()"
            [qtValue]="shown().timezone || ''"
            (qtValueChange)="change({ timezone: $event || null })"
          />
          <button
            type="button"
            class="px-3 py-2 text-xs border qt-border-default rounded qt-hover-accent transition-colors qt-text-secondary whitespace-nowrap"
            title="Set to your browser's detected timezone"
            [disabled]="disabled()"
            (click)="detectTimezone()"
          >
            Detect
          </button>
          @if (shown().timezone) {
            <button
              type="button"
              class="px-3 py-2 text-xs border qt-border-default rounded qt-hover-accent transition-colors qt-text-secondary whitespace-nowrap"
              title="Clear timezone override (use server default)"
              [disabled]="disabled()"
              (click)="change({ timezone: null })"
            >
              Clear
            </button>
          }
        </div>
        <datalist [id]="id + '-timezones'">
          @for (zone of zones; track zone) {
            <option [value]="zone"></option>
          }
        </datalist>
        <p class="qt-text-secondary mt-1 text-xs">
          {{
            shown().timezone
              ? 'Using timezone: ' + shown().timezone
              : 'Using server default timezone. Set a timezone to ensure timestamps match your local time.'
          }}
        </p>
      </div>

      <div>
        <p class="block qt-text-label mb-2">Injection Method</p>
        <label class="flex items-start gap-3 p-3 border qt-border-default rounded qt-hover-accent cursor-pointer transition-colors">
          <input
            type="checkbox"
            class="mt-1"
            [qtChecked]="shown().autoPrepend"
            [disabled]="disabled()"
            (qtCheckedChange)="change({ autoPrepend: $event })"
          />
          <div class="flex-1">
            <div class="font-medium qt-text-primary">Auto-prepend to system prompt</div>
            <div class="qt-text-secondary text-xs">{{ prependLine() }}</div>
          </div>
        </label>
      </div>

      <div>
        <p class="block qt-text-label mb-2">Fictional Time</p>
        <label class="flex items-start gap-3 p-3 border qt-border-default rounded qt-hover-accent cursor-pointer transition-colors">
          <input
            type="checkbox"
            class="mt-1"
            [qtChecked]="shown().useFictionalTime"
            [disabled]="disabled()"
            (qtCheckedChange)="change({ useFictionalTime: $event })"
          />
          <div class="flex-1">
            <div class="font-medium qt-text-primary">Use fictional time</div>
            <div class="qt-text-secondary text-xs">
              Instead of real-time, start the clock at a fictional moment. It then keeps pace with the real one, hour for hour
            </div>
          </div>
        </label>
      </div>

      @if (shown().useFictionalTime) {
        <div>
          <label class="block qt-text-label mb-2" [attr.for]="id + '-fictional'">Fictional Base Timestamp</label>
          <input
            type="datetime-local"
            class="qt-input"
            [id]="id + '-fictional'"
            [disabled]="disabled()"
            [qtValue]="shown().fictionalBaseTimestamp || ''"
            (qtValueChange)="change({ fictionalBaseTimestamp: $event || null })"
          />
          <p class="qt-text-secondary mt-1 text-xs">
            The hour at which the tale begins, read as a clock in the timezone set above. From there it advances one minute for every minute that passes in the waking world; the clock starts when the chat is created.
          </p>
        </div>
      }
    }

    @if (compact()) {
      <div class="mt-4 p-2 qt-bg-muted rounded text-xs qt-text-secondary">{{ summary() }}</div>
    }
  `,
})
export class TimestampConfigCard {
  /** The configuration in force; null or undefined for the default. */
  readonly config = input<TimestampConfig | null | undefined>(null);
  readonly compact = input(false, { transform: booleanAttribute });
  readonly disabled = input(false);
  /** The whole configuration, with the change in it. */
  readonly changed = output<TimestampConfig>();

  protected readonly id = fieldId();
  protected readonly modes = TIMESTAMP_MODES;
  protected readonly formats = TIMESTAMP_FORMATS;
  protected readonly here = browserTimeZone();
  protected readonly zones = supportedTimeZones();

  protected readonly shown = computed(() => this.config() ?? DEFAULT_TIMESTAMP_CONFIG);
  protected readonly interval = computed(() => this.shown().intervalMinutes ?? DEFAULT_INTERVAL_MINUTES);
  protected readonly formatDescription = computed(
    () => this.formats.find((format) => format.value === this.shown().format)?.description,
  );
  protected readonly prependLine = computed(() =>
    this.shown().autoPrepend
      ? 'Timestamp will be automatically prepended to system prompt'
      : 'Use {{timestamp}} template variable in system prompt instead',
  );
  protected readonly summary = computed(() => {
    const { mode, format, useFictionalTime } = this.shown();
    if (mode === 'NONE') return 'Timestamp injection is disabled';
    const every = `every ${this.interval()} minute${this.interval() === 1 ? '' : 's'}`;
    const when =
      mode === 'START_ONLY' ? 'at conversation start' : mode === 'EVERY_N_MINUTES' ? every : 'with every message';
    return `Timestamps will be injected ${when} in ${format} format${useFictionalTime ? ' (fictional time)' : ''}`;
  });

  protected change(change: Partial<TimestampConfig>): void {
    if (!this.disabled()) this.changed.emit({ ...this.shown(), ...change });
  }

  protected setMode(mode: TimestampMode): void {
    // The interval starts at something sensible the first time it is wanted.
    const seed = mode === 'EVERY_N_MINUTES' && !this.shown().intervalMinutes;
    this.change({ mode, ...(seed ? { intervalMinutes: DEFAULT_INTERVAL_MINUTES } : {}) });
  }

  protected setInterval(typed: string): void {
    const minutes = Number.parseInt(typed, 10);
    this.change({ intervalMinutes: minutes >= 1 ? minutes : 1 });
  }

  protected detectTimezone(): void {
    const timezone = browserTimeZone();
    if (timezone) this.change({ timezone });
  }
}
