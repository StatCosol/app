import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { Subject, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BranchSafetyApiService } from '../../../core/api/branch-safety-api.service';
import { SafetyDocumentsApi } from '../../../core/api/safety-documents.api';
import { AuthService } from '../../../core/auth.service';
import { ToastService } from '../../../shared/toast/toast.service';
import { BranchSafetyComponent } from './branch-safety.component';

const master = (id: number, document_name: string, category: string, frequency: string) => ({
  id, document_name, category, frequency, applicable_to: 'ALL', is_mandatory: true, sort_order: id,
});
const MASTERS = [
  master(10, 'Chemical Storage Inspection Checklist', 'Safety Inspections', 'MONTHLY'),
  master(8, 'First Aid Box Inspection Checklist', 'Safety Inspections', 'MONTHLY'),
  master(94, 'Visitor Entry Register', 'Safety Inspections', 'MONTHLY'),
  master(57, 'Safety Policy', 'Statutory Safety Certificates', 'ANNUAL'),
  master(58, 'Annual Safety Report', 'Statutory Safety Certificates', 'ANNUAL'),
  master(74, 'Factory Safety Policy', 'Statutory Safety Certificates', 'AS_NEEDED'),
  master(40, 'Safety Training Register', 'Training', 'ANNUAL'),
  master(41, 'Contractor Safety Training Record', 'Training', 'AS_NEEDED'),
  master(42, 'Lifting Equipment Inspection Certificate', 'Equipment', 'QUARTERLY'),
  master(43, 'Fire Drill Report', 'Emergency', 'QUARTERLY'),
  master(44, 'Machine Operating SOP', 'Equipment', 'AS_NEEDED'),
];
const doc = (id: string, over: object) => ({
  id, branchId: 'a', documentType: '', documentName: '', fileName: id + '.pdf', status: 'ACTIVE',
  category: 'Safety Inspections', frequency: 'MONTHLY', masterDocumentId: null, createdAt: '2081-01-02T00:00:00Z', ...over,
});

