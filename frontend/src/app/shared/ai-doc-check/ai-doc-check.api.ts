import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export type AiDocCheckSource = 'CONTRACTOR' | 'BRANCH';
export type AiDocCheckResultCode = 'PASS' | 'WARN' | 'FAIL' | 'PENDING';

export interface AiExtractedField<T = string> {
  value: T | null;
  confidence: number;
}

export interface AiExtractedFields {
  documentType: AiExtractedField;
  entityName: AiExtractedField;
  registrationNumber: AiExtractedField;
  issueDate: AiExtractedField;
  validFrom: AiExtractedField;
  validTo: AiExtractedField;
  periodMonth: AiExtractedField;
  issuingAuthority: AiExtractedField;
  signaturePresent: AiExtractedField<boolean>;
  sealPresent: AiExtractedField<boolean>;
  legibility: 'CLEAR' | 'PARTIAL' | 'UNREADABLE';
  summary: string | null;
}

export interface AiDocCheckIssue {
  code: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  message: string;
}

/** Shape shared by a fresh check (POST) and a stored one (GET latest). */
export interface AiDocCheckView {
  result: AiDocCheckResultCode;
  issues: AiDocCheckIssue[];
  summary?: string | null;
  extracted: AiExtractedFields | null;
  extractionMode?: string | null;
  aiAvailable?: boolean;
  contentRead?: boolean;
  notReadReason?: string;
  createdAt?: string;
}

/** Normalise either response into the view the components render. */
export function toAiDocCheckView(raw: any): AiDocCheckView | null {
  if (!raw) return null;
  return {
    result: raw.result ?? 'PENDING',
    issues: Array.isArray(raw.issues) ? raw.issues : [],
    summary: raw.aiAnalysis ?? raw.summary ?? null,
    extracted: raw.extracted ?? raw.extractedFields ?? null,
    extractionMode: raw.extractionMode ?? null,
    aiAvailable: raw.aiAvailable,
    contentRead: raw.contentRead ?? !!(raw.extracted ?? raw.extractedFields),
    notReadReason: raw.notReadReason,
    createdAt: raw.createdAt,
  };
}

@Injectable({ providedIn: 'root' })
export class AiDocCheckApi {
  constructor(private http: HttpClient) {}

  /** Contractor: AI reads the file before it is uploaded (nothing is saved). */
  precheckContractor(params: {
    file: File;
    branchId: string;
    docType: string;
    title?: string;
    month?: string;
  }): Observable<any> {
    const fd = new FormData();
    fd.append('file', params.file);
    fd.append('branchId', params.branchId);
    fd.append('docType', params.docType);
    if (params.title) fd.append('title', params.title);
    if (params.month) fd.append('month', params.month);
    return this.http.post('/api/v1/contractor/documents/ai-precheck', fd);
  }

  /** Branch user: AI reads the file before it is uploaded. */
  precheckBranch(
    branchId: string,
    params: { file: File; docType: string; category?: string; periodYear?: number; periodMonth?: number },
  ): Observable<any> {
    const fd = new FormData();
    fd.append('file', params.file);
    fd.append('docType', params.docType);
    if (params.category) fd.append('category', params.category);
    if (params.periodYear) fd.append('periodYear', String(params.periodYear));
    if (params.periodMonth) fd.append('periodMonth', String(params.periodMonth));
    return this.http.post(
      `/api/v1/client/branches/${encodeURIComponent(branchId)}/documents/ai-precheck`,
      fd,
    );
  }

  /** Reviewer: latest stored check of a document. */
  latest(source: AiDocCheckSource, documentId: string): Observable<{ aiAvailable: boolean; check: any | null }> {
    return this.http.get<{ aiAvailable: boolean; check: any | null }>(
      `/api/v1/ai/document-check/${encodeURIComponent(documentId)}/latest`,
      { params: { source } },
    );
  }

  /** Reviewer: run the check now. */
  run(source: AiDocCheckSource, documentId: string): Observable<any> {
    return this.http.post(
      `/api/v1/ai/document-check/${encodeURIComponent(documentId)}`,
      {},
      { params: { source } },
    );
  }
}

/** True when the uploader should see the warnings before uploading. */
export function needsUploaderAttention(raw: any): boolean {
  const v = toAiDocCheckView(raw);
  return !!v && v.aiAvailable !== false && (v.result === 'WARN' || v.result === 'FAIL');
}
