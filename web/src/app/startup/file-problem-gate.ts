import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import type { StartupFileProblem } from '@/lib/startup/startup-stops.types';
import { injectHealth } from './health';

interface FileProblemWords {
  heading: string;
  /** What the absence, or the emptiness, of the file means. */
  causes: Record<StartupFileProblem['cause'], string>;
}

/** The words for each file that can stop start-up. Another file is another entry. */
const WORDS: Record<StartupFileProblem['file'], FileProblemWords> = {
  'mount-index': {
    heading: 'The Archive Has Gone Missing',
    causes: {
      missing:
        'The House has looked high and low, and the volume in which your characters, their wardrobes and your papers are written is not upon its shelf. Rather than open a blank one in its place and pretend that nobody had ever called, Quilltap has stopped at the threshold. It has made nothing and altered nothing.',
      empty:
        'There is a volume upon the shelf where your characters, their wardrobes and your papers ought to be written, and it holds none of your characters. Most likely it was opened fresh when the true one could not be found. Rather than carry on as though nobody had ever called, Quilltap has stopped at the threshold.',
    },
  },
};

/**
 * The full-screen notice shown when a file the instance cannot start without
 * is missing, or is there and empty. One page for every such file: `WORDS` has
 * an entry for each.
 *
 * It is a blocked state of the whole window, not a dialog: there is nothing
 * to dismiss and nothing behind it to return to.
 */
@Component({
  selector: 'qt-file-problem-gate',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (problem(); as file) {
      <div class="fixed inset-0 z-[9999] flex items-center justify-center overflow-auto qt-pretheme-bg">
        <div class="qt-card mx-4 max-w-lg p-8 text-center">
          <div class="text-4xl mb-4" aria-hidden="true">&#x26A0;&#xFE0F;</div>
          <h1 class="qt-heading-lg mb-2">{{ words()?.heading }}</h1>
          <p class="qt-text-secondary mb-6">{{ words()?.causes?.[file.cause] }}</p>

          <div class="qt-bg-surface-alt rounded-lg p-4 text-left text-sm mb-6 space-y-1">
            <div>
              <span class="qt-text-secondary">{{ file.cause === 'missing' ? 'Missing file:' : 'Empty file:' }}</span>&ngsp;
              <code class="qt-code-inline break-all">{{ file.fileName }}</code>
            </div>
            <div>
              <span class="qt-text-secondary">It belongs in:</span>&ngsp;
              <code class="qt-code-inline break-all">{{ file.folder }}</code>
            </div>
          </div>

          <div class="text-left text-sm space-y-3">
            <p class="font-medium">To set things right, stop Quilltap first, and then:</p>
            <ol class="list-decimal list-inside space-y-2 qt-text-secondary">
              @if (file.cause === 'empty') {
                <li>
                  Move the file that is there now to some other folder, with any beside it that
                  ends in <code class="qt-code-inline">-journal</code>,
                  <code class="qt-code-inline">-wal</code> or
                  <code class="qt-code-inline">-shm</code>. Keep them: should anything have been
                  written there since, it is written nowhere else.
                </li>
              }
              <li>
                If the original <code class="qt-code-inline">{{ file.fileName }}</code> was moved,
                or left behind when this folder was copied, put it back in the folder above; it
                comes home with any <code class="qt-code-inline">-journal</code>,
                <code class="qt-code-inline">-wal</code> and
                <code class="qt-code-inline">-shm</code> files of its own.
              </li>
              <li>
                If it is nowhere to be found, restore a backup: take the database files of the
                same date from <code class="qt-code-inline">backups</code> in that folder, and give
                each its ordinary name again. For each, first remove any file of the old name that
                ends in <code class="qt-code-inline">-journal</code>,
                <code class="qt-code-inline">-wal</code> or
                <code class="qt-code-inline">-shm</code>. Whatever was written after that date will
                not come back.
              </li>
              <li>Start Quilltap again.</li>
            </ol>
          </div>

          <p class="qt-text-secondary text-xs mt-6">
            This page will take its leave of its own accord once Quilltap has started properly.
          </p>
        </div>
      </div>
    }
  `,
})
export class FileProblemGate {
  private readonly health = injectHealth();

  protected readonly problem = computed(() => this.health().fileProblem);
  protected readonly words = computed(() => {
    const problem = this.problem();
    return problem && WORDS[problem.file];
  });
}
