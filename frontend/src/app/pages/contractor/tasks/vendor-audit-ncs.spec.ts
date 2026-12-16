import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { AuditsService } from '../../../core/audits.service';
import { AuthService } from '../../../core/auth.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { VendorAuditNcsComponent } from '../../shared-vendor/vendor-audit-ncs.component';

describe('Corrections an auditee has to send', () => {
  async function render(role: string) {
    const list = () =>
      of({
        publishedAt: '2099-01-01',
        counts: { total: 2, open: 1 },
        items: [
          {
            id: '1',
            documentName: 'Cut short',
            remark: 'Act\nRemark',
            status: 'NC_RAISED',
            vendorWindowUntil: null,
            point: { category: 'Contractor', serial: 7, requirement: 'Whole requirement', statute: 'Act', relevantForm: 'Form XVI' },
          },
          { id: '2', documentName: 'Wage register', remark: 'x', status: 'REUPLOADED', vendorWindowUntil: '2099-01-09' },
        ],
      });
    await TestBed.configureTestingModule({
      imports: [VendorAuditNcsComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'a' })) } },
        { provide: AuditsService, useValue: { branchListNcsForAudit: list, contractorListNcsForAudit: list } },
        { provide: AuthService, useValue: { getRoleCode: () => role } },
        { provide: ToastService, useValue: {} },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(VendorAuditNcsComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('names the checklist point and takes a file only while one is awaited', async () => {
    const el = await render('CONTRACTOR');
    const rows = [...el.querySelectorAll('.nc-row')];
    expect(rows[0].textContent).toContain('Contractor · Point 7');
    expect(rows[0].textContent).toContain('Whole requirement');
    expect(rows[0].textContent).toContain('Form XVI');
    expect(rows[0].textContent).not.toContain('Deadline');
    expect(rows[0].querySelector('input[type=file]')).not.toBeNull();
    expect(rows[1].textContent).toContain('Sent, waiting for the auditor');
    expect(rows[1].querySelector('input[type=file]')).toBeNull();
  });

  it.each([
    ['CONTRACTOR', '/contractor/audit-documents'],
    ['CLIENT', '/branch/audits'],
  ])('returns a %s to a page that exists', async (role, href) => {
    const el = await render(role);
    expect(el.querySelector('a.standard-action')?.getAttribute('href')).toBe(href);
  });
});
