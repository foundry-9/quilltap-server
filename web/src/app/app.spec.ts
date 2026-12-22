import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { App } from './app';
import { appConfig } from './app.config';
import { clearBody } from './testing/dom';
import { ToastService } from './ui/toast.service';

@Component({
  selector: 'qt-test-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p data-testid="page">A page</p>`,
})
class Page {}

describe('App', () => {
  afterEach(() => clearBody());

  async function render() {
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: 'page', component: Page }])] });
    const fixture = TestBed.createComponent(App);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();
    await TestBed.inject(Router).navigateByUrl('/page');
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('draws the page the router chose', async () => {
    const element = await render();
    expect(element.querySelector('[data-testid="page"]')?.textContent).toBe('A page');
  });

  it('mounts the one toast region beside it, for every page', async () => {
    const element = await render();
    expect(element.querySelectorAll('qt-toast-region')).toHaveLength(1);
    TestBed.inject(ToastService).info('The kettle is on.');
    TestBed.tick();
    expect(element.querySelector('qt-toast-region')?.textContent).toContain('The kettle is on.');
  });

  it('is configured with a router', () => {
    TestBed.configureTestingModule({ providers: [...appConfig.providers] });
    expect(TestBed.inject(Router).config.some((route) => route.path === 'workspace')).toBe(true);
  });
});
