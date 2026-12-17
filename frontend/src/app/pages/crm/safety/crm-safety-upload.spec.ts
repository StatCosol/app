import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { Subject, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BranchSafetyApiService } from '../../../core/api/branch-safety-api.service';
import { CrmClientsApi } from '../../../core/api/crm-clients.api';
import { SafetyDocumentsApi } from '../../../core/api/safety-documents.api';
import { ToastService } from '../../../shared/toast/toast.service';
import { ConfirmDialogService } from '../../../shared/ui/confirm-dialog/confirm-dialog.service';
import { CrmSafetyComponent } from './crm-safety.component';

const req = (docMasterId: number, documentName: string, frequency: string) => ({
  docMasterId, documentName, category: 'Training', frequency, applicableTo: 'ALL', isMandatory: true, dueStatus: 'DUE',
});

describe('CRM safety upload on behalf of a branch', () => {
  let answers: Record<string, any>;
  const setup = () => {
    const api = {
      listForCrm: vi.fn((): any => of([])),
      getExpiringCrm: vi.fn((): any => of([])),
      getSafetyScoreCrm: vi.fn((): any => of(null)),
      uploadForCrm: vi.fn((_f: FormData): any => of({})),
      getMasterListCrm: vi.fn((): any => of([{ id: 57, document_name: 'Safety Policy', category: 'Policy', frequency: 'ANNUAL', applicable_to: 'ALL', is_mandatory: true }])),
    };
    const getRequiredDocs = vi.fn((b: string): any => answers[b]);
    TestBed.configureTestingModule({
      imports: [CrmSafetyComponent],
      providers: [
        { provide: ActivatedRoute, useValue: { parent: { snapshot: { params: { clientId: 'c1' } } } } },
        { provide: SafetyDocumentsApi, useValue: api },
        { provide: CrmClientsApi, useValue: { getBranchesForClient: () => of([{ id: 'a3', branchName: 'Three' }]) } },
        { provide: BranchSafetyApiService, useValue: { getRequiredDocs } },
        { provide: ToastService, useValue: { error: vi.fn(), success: vi.fn() } },
        { provide: ConfirmDialogService, useValue: {} },
      ],
    });
    const c = TestBed.createComponent(CrmSafetyComponent).componentInstance;
    c.ngOnInit();
    return { c, api, getRequiredDocs };
  };
  beforeEach(() => {
    TestBed.resetTestingModule();
    answers = {
      a3: of({ required: [req(40, 'Safety Training Register', 'ANNUAL'), req(41, 'Contractor Safety Training Record', 'AS_NEEDED')] }),
    };
  });

  it('files the upload against the requirement chosen for the branch', () => {
    const { c, api, getRequiredDocs } = setup();
    c.uploadForm.branchId = 'a3';
    c.branchChosen('a3');
    expect(getRequiredDocs).toHaveBeenCalledWith('a3');
    expect(c.branchRequirements.map((r) => r.docMasterId)).toEqual([40, 41]);
    c.uploadForm.masterDocumentId = 40;
    c.requirementChosen(40);
    c.uploadForm.documentName = 'Induction batch 2096';
    c.selectedFile = new File(['x'], 'induction.pdf');
    c.submitUpload();
    const fd = api.uploadForCrm.mock.lastCall![0];
    expect(fd.get('masterDocumentId')).toBe('40');
    expect(fd.get('documentType')).toBe('Safety Training Register');
    expect(fd.get('frequency')).toBe('ANNUAL');
    expect(fd.get('documentName')).toBe('Induction batch 2096');
    expect(fd.get('branchId')).toBe('a3');
  });

  it('still uploads without a requirement, and drops a late list for a branch no longer chosen', () => {
    const late = new Subject<any>();
    answers['old'] = late;
    const { c, api } = setup();
    c.branchChosen('old');
    c.uploadForm.branchId = 'a3';
    c.branchChosen('a3');
    late.next([req(99, 'Wrong branch item', 'MONTHLY')]);
    expect(c.branchRequirements.map((r) => r.docMasterId)).toEqual([40, 41]);

    Object.assign(c.uploadForm, { masterDocumentId: null, documentType: 'Other', documentName: 'Misc', frequency: 'MONTHLY' });
    c.selectedFile = new File(['x'], 'misc.pdf');
    c.submitUpload();
    const fd = api.uploadForCrm.mock.lastCall![0];
    expect(fd.get('masterDocumentId')).toBeNull();
    expect(fd.get('documentType')).toBe('Other');
    expect(fd.get('frequency')).toBe('MONTHLY');
  });

  it('offers the whole safety list for a branch with no facts recorded, as its own page does', () => {
    answers['a3'] = of({ required: [], message: 'No facts configured for this branch' });
    const { c, api } = setup();
    c.branchChosen('a3');
    expect(api.getMasterListCrm).toHaveBeenCalled();
    expect(c.branchRequirements.map((r) => [r.docMasterId, r.documentName, r.frequency])).toEqual([[57, 'Safety Policy', 'ANNUAL']]);
  });

  it('renames the document when the requirement changes, but keeps a name the CRM typed', () => {
    const { c, api } = setup();
    c.uploadForm.branchId = 'a3';
    c.branchChosen('a3');
    c.uploadForm.masterDocumentId = 40;
    c.requirementChosen(40);
    expect(c.uploadForm.documentName).toBe('Safety Training Register');
    c.uploadForm.masterDocumentId = 41;
    c.requirementChosen(41);
    expect(c.uploadForm.documentName).toBe('Contractor Safety Training Record');
    c.uploadForm.masterDocumentId = null;
    c.requirementChosen(null);
    expect(c.uploadForm.documentName).toBe('');

    c.uploadForm.masterDocumentId = 40;
    c.requirementChosen(40);
    c.branchChosen('a3');
    expect(c.uploadForm.documentName).toBe('');

    c.uploadForm.documentName = 'Induction batch 2096';
    c.uploadForm.masterDocumentId = 41;
    c.requirementChosen(41);
    expect(c.uploadForm.documentName).toBe('Induction batch 2096');
    c.selectedFile = new File(['x'], 'i.pdf');
    c.submitUpload();
    const fd = api.uploadForCrm.mock.lastCall![0];
    expect([fd.get('masterDocumentId'), fd.get('documentName')]).toEqual(['41', 'Induction batch 2096']);
  });
});
