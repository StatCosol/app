import { HttpHeaders, HttpResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CrmClientsApi } from '../core/api/crm-clients.api';
import { AuthService } from '../core/auth.service';
import { ClientBranchesService } from '../core/client-branches.service';
import { NoticesService } from '../core/notices.service';
import { ProtectedFileService } from '../shared/files/services/protected-file.service';
import { ToastService } from '../shared/toast/toast.service';
import { BranchDocumentsComponent } from './branch/branch-documents/branch-documents.component';
import { BranchNoticesComponent } from './branch/notices/branch-notices.component';
import { ClientNoticesComponent } from './client/notices/client-notices.component';
import { CrmNoticesComponent } from './crm/notices/crm-notices.component';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

describe('Opening a protected file', () => {
  let tab: any;
  let saved: string[];
  beforeEach(() => {
    tab = { closed: false, close: vi.fn(() => { tab.closed = true; }), location: { href: '' } };
    saved = [];
    vi.spyOn(window, 'open').mockImplementation(() => tab);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
  });
  afterEach(() => vi.restoreAllMocks());

  const open = (type: string, url: string, name?: string | null) =>
    new ProtectedFileService({
      get: () => of(new HttpResponse({ body: new Blob(['x'], { type }), headers: new HttpHeaders() })),
    } as any).open(url, name).subscribe();

  it('saves one named PDF when the preview tab was blocked', () => {
    vi.mocked(window.open).mockReturnValue(null);
    open('application/pdf', '/api/v1/files/download?token=opaque');
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(saved).toEqual(['document.pdf']);
  });

  it.each([
    [XLSX, 'Register', 'Register.xlsx'],
    ['application/pdf', 'Licence', 'Licence.pdf'],
    ['image/jpeg', 'Inspection.jpeg', 'Inspection.jpeg'],
    ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'Training', 'Training.pptx'],
    ['application/octet-stream', 'Evidence.7z', 'Evidence.7z'],
  ])('keeps an openable name on direct download of %s', (type, label, expected) => {
    const service = new ProtectedFileService({
      get: () => of(new HttpResponse({ body: new Blob(['x'], { type }), headers: new HttpHeaders() })),
    } as any);
    service.download('/api/v1/files/download/01', label).subscribe();
    expect(saved).toEqual([expected]);
    expect(window.open).not.toHaveBeenCalled();
  });

  it.each(['application/pdf', 'image/png', 'image/jpeg', 'text/plain'])('shows %s in the tab as before', (type) => {
    open(type, '/uploads/a/1.bin', 'own name.pdf');
    expect(tab.location.href).toMatch(/^blob:/);
    expect(tab.close).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it.each([
    ['application/vnd.ms-excel', '/uploads/a/book.xls', 'Register', 'Register.xls'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '/uploads/a/form.docx', 'Notice', 'Notice.docx'],
    [XLSX, '/uploads/a/1f.xlsx', 'Wage sheet.xlsx', 'Wage sheet.xlsx'],
    ['application/msword', '/uploads/a/1f.doc', 'Letter.doc', 'Letter.doc'],
    [XLSX, '/uploads/a/1f.xlsx', 'PF return Apr.2081', 'PF return Apr.2081.xlsx'],
    ['application/octet-stream', 'uploads\\a\\1f.zip', 'Bundle', 'Bundle.zip'],
    [XLSX, '/api/v1/files/download?p=registers%2F1f.xlsx', null, '1f.xlsx'],
    ['text/csv', '/uploads/a/50%.csv', undefined, '50%.csv'],
    ['text/html', '/uploads/a/1f.html', 'page.html', 'page.html'],
    ['image/svg+xml', '/uploads/a/1f.svg', 'logo.svg', 'logo.svg'],
  ])('saves %s from %s under its own name and leaves no blank tab', (type, url, name, expected) => {
    open(type, url, name);
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe('');
    expect(saved).toEqual([expected]);
  });
});

describe('Pages that open protected files', () => {
  const files = { open: vi.fn((): any => of(undefined)), download: vi.fn((): any => of(undefined)) };
  const toast = { error: vi.fn() };
  beforeEach(() => { vi.clearAllMocks(); TestBed.resetTestingModule(); });

  const render = async (component: any, providers: any[]) => {
    TestBed.configureTestingModule({
      imports: [component],
      providers: [{ provide: ProtectedFileService, useValue: files }, { provide: ToastService, useValue: toast }, ...providers],
    });
    const f = TestBed.createComponent<any>(component);
    f.detectChanges();
    return f;
  };

  const notice = { id: 'n', noticeCode: 'TEST', noticeType: 'GENERAL', subject: 'TEST ONLY', status: 'RECEIVED', severity: 'LOW', noticeDate: '2081-01-01', receivedDate: '2081-01-01',
    documents: [{ fileName: 'Order.pdf', fileUrl: '/uploads/notices/1.pdf', uploadedAt: '2081-01-01', documentType: 'OTHER' }] };

  it.each([['branch', BranchNoticesComponent], ['client', ClientNoticesComponent], ['crm', CrmNoticesComponent]] as const)(
    '%s notices open an attachment with the sign-in and keep the notice open', async (role, component) => {
      const api = { [`${role}List`]: () => of([notice]), [`${role}Kpis`]: () => of(null), [`${role}GetOne`]: () => of(notice) };
      const f = await render(component, [{ provide: NoticesService, useValue: api }, { provide: CrmClientsApi, useValue: { getAssignedClients: () => of([]) } }]);
      if (role === 'crm') f.componentInstance.selectNotice(notice); else f.componentInstance.toggleNotice(notice);
      f.changeDetectorRef.markForCheck();
      f.detectChanges();
      expect(f.nativeElement.querySelector('a[href*="/uploads/"]')).toBeNull();
      const button = [...f.nativeElement.querySelectorAll('button')].find((b: any) => b.textContent.trim() === 'Order.pdf') as HTMLButtonElement;
      files.open.mockReturnValueOnce(throwError(() => ({ error: new Blob(['{"message":"Not yours"}']) })));
      button.click();
      expect(files.open).toHaveBeenCalledWith('/uploads/notices/1.pdf', 'Order.pdf');
      expect(f.componentInstance.selected?.id).toBe('n');
      await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Not yours'));
    });

  it('lets the branch view and download a file of the repository', async () => {
    const row = { id: 'd', fileName: 'Licence.pdf', filePath: 'C:\\app\\uploads\\branch-documents\\1.pdf', mimeType: 'application/pdf', status: 'APPROVED', category: 'X' };
    const f = await render(BranchDocumentsComponent, [
      { provide: AuthService, useValue: { getBranchIds: () => ['a'] } },
      { provide: ClientBranchesService, useValue: { list: () => of([{ id: 'a', branchName: 'A' }]), listDocuments: () => of([row]) } },
    ]);
    f.changeDetectorRef.markForCheck();
    f.detectChanges();
    f.nativeElement.querySelector('[aria-label="View Licence.pdf"]').click();
    f.nativeElement.querySelector('[aria-label="Download Licence.pdf"]').click();
    expect(files.open).toHaveBeenCalledWith(row.filePath, 'Licence.pdf');
    expect(files.download).toHaveBeenCalledWith(row.filePath, 'Licence.pdf');
  });
});
