import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditeeAuditDocumentsComponent } from '../../shared/statutory-audit-entry/auditee-audit-documents.component';

describe('Audit documents: which audit is open', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('shows the chosen audit’s period and mode beside the checklist, not only in the cut-off picker', () => {
    vi.spyOn(AuditeeAuditDocumentsComponent.prototype, 'ngOnInit').mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      imports: [AuditeeAuditDocumentsComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(AuditeeAuditDocumentsComponent);
    Object.assign(fixture.componentInstance, {
      loading: false,
      audits: [
        { id: 'a1', auditCode: 'AUD-2078-001', branchName: 'Alpha One', periodCode: '2078-03', mode: 'ONLINE' },
        { id: 'a2', auditCode: 'AUD-2078-002', branchName: 'Alpha One', periodCode: '2078-04', mode: 'PHYSICAL' },
      ],
      auditId: 'a2',
      mode: 'PHYSICAL',
      auditeeName: 'Unit',
      items: [{ id: 'p1', serial: 1, category: 'General', description: 'Register', statute: 'Act' }],
    });
    fixture.detectChanges();
    const context = (fixture.nativeElement.querySelector('.context')?.textContent || '').replace(/\s+/g, ' ');
    expect(context).toContain('AUD-2078-002');
    expect(context).toContain('Period 2078-04');
    expect(context).toContain('On-site audit');
    expect(context).not.toContain('2078-03');
  });
});
