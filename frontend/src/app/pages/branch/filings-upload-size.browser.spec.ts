import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { AuthService } from '../../core/auth.service';
import { ClientComplianceService } from '../../core/client-compliance.service';
import { ReturnsService } from '../../core/returns.service';
import { ProtectedFileService } from '../../shared/files/services/protected-file.service';
import { ToastService } from '../../shared/toast/toast.service';
import { ClientReturnsComponent } from '../client/compliance/client-returns.component';

describe('Filings: Ack and Challan upload buttons', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    document.querySelectorAll('app-client-returns').forEach((e) => e.remove());
  });

  it.each([375, 768, 1024, 1366])('are at least 36px high at %spx', async (width) => {
    await page.viewport(width, 800);
    const params = convertToParamMap({});
    TestBed.configureTestingModule({
      imports: [ClientReturnsComponent],
      providers: [
        {
          provide: ReturnsService,
          useValue: {
            listFilings: () => of([{ id: 'f1', status: 'PENDING', branchId: 'b1', branchName: 'One', lawType: 'PF', returnType: 'ECR', periodYear: 2078, periodMonth: 3 }]),
            listTypes: () => of([]),
          },
        },
        { provide: ClientComplianceService, useValue: { getBranches: () => of([{ id: 'b1', branchName: 'One' }]) } },
        { provide: AuthService, useValue: { isMasterUser: () => false, getUser: () => ({ clientId: 'c' }), getBranchIds: () => ['b1'] } },
        { provide: ToastService, useValue: { error: vi.fn(), info: vi.fn() } },
        { provide: ProtectedFileService, useValue: { open: vi.fn(() => of(undefined)) } },
        { provide: Router, useValue: { navigate: vi.fn().mockResolvedValue(true) } },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: params, data: { portal: 'branch' } }, queryParamMap: new BehaviorSubject(params) } },
      ],
    });
    const fixture = TestBed.createComponent(ClientReturnsComponent);
    document.body.append(fixture.nativeElement);
    fixture.detectChanges();
    const buttons = [...fixture.nativeElement.querySelectorAll('label.upload-proof')] as HTMLElement[];
    expect(buttons.length).toBe(2);
    for (const b of buttons) expect(b.getBoundingClientRect().height).toBeGreaterThanOrEqual(36 - 0.5);
  });
});