describe('Branch safety requirements', () => {
  const setup = (docs: any[], opts: { required?: any; ids?: string[]; api?: object } = {}) => {
    const api = {
      listForBranch: vi.fn((): any => of(docs)),
      getExpiringBranch: vi.fn((_b?: string): any => of([])),
      getSafetyScoreBranch: vi.fn((_b?: string): any => of(null)),
      getMasterList: vi.fn((): any => of(MASTERS)),
      uploadDocument: vi.fn((_f: FormData): any => of({})),
      ...opts.api,
    };
    const getRequiredDocs = vi.fn((_b: string): any => of(opts.required ?? null));
    TestBed.configureTestingModule({
      imports: [BranchSafetyComponent],
      providers: [
        { provide: AuthService, useValue: { getBranchIds: () => opts.ids ?? ['a'] } },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
        { provide: SafetyDocumentsApi, useValue: api },
        { provide: BranchSafetyApiService, useValue: { getRequiredDocs } },
        { provide: ToastService, useValue: { error: vi.fn(), success: vi.fn() } },
      ],
    });
    const c = TestBed.createComponent(BranchSafetyComponent).componentInstance;
    c.ngOnInit();
    const filed = () => Object.fromEntries(c.requirements.filter((r) => r.latestDocument).map((r) => [r.docMasterId, r.latestDocument!.id]));
    return { c, api, getRequiredDocs, filed };
  };
  beforeEach(() => {
    TestBed.resetTestingModule();
    // The fixtures' documents are dated January 2081.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2081-01-20T06:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('marks only the requirement a document was uploaded for', () => {
    const { c, filed } = setup([doc('chem', { masterDocumentId: 10, documentName: 'Chemical Storage Inspection Checklist' })]);
    expect(filed()).toEqual({ 10: 'chem' });
    expect(c.uploadedCount).toBe(1);
  });

  it('matches documents stored without a requirement number by their own name', () => {
    const annual = { category: 'Statutory Safety Certificates', frequency: 'ANNUAL' };
    const { filed } = setup([
      doc('exact', { documentType: 'First Aid Box Inspection Checklist', documentName: 'First aid March' }),
      doc('longer', { documentName: 'Annual Safety Report 2081 signed', ...annual }),
      doc('shorter', { documentName: 'Visitor Entry' }),
      doc('stranger', { documentName: 'Inspection', documentType: 'Other' }),
      doc('unnamed', {}),
      doc('replaced', { masterDocumentId: 999, documentName: 'Safety Policy', ...annual }),
    ]);
    expect(filed()).toEqual({ 8: 'exact', 58: 'longer', 94: 'shorter', 57: 'replaced' });
  });

  it('does not show a document for a requirement this branch lacks under a similar name', () => {
    const required = { required: [{ docMasterId: 57, documentName: 'Safety Policy', category: 'Statutory Safety Certificates', frequency: 'ANNUAL', isMandatory: true }] };
    const over = { documentName: 'Factory Safety Policy', frequency: 'AS_NEEDED' };
    expect(setup([doc('f', { masterDocumentId: 74, ...over })], { required }).filed()).toEqual({});
    TestBed.resetTestingModule();
    expect(setup([doc('f', over)], { required }).filed()).toEqual({});
  });

  it('does not guess a requirement from a vague name or one of another frequency', () => {
    const { filed } = setup([
      doc('crm-annual', { documentType: 'Safety Training Record', documentName: 'Induction batch 2096', frequency: 'ANNUAL' }),
      doc('cert', { documentType: 'Other', documentName: 'Certificate', frequency: 'QUARTERLY' }),
      doc('policy', { documentType: 'Other', documentName: 'Policy', frequency: 'MONTHLY' }),
      doc('sop', { documentType: 'Other', documentName: 'SOP', frequency: null }),
      doc('drill', { documentType: 'Other', documentName: 'Drill', frequency: 'QUARTERLY' }),
      doc('first-aid', { documentType: 'Other', documentName: 'First Aid', frequency: 'MONTHLY' }),
    ]);
    expect(filed()).toEqual({});
  });

  it('still matches an old upload whose name carries the requirement in whole words', () => {
    const { filed } = setup([
      doc('drill', { documentType: 'Fire Drill Report', documentName: 'Fire drill March', frequency: 'QUARTERLY' }),
      doc('as-needed', { documentType: 'Safety Training Record', documentName: 'Contractor batch', frequency: 'AS_NEEDED' }),
    ]);
    expect(filed()).toEqual({ 43: 'drill', 41: 'as-needed' });
  });

  it('never carries a chosen file over to another requirement', () => {
    const { c } = setup([]);
    c.selectedFile = new File(['x'], 'a.pdf');
    c.searchTerm = c.requirements.find((r) => r !== c.selectedRequirement)!.documentName;
    c.applyFilters();
    expect(c.selectedFile).toBeNull();
  });

  it('shows and uploads only for the chosen branch, and drops a late answer for the previous one', () => {
    const late = new Subject<any>();
    const score = vi.fn((b?: string): any => (b === 'a' ? late : of(null)));
    const { c, api, getRequiredDocs, filed } = setup(
      [doc('for-a', { masterDocumentId: 10 }), doc('for-b', { branchId: 'b', masterDocumentId: 8 })],
      { ids: ['a', 'b'], api: { getSafetyScoreBranch: score } },
    );
    c.selectedRequirement = { docMasterId: 10 } as any;
    c.selectedFile = new File(['x'], 'a.pdf');
    c.changeBranch('b');
    expect(c.selectedFile).toBeNull();
    expect(filed()).toEqual({ 8: 'for-b' });
    expect(c.documents.map((d) => d.id)).toEqual(['for-b']);
    late.next({ overallScore: 99, categoryScores: [] });
    late.complete();
    expect(c.safetyScore).toBeNull();
    expect(c.loading).toBe(false);
    expect(getRequiredDocs.mock.lastCall![0]).toBe('b');
    expect(api.getExpiringBranch.mock.lastCall![0]).toBe('b');
    expect(score.mock.lastCall![0]).toBe('b');

    c.selectedFile = new File(['x'], 'b.pdf');
    c.uploadForSelectedRequirement();
    expect(api.uploadDocument.mock.lastCall![0].get('branchId')).toBe('b');
  });

  it('counts a periodic requirement as uploaded only for a document of the current period (India time)', () => {
    vi.setSystemTime(new Date('2081-03-31T20:00:00Z')); // 1 April 2081 in India
    const annual = { category: 'Statutory Safety Certificates', frequency: 'ANNUAL' };
    const quarterly = { category: 'Emergency', frequency: 'QUARTERLY' };
    const { c } = setup([
      doc('march', { masterDocumentId: 10, periodYear: 2081, periodMonth: 3 }),
      doc('april', { masterDocumentId: 8, periodYear: 2081, periodMonth: 4, createdAt: '2081-03-31T19:00:00Z' }),
      doc('late-night', { masterDocumentId: 94, createdAt: '2081-03-31T19:00:00Z' }),
      doc('q1', { masterDocumentId: 43, periodYear: 2081, periodQuarter: 1, ...quarterly }),
      doc('this-year', { masterDocumentId: 57, periodYear: 2081, ...annual }),
      doc('last-year', { masterDocumentId: 58, periodYear: 2080, ...annual }),
      doc('as-needed', { masterDocumentId: 74, createdAt: '2079-05-01T00:00:00Z', frequency: 'AS_NEEDED' }),
    ]);
    const status = Object.fromEntries(c.requirements.map((r) => [r.docMasterId, [r.status, r.latestDocument?.id]]));
    expect(status[10]).toEqual(['MISSING', 'march']);
    expect(status[8]).toEqual(['UPLOADED', 'april']);
    expect(status[94]).toEqual(['UPLOADED', 'late-night']);
    expect(status[43]).toEqual(['MISSING', 'q1']);
    expect(status[57]).toEqual(['UPLOADED', 'this-year']);
    expect(status[58]).toEqual(['MISSING', 'last-year']);
    expect(status[74]).toEqual(['UPLOADED', 'as-needed']);
  });
});
