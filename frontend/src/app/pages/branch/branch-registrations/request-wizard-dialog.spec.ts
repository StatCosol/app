import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../../core/auth.service';
import { BranchRegistrationsComponent } from './branch-registrations.component';

describe('Registration request wizard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
    document.querySelectorAll('app-branch-registrations, button.opener').forEach((e) => e.remove());
  });

  it('is a real dialog: focus moves in, Escape closes it, focus returns to the opener', async () => {
    vi.spyOn(BranchRegistrationsComponent.prototype, 'ngOnInit').mockImplementation(() => {});
    TestBed.configureTestingModule({
      imports: [BranchRegistrationsComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: { getBranchIds: () => ['b1'], getUser: () => ({}) } }],
    });
    const fixture = TestBed.createComponent(BranchRegistrationsComponent);
    document.body.append(fixture.nativeElement);
    const opener = document.createElement('button');
    opener.className = 'opener';
    document.body.append(opener);
    opener.focus();
    const page = fixture.componentInstance;
    page.openRequestModal('APPLY');
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r));
    const dialog = fixture.nativeElement.querySelector('section.modal-panel') as HTMLElement;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toContain('Registration Request');
    expect(dialog.contains(document.activeElement)).toBe(true);
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(page.requestModalOpen).toBe(false);
    expect(fixture.nativeElement.querySelector('section.modal-panel')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
