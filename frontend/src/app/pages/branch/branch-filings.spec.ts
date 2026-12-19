import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ClientComplianceService } from '../../core/client-compliance.service';
import { ReturnsService } from '../../core/returns.service';
import { ProtectedFileService } from '../../shared/files/services/protected-file.service';
import { ToastService } from '../../shared/toast/toast.service';
import { ClientReturnsComponent } from '../client/compliance/client-returns.component';

const filing = (id: string, status: string, extra = {}) => ({ id, status, branchId: 'b1', branchName: 'One', lawType: 'PF', returnType: id, periodYear: 2026, periodMonth: 11, ...extra });

describe('BranchDesk filings', () => {
  const api = {
    listFilings: vi.fn((_filters: any) => of([
      filing('new', 'PENDING'),
      filing('back', 'REJECTED', { ackFilePath: 'uploads/a.pdf', ackNumber: 'A-1', crmLastNote: 'Wrong month' }),
      filing('ready', 'IN_PROGRESS', { periodYear: 2025, uploadedByRole: 'CRM', ackFilePath: 'uploads/a.pdf', ackNumber: 'A-1' }),
      filing('sent', 'SUBMITTED', { ackFilePath: 'uploads/a.pdf', ackNumber: 'A-1' }),
      filing('done', 'APPROVED', { ackFilePath: 'uploads/a.pdf', challanFilePath: 'uploads/c.pdf' }),
    ])),
    listTypes: () => of([]),
    uploadAck: vi.fn((_id: string, _file: File, _no?: string) => of({})),
    uploadChallan: vi.fn(() => of({})),
    submitFiling: vi.fn((_id: string) => of({})),
  };
  const toast = { error: vi.fn(), info: vi.fn() };
  let el: HTMLElement;
  let page: ClientReturnsComponent;

  function render(master = false) {
    vi.clearAllMocks();
    const params = convertToParamMap({});
    TestBed.configureTestingModule({
      imports: [ClientReturnsComponent],
      providers: [
        { provide: ReturnsService, useValue: api },
        { provide: ClientComplianceService, useValue: { getBranches: () => of([{ id: 'b1', branchName: 'One' }, { id: 'b2', branchName: 'Two' }]) } },
        { provide: AuthService, useValue: { isMasterUser: () => master, getUser: () => ({ clientId: 'c' }), getBranchIds: () => ['b1', 'b2'] } },
        { provide: ToastService, useValue: toast },
        { provide: ProtectedFileService, useValue: { open: vi.fn(() => of(undefined)) } },
        { provide: Router, useValue: { navigate: vi.fn().mockResolvedValue(true) } },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: params, data: { portal: master ? 'client' : 'branch' } }, queryParamMap: new BehaviorSubject(params) } },
      ],
    });
    const fixture = TestBed.createComponent(ClientReturnsComponent);
    page = fixture.componentInstance;
    fixture.detectChanges();
    el = fixture.nativeElement;
  }
  const tableRow = (id: string) => [...el.querySelectorAll('tbody tr')].find((r) => r.querySelector('.font-semibold')?.textContent === id)!;
  const files = (id: string) => tableRow(id).querySelectorAll('input[type=file]').length;
  const submit = (id: string) => [...tableRow(id).querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Submit');

  it('opens both proof links in LegitX without offering upload or submission', () => {
    render(true);
    const row = tableRow('done');
    const proof = TestBed.inject(ProtectedFileService);
    row.querySelector<HTMLButtonElement>('[aria-label="View acknowledgement"]')!.click();
    row.querySelector<HTMLButtonElement>('[aria-label="View challan"]')!.click();
    expect(proof.open).toHaveBeenNthCalledWith(1, 'uploads/a.pdf');
    expect(proof.open).toHaveBeenNthCalledWith(2, 'uploads/c.pdf');
    expect(el.querySelector('input[type=file]')).toBeNull();
    expect(submit('ready')).toBeUndefined();
    expect(el.textContent).not.toContain('submit for CRM review');
    expect(api.submitFiling).not.toHaveBeenCalled();
  });

  describe('Branch filing actions', () => {
    beforeEach(() => render());
    it('starts with every branch the user works for', () => {
      expect(api.listFilings.mock.calls[0][0].branchId).toBe('');
    });

    it('opens a filing of an earlier year from its task', () => {
      page.filters.branchId = 'b1';
      page.filters.periodYear = 2026;
      page.filters.periodMonth = 4;
      page.focusedFilingId = 'ready';
      page.loadFilings();
      expect(api.listFilings.mock.lastCall![0]).toEqual({ filingId: 'ready', branchId: 'b1' });
      expect(page.visibleFilings.map((f) => f.id)).toEqual(['ready']);
      expect(tableRow('ready').textContent).toContain('2025');
      expect(tableRow('ready').textContent).toContain('Proof added by your CRM');
      page.clearFilingFocus();
      expect(api.listFilings.mock.lastCall![0]).toMatchObject({ branchId: 'b1', periodYear: 2026, periodMonth: 4 });
    });

    it('offers upload and submit only where the server accepts them', () => {
      expect([files('new'), files('back'), files('ready'), files('sent'), files('done')]).toEqual([2, 2, 2, 1, 0]);
      expect(submit('ready')).toBeTruthy();
      for (const id of ['new', 'back', 'sent', 'done']) expect(submit(id)).toBeFalsy();
      expect(tableRow('back').textContent).toContain('Wrong month');
    });

    it('asks for the acknowledgement number the CRM needs, then sends both', () => {
      const otherRow = tableRow('ready');
      const file = new File(['x'], 'ack.pdf', { type: 'application/pdf' });
      const event = { target: { files: [file], value: 'x' } } as any;
      page.upload('ack', page.filings[0], event);
      expect(api.uploadAck).not.toHaveBeenCalled();
      expect(toast.info).toHaveBeenCalled();
      page.filings[0].ackNumber = ' ACK-9 ';
      page.upload('ack', page.filings[0], event);
      expect(api.uploadAck).toHaveBeenCalledWith('new', file, 'ACK-9');
      expect(tableRow('ready')).toBe(otherRow);
    });
  });
});
