import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it } from 'vitest';
import { ChecklistAuditsNoticeComponent, openChecklistAudits } from '../../../shared/statutory-audit-entry/checklist-audits-notice.component';
import { CONTRACTOR_ROUTES } from '../contractor.routes';
import { AuditeeAuditDocumentsComponent } from '../../../shared/statutory-audit-entry/auditee-audit-documents.component';
import { ContractorUnifiedTaskCenterPageComponent } from './contractor-unified-task-center-page.component';

describe('Checklist documents for a contractor’s online audit', () => {
  afterEach(() => TestBed.resetTestingModule());

  async function render(withHttp = true) {
    await TestBed.configureTestingModule({
      imports: [ChecklistAuditsNoticeComponent],
      providers: [
        provideRouter([]),
        ...(withHttp ? [provideHttpClient(), provideHttpClientTesting()] : []),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(ChecklistAuditsNoticeComponent);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const notice = () => el.querySelector('[data-testid="checklist-audits-notice"]');
    return { fixture, el, notice };
  }
  const request = () =>
    TestBed.inject(HttpTestingController).expectOne((r) =>
      r.url.endsWith('/api/v1/auditee/statutory-audit-entry'),
    );

  it('links each online audit to the point-wise upload screen', async () => {
    const { fixture, el, notice } = await render();
    request().flush([
      { id: 'a1', auditCode: 'TEST-1', periodCode: '2099-01', branchName: 'Test branch', status: 'IN_PROGRESS' },
      { id: 'a2', auditCode: 'TEST-2', periodCode: '2099-02', branchName: null, status: 'PLANNED' },
    ]);
    fixture.detectChanges();
    expect(notice()?.textContent).toContain('2 online audits ask');
    const rows = [...el.querySelectorAll('li')].map((li) => li.textContent?.replace(/\s+/g, ' ').trim());
    expect(rows[0]).toContain('TEST-1 · Test branch · 2099-01');
    expect(rows[1]).toContain('TEST-2 · Company-wide · 2099-02');
    const links = [...el.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual([
      '/contractor/audit-checklist-documents?auditId=a1',
      '/contractor/audit-checklist-documents?auditId=a2',
    ]);
  });

  it('says what each audit needs, and does not ask for uploads to a physical one', async () => {
    const { fixture, el, notice } = await render();
    const loaded: any[] = [];
    fixture.componentInstance.loaded.subscribe((rows) => loaded.push(rows));
    request().flush([
      { id: 'a1', auditCode: 'ON', status: 'IN_PROGRESS', mode: 'ONLINE', points: 66, uploaded: 3, reuploadRequested: 2 },
      { id: 'a2', auditCode: 'SITE', status: 'IN_PROGRESS', mode: 'PHYSICAL', points: 44 },
      { id: 'a3', auditCode: 'FIX', status: 'CORRECTION_PENDING', mode: 'ONLINE', submitted: true, corrections: 1 },
      { id: 'a4', auditCode: 'DONE', status: 'SUBMITTED', mode: 'ONLINE', submitted: true },
    ]);
    fixture.detectChanges();
    const rows = [...el.querySelectorAll('li')].map((li) => li.textContent?.replace(/\s+/g, ' ').trim());
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('3 of 66 points have a document · 2 to upload again');
    expect(rows[0]).toContain('Upload checklist documents');
    expect(rows[1]).toContain('44 points · the auditor checks these on site');
    expect(rows[1]).toContain('View checklist');
    expect(rows[2]).toContain('1 correction waiting for you');
    expect(notice()?.textContent).toContain('An online audit asks');
    expect(loaded[0].map((a: any) => a.id)).toEqual(['a1', 'a2', 'a3', 'a4']);
  });

  it('words a single audit in the singular', async () => {
    const { fixture, notice } = await render();
    request().flush([{ id: 'a1', auditCode: 'TEST-1', status: 'IN_PROGRESS' }]);
    fixture.detectChanges();
    expect(notice()?.textContent).toContain('An online audit asks');
  });

  it('shows nothing when there is no such audit', async () => {
    const { fixture, notice } = await render();
    request().flush([]);
    fixture.detectChanges();
    expect(notice()).toBeNull();
  });

  it('shows nothing, and does not fail, when the list cannot be read', async () => {
    const { fixture, notice } = await render();
    request().flush('no', { status: 500, statusText: 'Server Error' });
    fixture.detectChanges();
    expect(notice()).toBeNull();
  });

  it('renders on a page that provides no HTTP client', async () => {
    const { notice } = await render(false);
    expect(notice()).toBeNull();
  });

  it('leaves out closed and cancelled audits and malformed rows', () => {
    expect(
      openChecklistAudits([
        { id: 'a', status: 'CLOSED' },
        { id: 'b', status: 'CANCELLED' },
        { id: 'c', status: 'CORRECTION_PENDING' },
        { id: 'd', status: 'SUBMITTED' },
        { id: 'e', status: 'COMPLETED' },
        { status: 'PLANNED' },
        null,
      ]).map((a) => a.id),
    ).toEqual(['c']);
    expect(openChecklistAudits({ message: 'not a list' })).toEqual([]);
  });

  it('gives contractors the upload screen on its own route and keeps the workboard where it was', async () => {
    const children = CONTRACTOR_ROUTES[0].children!;
    const checklist = children.find((r) => r.path === 'audit-checklist-documents')!;
    expect(await (checklist.loadComponent as () => Promise<unknown>)()).toBe(AuditeeAuditDocumentsComponent);
    expect(checklist.canDeactivate?.length).toBe(1);
    const workboard = children.find((r) => r.path === 'audit-documents')!;
    expect(await (workboard.loadComponent as () => Promise<unknown>)()).toBe(ContractorUnifiedTaskCenterPageComponent);
  });
});
