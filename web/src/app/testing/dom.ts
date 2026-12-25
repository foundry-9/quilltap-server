import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideZonelessChangeDetection, type Provider, type Type } from '@angular/core';

/**
 * Helpers for a primitive's spec: mount a host component in the document,
 * send it the DOM events a person would, and wait a frame.
 */

/** Mount `component` in the document (so focus and `document` listeners work) and run its first render. */
export function mount<T>(component: Type<T>, providers: Provider[] = []): { fixture: ComponentFixture<T>; element: HTMLElement } {
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection(), ...providers] });
  const fixture = TestBed.createComponent(component);
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement };
}

/** Let effects, queries and the render they schedule settle. */
export async function settle<T>(fixture: ComponentFixture<T>): Promise<void> {
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
}

/** One animation frame (a dialog takes focus a frame after it opens). */
export function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** A bubbling `keydown` on `target` (the document's active element by default). */
export function pressKey(key: string, target: EventTarget = document.activeElement ?? document.body, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

/** A bubbling `mousedown` on `target`, as a press that starts a click. */
export function pressMouse(target: EventTarget): MouseEvent {
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

/** The first element under `root` whose trimmed text is exactly `text`. */
export function byText(text: string, root: ParentNode = document): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>('*')].find(
    (element) => element.children.length === 0 && element.textContent?.trim() === text,
  );
  if (!found) throw new Error(`No element with the text “${text}”`);
  return found;
}

/** Remove what a spec left on the body (dialogs placed on the window, mounted fixtures). */
export function clearBody(): void {
  TestBed.resetTestingModule();
  document.body.replaceChildren();
}
