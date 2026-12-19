import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { HttpClient } from '@angular/common/http';
import { page } from 'vitest/browser';
import { vi } from 'vitest';
import { BranchMarkAttendanceComponent } from './branch-mark-attendance.component';
import { ToastService } from '../../../shared/toast/toast.service';

describe('Mark attendance action labels', () => {
  it.each([390, 768, 1440])('keeps labels visible within the toolbar at %s px', async width => {
    await page.viewport(width, 900);
    await TestBed.configureTestingModule({
      imports: [BranchMarkAttendanceComponent],
      providers: [
        { provide: HttpClient, useValue: {} },
        { provide: ToastService, useValue: {} },
      ],
    }).compileComponents();
    const host = document.createElement('app-branch-layout');
    host.className = 'workspace-ui';
    const main = document.createElement('main');
    host.append(main);
    document.body.append(host);
    const fixture = TestBed.createComponent(BranchMarkAttendanceComponent);
    vi.spyOn(fixture.componentInstance, 'load').mockImplementation(() => {});
    main.append(fixture.nativeElement);
    try {
      fixture.detectChanges();
      await fixture.whenStable();
      const toolbar = fixture.nativeElement.querySelector('.head-actions') as HTMLElement;
      const buttons = [...toolbar.querySelectorAll('button')];
      for (const text of ['Download Excel', 'Refresh']) {
        const button = buttons.find(b => b.textContent?.includes(text))!;
        expect(button).toBeTruthy();
        const label = button.querySelector('span')!;
        expect(getComputedStyle(label).display).not.toBe('none');
        const labelRect = label.getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        expect(labelRect.width).toBeGreaterThan(0);
        expect(labelRect.top).toBeGreaterThanOrEqual(rect.top);
        expect(labelRect.bottom).toBeLessThanOrEqual(rect.bottom);
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(width);
        expect(getComputedStyle(button, '::after').content).toMatch(/^(none|normal)$/);
      }
    } finally {
      fixture.destroy();
      host.remove();
      TestBed.resetTestingModule();
    }
  });
});
