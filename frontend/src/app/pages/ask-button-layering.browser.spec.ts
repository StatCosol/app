import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { AuthService } from '../core/auth.service';
import { AskStatcoComponent } from '../shared/components/ask-statco/ask-statco.component';
import { ModalComponent } from '../shared/ui/modal/modal.component';

@Component({ standalone: true, template: '' })
class BlankPage {}

@Component({
  standalone: true,
  imports: [AskStatcoComponent, ModalComponent],
  template: `
    <main>
      <div [class]="wrapper" style="min-height: 200px">
        <ui-modal title="Add Department" [isOpen]="formOpen">Form</ui-modal>
      </div>
    </main>
    <app-ask-statco />
  `,
})
class PortalPage {
  wrapper = 'page';
  formOpen = false;
}

// A long portal page whose last control sits in the bottom right corner, like Not Applicable on a
// re-upload card. As in the app, the portal sits inside main#main-content.
@Component({
  standalone: true,
  imports: [AskStatcoComponent],
  template: `
    <main id="main-content">
      <div class="workspace-ui">
        <main>
          <div style="height: 1400px">Cards</div>
          <div style="display: flex; justify-content: flex-end"><button type="button" class="last-control">Not Applicable</button></div>
        </main>
      </div>
    </main>
    <app-ask-statco />
  `,
})
class LongPortalPage {}

describe('Ask StatCo button and pop-up forms', () => {
  afterEach(() => TestBed.resetTestingModule());

  async function mount(wrapper: string, formOpen: boolean) {
    TestBed.configureTestingModule({
      imports: [PortalPage],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: '**', component: BlankPage }]),
        { provide: AuthService, useValue: { isLoggedIn: () => true, sessionReset$: new Subject<void>() } },
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/client/master-data');
    const fixture = TestBed.createComponent(PortalPage);
    fixture.componentInstance.wrapper = wrapper;
    fixture.componentInstance.formOpen = formOpen;
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    // Let the page entry animation finish: the trap only appears once it has ended.
    await Promise.all(root.querySelector(`.${wrapper}`)!.getAnimations().map((a) => a.finished));
    const button = root.querySelector('.ask-launcher')!;
    const box = button.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { root, buttonOnTop: button.contains(top) };
  }

  it.each(['page', 'role-content'])('keeps the button usable on a .%s page', async (wrapper) => {
    expect((await mount(wrapper, false)).buttonOnTop).toBe(true);
  });

  it.each(['page', 'role-content'])('puts an open form on a .%s page above the button and across the screen', async (wrapper) => {
    const { root, buttonOnTop } = await mount(wrapper, true);
    expect(buttonOnTop).toBe(false);
    const form = root.querySelector('[role="dialog"]')!.getBoundingClientRect();
    expect([form.top, form.left, form.height]).toEqual([0, 0, window.innerHeight]);
  });
});

describe('Ask StatCo button and the end of a page', () => {
  afterEach(() => TestBed.resetTestingModule());

  it.each([320, 375, 768, 1366])('lets the last control scroll clear of the button at %s', async (width) => {
    await page.viewport(width, 800);
    TestBed.configureTestingModule({
      imports: [LongPortalPage],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: '**', component: BlankPage }]),
        { provide: AuthService, useValue: { isLoggedIn: () => true, sessionReset$: new Subject<void>() } },
      ],
    });
    await TestBed.inject(Router).navigateByUrl('/branch/compliance/monthly');
    const fixture = TestBed.createComponent(LongPortalPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    const ask = root.querySelector('.ask-launcher')!.getBoundingClientRect();
    const last = root.querySelector('.last-control')!.getBoundingClientRect();
    const end = root.querySelector('.workspace-ui main')!.getBoundingClientRect().bottom;
    expect(ask.width).toBeGreaterThan(0);
    // Scrolled to the end of the page, the control must end at least 8px above the button.
    expect(end - last.bottom).toBeGreaterThanOrEqual(window.innerHeight - ask.top + 8);
  });
});
