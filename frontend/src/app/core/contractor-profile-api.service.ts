import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface ContractorMeProfile {
  id: string;
  roleCode?: string | null;
  name?: string | null;
  email?: string | null;
  mobile?: string | null;
  clientId?: string | null;
  clientName?: string | null;
}

export interface ContractorBranchItem {
  id: string;
  name?: string;
  branchName?: string;
  compliances?: any[];
}

@Injectable({ providedIn: 'root' })
export class ContractorProfileApiService {
  constructor(private http: HttpClient) {}

  getContractorProfile(): Observable<ContractorMeProfile> {
    return this.http.get<ContractorMeProfile>('/api/v1/me');
  }

  updateContractorProfile(payload: {
    name?: string;
    mobile?: string | null;
  }): Observable<any> {
    return this.http.patch('/api/v1/me/profile', payload);
  }

  getContractorBranches(): Observable<{
    clientId?: string;
    branches?: ContractorBranchItem[];
    monthSummary?: any;
  }> {
    return this.http.get<{
      clientId?: string;
      branches?: ContractorBranchItem[];
      monthSummary?: any;
    }>('/api/v1/contractor/dashboard');
  }

  getContractorDocuments(query: Record<string, any> = {}): Observable<any> {
    return this.http.get('/api/v1/contractor/documents', { params: query });
  }

  uploadAuditDocument(params: {
    auditId: string;
    month?: string;
    branchId: string;
    docType: string;
    title: string;
    file: File;
  }): Observable<any> {
    const form = new FormData();
    form.append('file', params.file);
    form.append('auditId', params.auditId);
    if (params.month) form.append('month', params.month);
    form.append('branchId', params.branchId);
    form.append('docType', params.docType);
    form.append('title', params.title);
    return this.http.post('/api/v1/contractor/documents/upload', form);
  }

  getMonthlyDocChecklist(month?: string, branchId?: string): Observable<{ month: string; items: any[] }> {
    const params: Record<string, string> = {};
    if (month) params['month'] = month;
    if (branchId) params['branchId'] = branchId;
    return this.http.get<{ month: string; items: any[] }>(
      '/api/v1/contractor/monthly-checklist',
      { params },
    );
  }

  uploadMonthlyDoc(params: {
    docType: string;
    branchId: string;
    title: string;
    month?: string;
    file: File;
  }): Observable<any> {
    const form = new FormData();
    form.append('file', params.file);
    form.append('docType', params.docType);
    form.append('branchId', params.branchId);
    form.append('title', params.title);
    if (params.month) form.append('month', params.month);
    return this.http.post('/api/v1/contractor/documents/upload', form);
  }

  resubmitEvidence(doc: {id:string;filePath:string;status:string;reviewedAt?:string|null},file:File,correctionNotes:string):Observable<any>{
    const form=new FormData();form.append('file',file);form.append('correctionNotes',correctionNotes);form.append('expectedFilePath',doc.filePath);form.append('expectedStatus',doc.status);form.append('expectedReviewedAt',doc.reviewedAt||'');
    return this.http.post('/api/v1/contractor/documents/reupload/'+encodeURIComponent(doc.id),form);
  }

  uploadAttendanceForPayroll(params: {
    branchId: string;
    periodMonth: string;
    file?: File;
    uploadId?: string | null;
    reuseOnly?: boolean;
  }): Observable<any> {
    const form = new FormData();
    if (params.reuseOnly) form.append('reuseOnly', 'true');
    if (!params.uploadId && params.file) form.append('file', params.file);
    form.append('branchId', params.branchId);
    form.append('periodMonth', params.periodMonth);
    if (params.uploadId) form.append('uploadId', params.uploadId);
    return this.http.post('/api/v1/contractor/computation/attendance/upload', form);
  }
}
