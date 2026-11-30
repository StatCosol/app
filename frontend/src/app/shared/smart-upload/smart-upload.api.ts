import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export type SmartFrequency = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY';

export interface SmartSuggestion {
  itemCode: string | null;
  itemName: string | null;
  frequency: SmartFrequency | null;
  branchId: string | null;
  branchName: string | null;
  contractorId: string | null;
  periodYear: number | null;
  periodMonth: number | null;
  periodQuarter: number | null;
  periodHalf: number | null;
  confidence: number;
  reason: string;
  source: 'AI' | 'FILENAME';
  preselected: boolean;
}

export interface SmartItemOption {
  code: string;
  name: string;
  frequency: SmartFrequency;
  lawArea?: string | null;
  branchIds: string[];
}

export interface SmartBatchFile {
  id: string;
  originalName: string;
  mimetype: string;
  size: number;
  status: 'STAGED' | 'FILED' | 'REJECTED' | 'INVALID';
  error: string | null;
  documentId: string | null;
  suggestion: SmartSuggestion | null;
}

export interface SmartBatch {
  batchId: string;
  expiresAt: string;
  mode: 'BRANCH' | 'CRM' | 'CONTRACTOR';
  companyId: string | null;
  aiAvailable: boolean;
  autoSelectThreshold: number;
  files: SmartBatchFile[];
  options: {
    mode: 'BRANCH' | 'CRM' | 'CONTRACTOR';
    items: SmartItemOption[];
    branches: Array<{ id: string; name: string }>;
    contractor?: { id: string; name: string } | null;
  };
}

export interface SmartDecision {
  fileId: string;
  action: 'FILE' | 'REJECT';
  itemCode?: string;
  branchId?: string;
  periodYear?: number;
  periodMonth?: number;
  periodQuarter?: number;
  periodHalf?: number;
  title?: string;
}

export interface SmartCommitResult {
  batchId: string;
  filed: number;
  rejected: number;
  failed: number;
  results: Array<{
    fileId: string;
    originalName: string;
    status: 'FILED' | 'REJECTED' | 'FAILED';
    documentId?: string;
    error?: string;
  }>;
}

@Injectable({ providedIn: 'root' })
export class SmartUploadApi {
  constructor(private readonly http: HttpClient) {}

  stage(files: File[], meta: { companyId?: string; branchId?: string }): Observable<SmartBatch> {
    const fd = new FormData();
    for (const f of files) fd.append('files', f, f.name);
    if (meta.companyId) fd.append('companyId', meta.companyId);
    if (meta.branchId) fd.append('branchId', meta.branchId);
    return this.http.post<SmartBatch>('/api/v1/smart-upload/stage', fd);
  }

  commit(batchId: string, items: SmartDecision[]): Observable<SmartCommitResult> {
    return this.http.post<SmartCommitResult>(`/api/v1/smart-upload/${batchId}/commit`, { items });
  }

  discard(batchId: string): Observable<unknown> {
    return this.http.delete(`/api/v1/smart-upload/${batchId}`);
  }
}
