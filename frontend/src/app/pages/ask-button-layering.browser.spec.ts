import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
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
