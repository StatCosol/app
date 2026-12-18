import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { ToastHostComponent } from '../shared/toast/toast-host.component';
import { ToastService } from '../shared/toast/toast.service';

// The portal headers are 56-61px tall and keep Logout at the top right.
@Component({
  standalone: true,
  imports: [ToastHostComponent],
  template: `
    <header style="position: sticky; top: 0; height: 61px; display: flex; justify-content: flex-end; align-items: center; padding: 0 12px">
      <button type="button" aria-label="Logout" style="width: 44px; height: 44px">Out</button>
    </header>
    <app-toast-host />
  `,
})
class PortalWithToasts {}

describe('Message pop-ups and the header', () => {
  afterEach(() => TestBed.resetTestingModule());

  it.each([320, 375, 768, 1366])('leave Logout usable while a message shows at %s', async (width) => {
    await page.viewport(width, 800);
    const f = TestBed.createComponent(PortalWithToasts);
    TestBed.inject(ToastService).error('Choose a file first.', 'A second line so the message is as tall as a real one.');
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    const toast = f.nativeElement.querySelector('.toast') as HTMLElement;
    expect(toast).toBeTruthy();
    const logout = f.nativeElement.querySelector('[aria-label="Logout"]') as HTMLElement;
    const box = logout.getBoundingClientRect();
    expect(logout.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))).toBe(true);
    expect(toast.getBoundingClientRect().top).toBeGreaterThanOrEqual(f.nativeElement.querySelector('header').getBoundingClientRect().bottom);
  });
});
