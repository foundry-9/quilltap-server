import { signal, type Signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { CHILD_SUBSYSTEM_IDS, DEFAULT_SUBSYSTEM_DEFINITIONS, type SubsystemId } from '@/lib/foundry/subsystem-defaults';
import type { SubsystemOverride } from '@/lib/themes/types';

import { clearBody } from '../testing/dom';
import { inContext } from '../testing/query-harness';
import {
  SUBSYSTEM_BACKDROP_REPORTER,
  injectAllSubsystemInfo,
  injectSubsystemBackgroundStyle,
  injectSubsystemInfo,
} from './subsystem-info';
import { ThemeService } from './theme.service';

describe('subsystem info', () => {
  const subsystems = signal<Record<string, SubsystemOverride> | null>(null);

  function configure(providers: unknown[] = []) {
    TestBed.configureTestingModule({
      providers: [{ provide: ThemeService, useValue: { subsystems } }, ...(providers as [])],
    });
  }

  beforeEach(() => subsystems.set(null));
  afterEach(() => clearBody());

  it('answers the default definition while the theme overrides nothing', () => {
    configure();
    const info = inContext(() => injectSubsystemInfo('salon'));

    expect(info()).toBe(DEFAULT_SUBSYSTEM_DEFINITIONS.salon);
  });

  it('merges the shown theme’s overrides on top, and follows a theme switch', () => {
    configure();
    const info = inContext(() => injectSubsystemInfo('salon'));

    subsystems.set({ salon: { name: 'The Conservatory', thumbnail: 'none' } });

    expect(info().name).toBe('The Conservatory');
    expect(info().description).toBe(DEFAULT_SUBSYSTEM_DEFINITIONS.salon.description);
    expect(info().thumbnail).toBe('');
    expect(info().backgroundImage).toBe(DEFAULT_SUBSYSTEM_DEFINITIONS.salon.backgroundImage);

    subsystems.set(null);
    expect(info()).toBe(DEFAULT_SUBSYSTEM_DEFINITIONS.salon);
  });

  it('follows the id when it is given as a signal', () => {
    configure();
    const id = signal<SubsystemId>('salon');
    const info = inContext(() => injectSubsystemInfo(id));

    id.set('aurora');

    expect(info()).toBe(DEFAULT_SUBSYSTEM_DEFINITIONS.aurora);
  });

  it('lists every child subsystem in the canonical order', () => {
    configure();
    const all = inContext(() => injectAllSubsystemInfo());
    subsystems.set({ aurora: { name: 'The Green Room' } });

    expect(all().map((entry) => entry.id)).toEqual(CHILD_SUBSYSTEM_IDS);
    expect(all().find((entry) => entry.id === 'aurora')?.name).toBe('The Green Room');
  });

  describe('the background style', () => {
    it('sets --story-background-url from the resolved image', () => {
      configure();
      const style = inContext(() => injectSubsystemBackgroundStyle('salon'));

      expect(style()).toEqual({
        '--story-background-url': `url(${DEFAULT_SUBSYSTEM_DEFINITIONS.salon.backgroundImage})`,
      });

      subsystems.set({ salon: { backgroundImage: '/api/themes/gaslight/salon.webp' } });
      expect(style()).toEqual({ '--story-background-url': 'url(/api/themes/gaslight/salon.webp)' });
    });

    it('is undefined when the theme shows no image', () => {
      configure();
      subsystems.set({ salon: { backgroundImage: 'none' } });
      const style = inContext(() => injectSubsystemBackgroundStyle('salon'));

      expect(style()).toBeUndefined();
    });

    it('hands the image to the workspace’s backdrop door, null when there is none', () => {
      let reported: Signal<string | null> | undefined;
      const report = vi.fn((url: Signal<string | null>) => {
        reported = url;
      });
      configure([{ provide: SUBSYSTEM_BACKDROP_REPORTER, useValue: report }]);

      inContext(() => injectSubsystemBackgroundStyle('salon'));

      expect(report).toHaveBeenCalledTimes(1);
      expect(reported?.()).toBe(DEFAULT_SUBSYSTEM_DEFINITIONS.salon.backgroundImage);
      subsystems.set({ salon: { backgroundImage: 'none' } });
      expect(reported?.()).toBeNull();
    });

    it('reports to nobody by default', () => {
      configure();

      expect(() => inContext(() => injectSubsystemBackgroundStyle('salon'))).not.toThrow();
    });
  });
});
