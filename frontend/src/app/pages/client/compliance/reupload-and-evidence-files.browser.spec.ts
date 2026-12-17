import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { AuthService } from '../../../core/auth.service';
import { ClientComplianceService } from '../../../core/client-compliance.service';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';
import { ComplianceApiService } from '../../../shared/services/compliance-api.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { BranchReuploadInboxComponent } from '../../branch/compliance/branch-reupload-inbox.component';
import { ClientMcdComponent } from './client-mcd.component';
import { ClientReuploadInboxComponent } from './client-reupload-inbox.component';

/**
 * Stored files only open with the sign-in: evidence and re-upload files are
 * fetched through ProtectedFileService, never linked by their storage path.
 * A returned document can be submitted once a corrected file was uploaded.
 */

const rows = [
  {
    id: 'r1', status: 'OPEN', documentType: 'COMPLIANCE_EVIDENCE',
    latestFileUrl: 'uploads/compliance/returned.pdf', latestFileName: 'returned.pdf', latestUpload: null,
  },
  {
    id: 'r2', status: 'OPEN', documentType: 'COMPLIANCE_EVIDENCE',
    latestFileUrl: 'uploads/compliance/fixed.pdf', latestFileName: 'fixed.pdf',
    latestUpload: { versionId: 'v1', fileName: 'fixed.pdf' },
  },
];

function setup() {
  const open = vi.fn(() => of(undefined));
  const api = {
    branchListReuploadRequests: vi.fn(() => of({ data: rows })),
    clientListReuploadRequests: vi.fn(() => of({ data: rows })),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: ProtectedFileService, useValue: { open } },
      { provide: ComplianceApiService, useValue: api },
      { provide: ToastService, useValue: { error: vi.fn(), success: vi.fn(), info: vi.fn() } },
      { provide: ConfirmDialogService, useValue: { confirm: vi.fn(async () => true) } },
      { provide: AuthService, useValue: { getUser: () => ({ userType: 'MASTER' }) } },
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
      {
        provide: ClientComplianceService,
        useValue: {
          getBranches: () => of([{ id: 'b1', branchName: 'North' }]),
          getTasks: () => of({ data: [{ id: 7, title: 'Monthly return', status: 'IN_PROGRESS', periodYear: 2105, periodMonth: 1 }] }),
          getMcdItems: () => of({ data: [{
            id: 1, itemLabel: 'Wage register', status: 'SUBMITTED', evidenceCount: 1,
            evidenceFiles: [{ id: 3, fileName: 'wages.pdf', filePath: 'uploads/compliance/wages.pdf' }],
          }] }),
        },
      },
    ],
  });
  return { open };
}

function inboxCase(name: string, component: any) {
  describe(name, () => {
    it('downloads the returned file with the sign-in and submits only after a corrected upload', async () => {
      const { open } = setup();
      const fixture = TestBed.createComponent(component);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const el: HTMLElement = fixture.nativeElement;
      const cards = Array.from(el.querySelectorAll<HTMLElement>('.space-y-4 > div'));
      expect(cards.length).toBe(2);
      const submit = (card: HTMLElement) =>
        Array.from(card.querySelectorAll<HTMLButtonElement>('button')).find(b => /Submit/.test(b.textContent || ''))!;
      // r1 has no corrected upload: Submit stays off. r2 has one: Submit is on.
      expect(cards.map(c => submit(c).disabled).sort()).toEqual([false, true]);
      expect(el.querySelector('a[href*="uploads/compliance"]')).toBeNull();
      const download = cards.find(c => submit(c).disabled)!.querySelector<HTMLElement>('[aria-label="Download latest"]')!;
      download.click();
      expect(open).toHaveBeenCalledWith('uploads/compliance/returned.pdf', 'returned.pdf');
    });
  });
}

inboxCase('BranchDesk re-upload inbox', BranchReuploadInboxComponent);
inboxCase('LegitX re-upload inbox', ClientReuploadInboxComponent);

describe('LegitX monthly upload evidence', () => {
  it('opens an evidence file with the sign-in instead of linking its storage path', async () => {
    const { open } = setup();
    const fixture = TestBed.createComponent(ClientMcdComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('a[href*="uploads/compliance"]')).toBeNull();
    const file = Array.from(el.querySelectorAll<HTMLElement>('a, button')).find(x => x.textContent?.trim() === 'wages.pdf');
    expect(file).toBeTruthy();
    file!.click();
    expect(open).toHaveBeenCalledWith('uploads/compliance/wages.pdf', 'wages.pdf');
  });
});
