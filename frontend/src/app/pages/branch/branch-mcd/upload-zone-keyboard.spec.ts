import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../../core/auth.service';
import { BranchPeriodicUploadsPageComponent } from '../branch-periodic-uploads/branch-periodic-uploads-page.component';
import { BranchMcdComponent } from './branch-mcd.component';

const auth = { getBranchIds: () => ['b1'], getUser: () => ({ branchIds: ['b1'] }), isMasterUser: () => false };

describe('Upload dialog file area works from the keyboard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
    document.querySelectorAll('ui-modal, .fixed').forEach((e) => e.remove());
  });

  const screens: [string, Type<any>][] = [
    ['Monthly compliance', BranchMcdComponent],
    ['Periodic uploads', BranchPeriodicUploadsPageComponent],
  ];
  it.each(screens)('%s: the file area is a named, focusable button that Enter and Space open', async (_name, type) => {
    vi.spyOn(type.prototype as any, 'ngOnInit').mockImplementation(() => {});
    TestBed.configureTestingModule({
      imports: [type],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: auth }],
    });
    const fixture = TestBed.createComponent(type);
    Object.assign(fixture.componentInstance as any, {
      showUploadModal: true,
      uploadTarget: { returnCode: 'R1', returnName: 'Wage register', frequency: 'MONTHLY' },
    });
    fixture.detectChanges();
    await fixture.whenStable();
    const zone = document.querySelector<HTMLElement>('.upload-zone')!;
    expect(zone).toBeTruthy();
    expect(zone.getAttribute('role')).toBe('button');
    expect(zone.tabIndex).toBe(0);
    expect(zone.getAttribute('aria-label')).toMatch(/choose a file/i);
    const picks = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    zone.focus();
    expect(document.activeElement).toBe(zone);
    zone.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    zone.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(picks).toHaveBeenCalledTimes(2);
  });
});
