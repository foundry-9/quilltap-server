import { ApplicationRef, EnvironmentInjector, inject, makeEnvironmentProviders, type EnvironmentProviders } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { diagramEngineFor } from '@/lib/markdown/diagrams';

import { DIAGRAM_FILE_DRAWER, DOCUMENT_EMBEDS, type DiagramFileDrawer, type DocumentEmbed } from '../../library/doors';
import type { DiagramHost } from './diagram-fence';

type DiagramDoor = typeof import('./diagram-fence');

/**
 * Fetches the drawing code, then runs `draw`; answers what undoes it, whether
 * or not it has run yet.
 */
function whenLoaded(draw: (door: DiagramDoor) => () => void): () => void {
  let cancelled = false;
  let undo: (() => void) | null = null;
  import('./diagram-fence').then(
    (door) => {
      if (!cancelled) undo = draw(door);
    },
    (error: unknown) => console.error('[diagrams] The drawing code would not load', { error: getErrorMessage(error) }),
  );
  return () => {
    cancelled = true;
    undo?.();
  };
}

/** Whether a drawn document holds a diagram fence or a diagram link: what the drawing code is fetched for. */
function holdsDiagram(root: HTMLElement): boolean {
  if (root.querySelector('.qt-diagram-link--unread[data-href]')) return true;
  return [...root.querySelectorAll('pre > code')].some((code) => diagramEngineFor(/language-(\w+)/.exec(code.className)?.[1]) !== null);
}

/**
 * Fills the Library's two diagram doors: a diagram file's preview, and the
 * diagram fences and links of a Markdown document. Both are drawn in the Clean
 * style, but in a character's message, which names its own.
 */
export function provideDiagrams(): EnvironmentProviders {
  const host = (): DiagramHost => ({ appRef: inject(ApplicationRef), environment: inject(EnvironmentInjector) });
  return makeEnvironmentProviders([
    {
      provide: DIAGRAM_FILE_DRAWER,
      useFactory: (): DiagramFileDrawer => {
        const ng = host();
        return (element, diagram) => whenLoaded((door) => door.drawDiagramFile(ng, element, diagram));
      },
    },
    {
      provide: DOCUMENT_EMBEDS,
      multi: true,
      useFactory: (): DocumentEmbed => {
        const ng = host();
        return (root, document, style = 'clean') => {
          if (!holdsDiagram(root)) return () => {};
          return whenLoaded((door) => {
            const undoFences = door.drawDiagramFences(ng, root, { style });
            const undoLinks = door.drawDiagramLinks(ng, root, document, style);
            return () => {
              undoLinks();
              undoFences();
            };
          });
        };
      },
    },
  ]);
}
