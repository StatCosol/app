import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { EMPTY, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CrmDueItemsService } from '../../../core/crm-due-items.service';
import { ProtectedFileService } from '../../../shared/files/services/protected-file.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { ClientReturnsComponent } from '../../client/compliance/client-returns.component';
import { CrmAmendmentsComponent } from '../amendments/crm-amendments.component';
import { CrmRenewalsComponent } from './crm-renewals.component';

const row = {
  id: 'f1', clientId: 'c', clientName: 'Client', branchId: 'b', branchName: 'Branch', category: 'RENEWAL', act: 'RENEWAL', title: 'Licence renewal',
  dueDate: '2026-10-07', status: 'OVERDUE', lastUpdatedAt: '2026-10-01', evidenceUrl: 'uploads/ack.pdf',
  approvalBlockedReason: 'Only a submitted filing can be approved', canReject: false,
};
const toast = { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() };

describe('CRM filing queues', () => {
  const files = { open: vi.fn((_path: string) => of(undefined)) };
  const svc = {
    getKpis: vi.fn((_p: any) => of({ overdue: 1, dueSoon: 0, thisMonth: 0, completed: 0 })),
    list: vi.fn((_p: any) => of({ items: [row], total: 1 })),
    getRenewalTimeline: () => EMPTY,
    getAmendment: () => EMPTY,
    getTimeline: () => EMPTY,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        { provide: CrmDueItemsService, useValue: svc },
        { provide: ProtectedFileService, useValue: files },
        { provide: ToastService, useValue: toast },
        { provide: ConfirmDialogService, useValue: {} },
        { provide: Router, useValue: { navigate: vi.fn() } },
      ],
    });
  });

  for (const type of [CrmRenewalsComponent, CrmAmendmentsComponent]) {
    it(`${type.name} shows every month at first and keeps totals on the chosen branch`, () => {
      TestBed.overrideComponent(type as any, { set: { template: '', imports: [] } });
      const page = TestBed.createComponent(type as any).componentInstance as any;
      page.branchId = 'b';
      page.load();
      expect(svc.list.mock.calls[0][0].month).toBe('');
      expect(svc.getKpis.mock.calls[0][0]).toMatchObject({ month: '', branchId: 'b' });
      page.openFile('uploads/ack.pdf');
      expect(files.open).toHaveBeenCalledWith('uploads/ack.pdf');
    });
  }
});

describe('LegitX filings', () => {
  it('offers upload and submit to branch users only, as the server does', () => {
    const page = Object.create(ClientReturnsComponent.prototype);
    page.isMasterUser = true;
    expect(page.canUpload()).toBe(false);
    page.isMasterUser = false;
    expect(page.canUpload()).toBe(true);
  });
});
